/**
 * tokenBurnPredicates — P1–P6 for the token-burn defender (predicates.md §1)
 * over the pure evaluation frame (tokenBurnEval), with the §4 FP guards.
 *
 * All data access already happened: the frame carries runs × joined rows,
 * and `evidence` carries the raw landing evidence per key (PR index, issue
 * labels, PR reviews, issue/PR comments, branch commits). This module is a
 * pure function of (frame, evidence, cfg) → strikes[]; nothing calls
 * dmtools globals here, which keeps every predicate unit-testable.
 *
 * Strike semantics (§0 + ordering §5):
 *   - per (key, legType): newest-first walk, streak = consecutive violations,
 *     stopped by the first non-violating (landed) observation — the landing
 *     reset (§5.2);
 *   - strike = streak ≥ strikeThreshold ("2 latest concluded runs both
 *     violate"; CNT < threshold → skip, FP guard 'first run of a key');
 *   - both strikes of a pair sit on the SAME key AND legType by construction
 *     (§5.1) — observations are grouped per legType before walking;
 *   - P6 threshold is 1 (red is terminal; latest observation only);
 *   - P5 storms fire on a single latest row at ≥ caps[leg] × stormMultiplier;
 *   - P4a walks ROWS (per key, legType): latest N rows all source === ''
 *     (`estimated`/`reported` are legitimate — FP guard 9);
 *   - P4b walks key-level RUNS: concluded, rowless, older than grace; any
 *     run WITH a row resets (a rowless run has no leg — legType comes from
 *     the row only, so P4b cannot pair by leg).
 *
 * GraalJS-compatible: var/plain functions, JSON-safe structures, no globals.
 */

'use strict';

var evalFrame = require('./tokenBurnEval.js');
// The strike-record builder + the P4b walk live in their own module (the
// module-size ratchet); these aliases keep every call site untouched.
var tokenBurnStrikeBuild = require('./tokenBurnStrikeBuild.js');

var PREDICATE_ORDER = ['P1', 'P2', 'P3', 'P4a', 'P4b', 'P5', 'P6'];

// Aliases (no behavior change, call sites untouched): the builder module owns
// the strike-record shape + the P4b walk; this file owns the predicate logic.
var strikeThreshold = tokenBurnStrikeBuild.strikeThreshold;
var capFor = tokenBurnStrikeBuild.capFor;
var makeStrike = tokenBurnStrikeBuild.makeStrike;
var rowlessRunStrike = tokenBurnStrikeBuild.rowlessRunStrike;

// The evidence probes + landing-leg evaluators live in their own module (the
// module-size ratchet); these aliases keep every call site/export untouched.
var tokenBurnLandingEvidence = require('./tokenBurnLandingEvidence.js');
var landingEvidence = tokenBurnLandingEvidence.landingEvidence;
var hasMarkerCommentSince = tokenBurnLandingEvidence.hasMarkerCommentSince;
var hasReviewSince = tokenBurnLandingEvidence.hasReviewSince;
var hasCommitInWindow = tokenBurnLandingEvidence.hasCommitInWindow;
var keyPrMerged = tokenBurnLandingEvidence.keyPrMerged;
var headBranchFor = tokenBurnLandingEvidence.headBranchFor;


// ── evidence probes + landing-leg evaluators live in ./tokenBurnLandingEvidence.js ──

// ── per-observation evaluation ───────────────────────────────────────────────

function requestsOf(obs) {
    return obs.row && typeof obs.row.requests === 'number' ? obs.row.requests : null;
}

function volumeOverCap(cfg, legType, requests) {
    var cap = capFor(cfg, legType);
    if (cap === null || requests === null) return { over: false, storm: false };
    var stormMultiplier = (cfg && cfg.stormMultiplier) || 2;
    return {
        over: requests >= cap,
        storm: requests >= cap * stormMultiplier,
        cap: cap,
        requests: requests
    };
}

function isShortHighVolume(cfg, obs, requests) {
    var cap = capFor(cfg, obs.legType);
    if (cap === null || requests === null) return false;
    var shortMinutes = (cfg && cfg.volumeShortRunMinutes) || 20;
    return obs.durationMinutes > 0 && obs.durationMinutes < shortMinutes && requests >= cap / 2;
}

/** Fill obs.landed / obs.missing / obs.violations for one observation. */
function evaluateObservation(keyFrame, obs, evidence, cfg) {
    obs.landed = false;
    obs.missing = [];
    obs.violations = [];
    if (!obs.run || !evalFrame.isConcluded(obs.run.conclusion)) return obs;

    applyLandingEvidence(keyFrame, obs, obs.legType, evidence, cfg);
    applyVolumeViolations(obs, obs.legType, cfg);
    return obs;
}

/** The landing family's legs (P1–P3 postconditions apply to these only). */
function isLandingLeg(leg) {
    return leg === 'dev' || leg === 'review' || leg === 'rework';
}

/** The P1/P2/P3 violation tag for one landing leg (null otherwise). */
function landingViolationTag(leg) {
    if (leg === 'dev') return 'P1';
    if (leg === 'review') return 'P2';
    if (leg === 'rework') return 'P3';
    return null;
}

/** Landing evidence is evaluated for EVERY known-leg observation — P1–P3
 * need it on green legs, P5/P6 need ¬landing on green AND red legs. */
function applyLandingEvidence(keyFrame, obs, leg, evidence, cfg) {
    if (!isLandingLeg(leg)) return;
    var landing = landingEvidence(leg, keyFrame, obs, evidence, cfg);
    obs.landed = landing.landed;
    obs.missing = landing.missing;
    if (obs.run.conclusion === 'success' && !landing.landed) {
        obs.violations.push(landingViolationTag(leg));
    }
}

/** P5: over the leg cap or a short row burning hard — only on ¬landing.
 *  Returns whether the volume was over cap (P6 reuses it). */
function pushP5Violation(obs, cfg, leg, requests) {
    var volume = volumeOverCap(cfg, leg, requests);
    if (!obs.landed && (volume.over || isShortHighVolume(cfg, obs, requests))) {
        obs.violations.push('P5');
    }
    return volume.over;
}

/** P6: red-after-spend, over cap, ¬landing. */
function pushP6Violation(obs, overCap) {
    if (evalFrame.isRed(obs.run.conclusion) && !obs.landed && overCap) {
        obs.violations.push('P6');
    }
}

/** Volume predicates ride the same rows — P5 (over cap / short-high-volume,
 * ¬landing), P6 (red-after-spend, observe-only). */
function applyVolumeViolations(obs, leg, cfg) {
    var requests = requestsOf(obs);
    if (!leg || requests === null) return;
    pushP6Violation(obs, pushP5Violation(obs, cfg, leg, requests));
}

function hasViolation(obs, predicate) {
    return obs.violations && obs.violations.indexOf(predicate) !== -1;
}

/** P1/P2/P3: streak walk over one (key, leg) observation list. */
function landingStrike(keyFrame, observations, predicate, cfg) {
    var threshold = strikeThreshold(cfg);
    var streak = evalFrame.streakOf(observations, function (obs) {
        return hasViolation(obs, predicate);
    });
    if (streak < threshold) return null;
    return makeStrike(keyFrame, predicate, observations[0].legType,
        evalFrame.latestObservations(observations, streak), cfg);
}

/** P5: threshold streak, OR a storm row on the latest observation. */
function volumeStrike(keyFrame, observations, cfg) {
    var threshold = strikeThreshold(cfg);
    var streak = evalFrame.streakOf(observations, function (obs) {
        return hasViolation(obs, 'P5');
    });
    if (streak >= threshold) {
        return makeStrike(keyFrame, 'P5', observations[0].legType,
            evalFrame.latestObservations(observations, streak), cfg);
    }
    var latest = evalFrame.latestObservation(observations);
    if (latest && hasViolation(latest, 'P5') && latest.row) {
        var volume = volumeOverCap(cfg, latest.legType, requestsOf(latest));
        if (volume.storm) {
            var strike = makeStrike(keyFrame, 'P5', latest.legType, [latest], cfg);
            strike.storm = true;
            return strike;
        }
    }
    return null;
}

/** P6: red-after-spend — threshold 1, latest observation only. */
function redAfterSpendStrike(keyFrame, observations, cfg) {
    var latest = evalFrame.latestObservation(observations);
    if (!latest || !hasViolation(latest, 'P6')) return null;
    return makeStrike(keyFrame, 'P6', latest.legType, [latest], cfg);
}

/** Rows grouped by leg ('' leg included), insertion order kept. */
function rowsByLeg(keyFrame) {
    var byLeg = {};
    for (var i = 0; i < keyFrame.rows.length; i++) {
        var leg = String(keyFrame.rows[i].leg || '');
        (byLeg[leg] = byLeg[leg] || []).push(keyFrame.rows[i]);
    }
    return byLeg;
}

/** True when the LATEST `threshold` rows all carry source === '' (P4a). */
function trailingRowsEmptySource(rows, threshold) {
    for (var r = rows.length - threshold; r < rows.length; r++) {
        if (String(rows[r].source) !== '') return false;
    }
    return true;
}

/** The P4a strike for one leg's rows (null below threshold or when any of
 *  the latest `threshold` rows carries a source). */
function emptyLegStrike(keyFrame, cfg, legKey, rows, threshold) {
    if (rows.length < threshold) return null; // FP guard: not enough history
    if (!trailingRowsEmptySource(rows, threshold)) return null;
    var strike = makeStrike(keyFrame, 'P4a', legKey === '' ? null : legKey, [], cfg);
    strike.rows = rows.slice(rows.length - threshold);
    return strike;
}

/** P4a: per (key, legType), latest `threshold` rows all source === ''. */
function emptySourceRowStrike(keyFrame, cfg) {
    var threshold = strikeThreshold(cfg);
    var byLeg = rowsByLeg(keyFrame);
    for (var legKey in byLeg) {
        var strike = emptyLegStrike(keyFrame, cfg, legKey, byLeg[legKey], threshold);
        if (strike !== null) return strike;
    }
    return null;
}

/** P4b: key-level walk over ALL concluded runs — violation = rowless AND
 * older than grace; a run WITH a row resets; young rowless runs stop the
 * walk (their row may still land). */
// ── main entry ───────────────────────────────────────────────────────────────

function groupByLegType(observations) {
    var pairs = {};
    for (var i = 0; i < observations.length; i++) {
        var leg = observations[i].legType === null ? null : String(observations[i].legType);
        var id = leg === null ? '__none__' : leg;
        (pairs[id] = pairs[id] || []).push(observations[i]);
    }
    return pairs;
}

/**
 * Which keys have probed landing evidence (MAJOR-1): absent coveredKeys
 * (hand-built evidence in tests/manual callers) means "everything covered";
 * an explicit set restricts the landing predicates to probed keys only.
 */
function coveredKeysOf(evidence) {
    var covered = evidence && evidence.coveredKeys;
    if (!covered || typeof covered !== 'object') return null;
    return covered;
}

/**
 * Evaluate every key frame and return the strikes (one per key × predicate
 * × legType), each carrying its run/row evidence and missing postconditions.
 *
 * Coverage-aware (MAJOR-1): keys WITHOUT probed evidence (beyond
 * maxKeysPerTick in gatherEvidence) skip P1/P2/P3/P5/P6 entirely — their
 * empty evidence maps would read as "nothing landed" and fabricate strikes.
 * P4a/P4b stay: both walk tick-wide data (the rowsMap / run list), which
 * needs no per-key probing.
 */
function findStrikes(frame, evidence, cfg) {
    var strikes = [];
    var covered = coveredKeysOf(evidence);
    var keyList = (frame && frame.keyList) || [];
    for (var k = 0; k < keyList.length; k++) {
        var keyFrame = frame.keys[keyList[k]];
        var landingAllowed = covered === null ? true : covered[keyFrame.key] === true;
        appendStrikesForKey(strikes, frame, evidence, cfg, keyFrame, landingAllowed);
    }
    return strikes;
}

/** One strike into the list (null strikes skipped). */
function pushStrikeIfAny(strikes, strike) {
    if (strike !== null) strikes.push(strike);
}

/** The five per-leg family strikes for ONE leg group (P1–P3 + P5 + P6,
 *  evaluation order preserved). */
function appendPerLegStrikes(strikes, keyFrame, observations, cfg) {
    pushStrikeIfAny(strikes, landingStrike(keyFrame, observations, 'P1', cfg));
    pushStrikeIfAny(strikes, landingStrike(keyFrame, observations, 'P2', cfg));
    pushStrikeIfAny(strikes, landingStrike(keyFrame, observations, 'P3', cfg));
    pushStrikeIfAny(strikes, volumeStrike(keyFrame, observations, cfg));
    pushStrikeIfAny(strikes, redAfterSpendStrike(keyFrame, observations, cfg));
}

/** The landing family across every leg group of the key. */
function appendLandingFamilyStrikes(strikes, keyFrame, pairs, cfg) {
    for (var leg in pairs) {
        appendPerLegStrikes(strikes, keyFrame, pairs[leg], cfg);
    }
}

/** Evaluate every run observation of the key, then assemble its strikes:
 * the landing family (P1–P3) + volume (P5) + red-after-spend (P6) only for
 * covered keys, the row-integrity family (P4a/P4b) always — tick-wide rows
 * need no per-key probing. */
function appendStrikesForKey(strikes, frame, evidence, cfg, keyFrame, landingAllowed) {
    var i;
    for (i = 0; i < keyFrame.runs.length; i++) {
        evaluateObservation(keyFrame, keyFrame.runs[i], evidence, cfg);
    }

    if (landingAllowed) {
        appendLandingFamilyStrikes(strikes, keyFrame, groupByLegType(keyFrame.runs), cfg);
    }

    pushStrikeIfAny(strikes, emptySourceRowStrike(keyFrame, cfg));
    pushStrikeIfAny(strikes, rowlessRunStrike(keyFrame, cfg, frame.nowMs));
}

// ── exports ──────────────────────────────────────────────────────────────────

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        PREDICATE_ORDER: PREDICATE_ORDER,
        strikeThreshold: strikeThreshold,
        capFor: capFor,
        landingEvidence: landingEvidence,
        evaluateObservation: evaluateObservation,
        landingStrike: landingStrike,
        volumeStrike: volumeStrike,
        redAfterSpendStrike: redAfterSpendStrike,
        emptySourceRowStrike: emptySourceRowStrike,
        rowlessRunStrike: rowlessRunStrike,
        coveredKeysOf: coveredKeysOf,
        keyPrMerged: keyPrMerged,
        findStrikes: findStrikes,
        headBranchFor: headBranchFor,
        hasMarkerCommentSince: hasMarkerCommentSince,
        hasReviewSince: hasReviewSince,
        hasCommitInWindow: hasCommitInWindow
    };
}
