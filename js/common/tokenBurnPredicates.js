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

var PREDICATE_ORDER = ['P1', 'P2', 'P3', 'P4a', 'P4b', 'P5', 'P6'];
var DEFAULT_STRIKE_THRESHOLD = 2;

function strikeThreshold(cfg) {
    var n = cfg && cfg.strikeThreshold;
    return (typeof n === 'number' && n >= 1) ? n : DEFAULT_STRIKE_THRESHOLD;
}

/** Spend cap per leg (predicates.md §0 config block); a leg without its
 * own cap (unknown leg) gets null — P5/P6 then never fire for it
 * (MINOR-1: the maxCap fallback used to fabricate unknown-leg strikes). */
function capFor(cfg, legType) {
    var caps = (cfg && cfg.caps) || {};
    var cap = caps[String(legType)];
    return (typeof cap === 'number' && cap > 0) ? cap : null;
}

// ── evidence probes (pure reads of the evidence map) ─────────────────────────

function evidenceList(evidence, section, id) {
    var bucket = evidence && evidence[section];
    if (!bucket) return [];
    var v = bucket[String(id)] || bucket[id];
    return Array.isArray(v) ? v : [];
}

function labelNames(evidence, number) {
    var labels = evidenceList(evidence, 'labels', number);
    var names = [];
    for (var i = 0; i < labels.length; i++) {
        var label = labels[i];
        names.push(typeof label === 'string' ? label : String((label && label.name) || ''));
    }
    return names;
}

function hasLabel(evidence, number, wanted) {
    if (!wanted) return false;
    var names = labelNames(evidence, number);
    for (var i = 0; i < names.length; i++) {
        if (names[i] === wanted) return true;
    }
    return false;
}

/** PRs whose head ref equals `head` (any state — merged still proves landing). */
function prsByHead(evidence, head) {
    if (!head || !evidence || !evidence.prs || !evidence.prs.byHead) return [];
    var list = evidence.prs.byHead[head];
    return Array.isArray(list) ? list : [];
}

function prByNumber(evidence, number) {
    if (!evidence || !evidence.prs || !evidence.prs.byNumber) return null;
    var pr = evidence.prs.byNumber[String(number)] || evidence.prs.byNumber[number];
    return pr && typeof pr === 'object' ? pr : null;
}

function prHeadRef(pr) {
    if (!pr) return null;
    var ref = pr.headRefName || (pr.head && pr.head.ref) || pr.head_ref;
    return ref ? String(ref) : null;
}

function prMergedAtMs(pr) {
    if (!pr) return null;
    return evalFrame.parseMs(pr.mergedAt || pr.merged_at);
}

/** PR field shape tolerance: {state: 'OPEN'|'MERGED'|...} or mergedAt set. */
function prIsMerged(pr) {
    if (!pr) return false;
    if (prMergedAtMs(pr) !== null) return true;
    return String(pr.state || '').toUpperCase() === 'MERGED';
}

/** Any review object submitted at/after `sinceMs` (state may be COMMENTED —
 * the comment-only outcome is a legitimate landing, FP guard 1). */
function hasReviewSince(evidence, prNumber, sinceMs) {
    var reviews = evidenceList(evidence, 'reviews', prNumber);
    for (var i = 0; i < reviews.length; i++) {
        var submittedAt = evalFrame.parseMs(reviews[i] && (reviews[i].submittedAt || reviews[i].submitted_at));
        if (sinceMs === null || submittedAt === null || submittedAt >= sinceMs) return true;
    }
    return false;
}

/** Any comment whose body contains one of the verdict markers, posted at/after
 * `sinceMs`. The per-run success comment never matches a marker, so a green
 * run's own chatter cannot fake a landing. */
function hasMarkerCommentSince(evidence, ticketNumber, markers, sinceMs) {
    var comments = evidenceList(evidence, 'comments', ticketNumber);
    for (var i = 0; i < comments.length; i++) {
        var comment = comments[i] || {};
        var body = String(comment.body || comment.text || '');
        if (!body) continue;
        var createdAt = evalFrame.parseMs(comment.createdAt || comment.created_at);
        if (sinceMs !== null && createdAt !== null && createdAt < sinceMs) continue;
        for (var m = 0; m < markers.length; m++) {
            if (body.indexOf(String(markers[m])) !== -1) return true;
        }
    }
    return false;
}

/** ≥1 branch commit inside [startedMs, endedMs + grace] (the landing-lag
 * extension absorbs post-step pushes; token rows keep their own window). */
function hasCommitInWindow(evidence, branch, startedMs, endedMs, cfg) {
    if (!branch) return false;
    var commits = evidenceList(evidence, 'commits', branch);
    var grace = ((cfg && cfg.graceMinutes) || 15) * 60000;
    for (var i = 0; i < commits.length; i++) {
        var date = evalFrame.parseMs(commits[i] && commits[i].date);
        if (date === null) continue;
        if (startedMs !== null && date < startedMs) continue;
        if (endedMs !== null && date > endedMs + grace) continue;
        return true;
    }
    return false;
}

// ── per-leg landing evidence (P1/P2/P3 postconditions) ───────────────────────

function reviewTargets(keyFrame, evidence) {
    // pr-N keys review PR N directly; gh-N keys review the dev PR when the
    // factory opened one (head ai/gh-N) — the verdict comment still lands on
    // the issue, so the comment probe stays on the key's own number.
    if (keyFrame.kind === 'pr') return [keyFrame.number];
    var prs = prsByHead(evidence, 'ai/gh-' + keyFrame.number);
    var numbers = [];
    for (var i = 0; i < prs.length; i++) {
        if (prs[i] && prs[i].number !== undefined && prs[i].number !== null) {
            numbers.push(prs[i].number);
        }
    }
    return numbers;
}

function headBranchFor(keyFrame, evidence, cfg) {
    if (keyFrame.kind === 'pr') {
        var pr = prByNumber(evidence, keyFrame.number);
        return prHeadRef(pr);
    }
    return String((cfg && cfg.devBranchPrefix) || 'ai/gh-') + keyFrame.number;
}

/** The key's PR objects (pr-N: its own PR; gh-N: the linked dev PR(s) on
 * head ai/gh-N) — the landing-history anchor reads merged state from these. */
function keyPrs(keyFrame, evidence) {
    if (keyFrame.kind === 'pr') {
        var own = prByNumber(evidence, keyFrame.number);
        return own ? [own] : [];
    }
    return prsByHead(evidence, 'ai/gh-' + keyFrame.number);
}

/** Landing-history anchor: is any of the key's PRs MERGED? Any-time merged
 * state counts — a run started after the merge (gate-skipped no-op legs)
 * is as terminal as one that predates it, so post-merge keys never
 * re-flag. */
function keyPrMerged(keyFrame, evidence, cfg) {
    void cfg;
    var prs = keyPrs(keyFrame, evidence);
    for (var i = 0; i < prs.length; i++) {
        if (prIsMerged(prs[i])) return true;
    }
    return false;
}

function issueNumberFor(keyFrame) {
    return keyFrame.number; // gh-N IS the issue; pr-N's ticket number is the PR
}

/**
 * Landing evidence for one leg observation.
 * Returns { landed: bool, missing: [strings] } — missing lists EVERY absent
 * postcondition (the issue body carries the list verbatim).
 */
function landingEvidence(legType, keyFrame, obs, evidence, cfg) {
    var graceMs = ((cfg && cfg.graceMinutes) || 15) * 60000;
    var ctx = {
        startedMs: obs.startedMs,
        markers: (cfg && cfg.verdictCommentMarkers) ||
            ['Automated PR Review Completed', 'Automated Code Review'],
        landedWindowEnd: obs.endedMs === null ? null : obs.endedMs + graceMs,
        landed: false,
        missing: []
    };
    if (legType === 'dev') return devLanding(ctx, keyFrame, evidence, cfg);
    if (legType === 'review') return reviewLanding(ctx, keyFrame, evidence, cfg);
    if (legType === 'rework') return reworkLanding(ctx, keyFrame, evidence, cfg);
    // Unknown leg (row.leg outside dev/review/rework): no postcondition
    // contract exists — treat as no-evidence, never as a landing.
    ctx.missing.push('unknown leg type: ' + JSON.stringify(legType));
    return { landed: ctx.landed, missing: ctx.missing };
}

/** Dev postconditions (predicates.md §1 P1): PR with the key's head branch,
 * ≥1 commit in the run window (+grace), the dev-landed label. */
function devLanding(ctx, keyFrame, evidence, cfg) {
    var branch = headBranchFor(keyFrame, evidence, cfg);
    var devPrs = keyFrame.kind === 'issue'
        ? prsByHead(evidence, branch)
        : [prByNumber(evidence, keyFrame.number)].filter(function (p) { return !!p; });
    if (devPrs.length > 0) {
        ctx.landed = true;
    } else {
        ctx.missing.push('no PR with head ' + (branch || '<unknown branch>'));
    }
    if (hasCommitInWindow(evidence, branch, ctx.startedMs, ctx.landedWindowEnd, cfg)) {
        ctx.landed = true;
    } else {
        ctx.missing.push('no commits on ' + (branch || '<unknown branch>') + ' in run window');
    }
    if (hasLabel(evidence, issueNumberFor(keyFrame), cfg && cfg.devLandedLabel)) {
        ctx.landed = true;
    } else {
        ctx.missing.push('no ' + (cfg && cfg.devLandedLabel ? cfg.devLandedLabel : 'dev-landed') + ' label');
    }
    return { landed: ctx.landed, missing: ctx.missing };
}

/** Review postconditions (P2): a review object since run start (ANY state
 * incl. COMMENTED) or a verdict comment; plus the landing-history anchor —
 * a MERGED PR is the strongest landing evidence a review leg can have (the
 * machine merges only gated work, and post-merge the formal review objects
 * become invisible to the API — without this anchor a landed-clean key
 * re-flagged as violations and would re-file needs-human issues on every
 * enforcing tick; the merge resets the whole key's streak, §5.2). */
function reviewLanding(ctx, keyFrame, evidence, cfg) {
    var targets = reviewTargets(keyFrame, evidence);
    for (var r = 0; r < targets.length; r++) {
        if (hasReviewSince(evidence, targets[r], ctx.startedMs)) ctx.landed = true;
    }
    if (!ctx.landed) {
        ctx.missing.push('no review object posted since run start');
    }
    if (hasMarkerCommentSince(evidence, issueNumberFor(keyFrame), ctx.markers, ctx.startedMs)) {
        ctx.landed = true;
    } else {
        ctx.missing.push('no verdict comment (' + ctx.markers.join(' / ') + ') since run start');
    }
    if (keyPrMerged(keyFrame, evidence, cfg)) {
        ctx.landed = true;
    } else {
        ctx.missing.push('PR not merged yet (no landing history)');
    }
    return { landed: ctx.landed, missing: ctx.missing };
}

/** Rework postconditions (P3): head-sha advanced in the window, the
 * symmetric post-merge termination (head branches get deleted and
 * gate-skipped post-merge legs cannot commit), or a cycle-closing verdict
 * comment. */
function reworkLanding(ctx, keyFrame, evidence, cfg) {
    var headBranch = headBranchFor(keyFrame, evidence, cfg);
    if (hasCommitInWindow(evidence, headBranch, ctx.startedMs, ctx.landedWindowEnd, cfg)) {
        ctx.landed = true;
    } else {
        ctx.missing.push('no commits on ' + (headBranch || '<unknown branch>') + ' in run window');
    }
    if (keyPrMerged(keyFrame, evidence, cfg)) {
        ctx.landed = true;
    } else {
        ctx.missing.push('PR not merged yet (no landing history)');
    }
    if (hasMarkerCommentSince(evidence, issueNumberFor(keyFrame), ctx.markers, ctx.startedMs)) {
        ctx.landed = true;
    } else {
        ctx.missing.push('no cycle-closing verdict comment since run start');
    }
    return { landed: ctx.landed, missing: ctx.missing };
}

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

/** Landing evidence is evaluated for EVERY known-leg observation — P1–P3
 * need it on green legs, P5/P6 need ¬landing on green AND red legs. */
function applyLandingEvidence(keyFrame, obs, leg, evidence, cfg) {
    if (leg !== 'dev' && leg !== 'review' && leg !== 'rework') return;
    var landing = landingEvidence(leg, keyFrame, obs, evidence, cfg);
    obs.landed = landing.landed;
    obs.missing = landing.missing;
    if (obs.run.conclusion === 'success' && !landing.landed) {
        if (leg === 'dev') obs.violations.push('P1');
        if (leg === 'review') obs.violations.push('P2');
        if (leg === 'rework') obs.violations.push('P3');
    }
}

/** Volume predicates ride the same rows — P5 (over cap / short-high-volume,
 * ¬landing), P6 (red-after-spend, observe-only). */
function applyVolumeViolations(obs, leg, cfg) {
    var requests = requestsOf(obs);
    if (!leg || requests === null) return;
    var volume = volumeOverCap(cfg, leg, requests);
    if (!obs.landed && (volume.over || isShortHighVolume(cfg, obs, requests))) {
        obs.violations.push('P5');
    }
    if (evalFrame.isRed(obs.run.conclusion) && !obs.landed && volume.over) {
        obs.violations.push('P6');
    }
}

// ── strike assembly ──────────────────────────────────────────────────────────

function runEvidenceOf(obs) {
    return {
        url: obs.url || null,
        conclusion: obs.run ? obs.run.conclusion : null,
        startedAt: obs.run ? obs.run.createdAt : null,
        endedAt: obs.run ? obs.run.updatedAt : null,
        durationMinutes: Math.round(obs.durationMinutes * 10) / 10
    };
}

function makeStrike(keyFrame, predicate, legType, violating, cfg) {
    var rows = [];
    var missing = [];
    var runs = [];
    for (var i = 0; i < violating.length; i++) {
        if (violating[i].row) rows.push(violating[i].row);
        if (violating[i].missing && violating[i].missing.length > 0) {
            for (var m = 0; m < violating[i].missing.length; m++) {
                if (missing.indexOf(violating[i].missing[m]) === -1) missing.push(violating[i].missing[m]);
            }
        }
        runs.push(runEvidenceOf(violating[i]));
    }
    return {
        key: keyFrame.key,
        legType: legType,
        predicate: predicate,
        streak: violating.length,
        threshold: strikeThreshold(cfg),
        runs: runs,
        rows: rows,
        missingPostconditions: missing
    };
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

/** P4a: per (key, legType), latest `threshold` rows all source === ''. */
function emptySourceRowStrike(keyFrame, cfg) {
    var threshold = strikeThreshold(cfg);
    var byLeg = {};
    for (var i = 0; i < keyFrame.rows.length; i++) {
        var leg = String(keyFrame.rows[i].leg || '');
        (byLeg[leg] = byLeg[leg] || []).push(keyFrame.rows[i]);
    }
    for (var legKey in byLeg) {
        if (!byLeg.hasOwnProperty(legKey)) continue;
        var rows = byLeg[legKey];
        if (rows.length < threshold) continue; // FP guard: not enough history
        var empty = true;
        for (var r = rows.length - threshold; r < rows.length; r++) {
            if (String(rows[r].source) !== '') { empty = false; break; }
        }
        if (!empty) continue;
        var strike = makeStrike(keyFrame, 'P4a', legKey === '' ? null : legKey, [], cfg);
        strike.rows = rows.slice(rows.length - threshold);
        return strike;
    }
    return null;
}

/** P4b: key-level walk over ALL concluded runs — violation = rowless AND
 * older than grace; a run WITH a row resets; young rowless runs stop the
 * walk (their row may still land). */
function rowlessRunStrike(keyFrame, cfg, nowMs) {
    var threshold = strikeThreshold(cfg);
    var grace = ((cfg && cfg.graceMinutes) || 15) * 60000;
    var streak = 0;
    var violating = [];
    for (var i = keyFrame.runs.length - 1; i >= 0; i--) {
        var obs = keyFrame.runs[i];
        if (obs.row) break; // landing/reset: a row exists for this run
        var ended = obs.endedMs;
        if (ended !== null && nowMs !== null && nowMs !== undefined && ended + grace >= nowMs) {
            break; // within grace — the row may still be landing
        }
        streak++;
        violating.push(obs);
    }
    if (streak < threshold) return null;
    violating.reverse();
    return makeStrike(keyFrame, 'P4b', null, violating, cfg);
}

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
        var pairs = groupByLegType(keyFrame.runs);
        for (var leg in pairs) {
            if (!pairs.hasOwnProperty(leg)) continue;
            var observations = pairs[leg];
            var s;
            if ((s = landingStrike(keyFrame, observations, 'P1', cfg)) !== null) strikes.push(s);
            if ((s = landingStrike(keyFrame, observations, 'P2', cfg)) !== null) strikes.push(s);
            if ((s = landingStrike(keyFrame, observations, 'P3', cfg)) !== null) strikes.push(s);
            if ((s = volumeStrike(keyFrame, observations, cfg)) !== null) strikes.push(s);
            if ((s = redAfterSpendStrike(keyFrame, observations, cfg)) !== null) strikes.push(s);
        }
    }

    var p4a = emptySourceRowStrike(keyFrame, cfg);
    if (p4a !== null) strikes.push(p4a);
    var p4b = rowlessRunStrike(keyFrame, cfg, frame.nowMs);
    if (p4b !== null) strikes.push(p4b);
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
