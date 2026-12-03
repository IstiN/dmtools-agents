/**
 * tokenBurnStrikeBuild — the strike-record builder + the P4b rowless-run
 * walk for the token-burn defender (extracted from tokenBurnPredicates.js:
 * the module-size ratchet owns one builder module; the predicates file
 * aliases these in, call sites unchanged).
 *
 * The strike record is the FIXTURE CONTRACT shape shared with the analyst
 * pack (strikeFamily.strikeRecords): key, legType, predicate, streak,
 * threshold, runs, rows, missingPostconditions — the defender never assigns
 * and the analyst re-uses the records verbatim.
 *
 * GraalJS-compatible: var/plain functions, JSON-safe structures, no globals.
 */

'use strict';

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

/** The run evidence a violating observation carries (probe-only fields). */
function runEvidenceOf(obs) {
    return {
        url: obs.url || null,
        conclusion: obs.run ? obs.run.conclusion : null,
        startedAt: obs.run ? obs.run.createdAt : null,
        endedAt: obs.run ? obs.run.updatedAt : null,
        durationMinutes: Math.round(obs.durationMinutes * 10) / 10
    };
}

/** The strike record in the fixture contract shape (rows/missing merged
 *  across the violating observations, order preserved). `sourceKeys` (D2/D5)
 *  lists the run-name keys the violating observations came from — the issue
 *  body names them per section (a family entity's failing legs may span
 *  gh-N and its member pr-M). Row-built strikes (P4a) pass no observations
 *  and inherit the entity's member keys. */
/** One observation's run-name key, deduped into sourceKeys (D2/D5). */
function collectSourceKey(sourceKeys, obs) {
    if (obs.run && obs.run.key && sourceKeys.indexOf(obs.run.key) === -1) {
        sourceKeys.push(obs.run.key);
    }
}

/** One observation's missing postcondition names (deduped, order kept). */
function collectMissing(missing, obs) {
    if (obs.missing && obs.missing.length > 0) {
        for (var m = 0; m < obs.missing.length; m++) {
            if (missing.indexOf(obs.missing[m]) === -1) missing.push(obs.missing[m]);
        }
    }
}

function makeStrike(keyFrame, predicate, legType, violating, cfg) {
    var rows = [];
    var missing = [];
    var runs = [];
    var sourceKeys = [];
    for (var i = 0; i < violating.length; i++) {
        collectSourceKey(sourceKeys, violating[i]);
        if (violating[i].row) rows.push(violating[i].row);
        collectMissing(missing, violating[i]);
        runs.push(runEvidenceOf(violating[i]));
    }
    return {
        key: keyFrame.key,
        sourceKeys: sourceKeys.length > 0 ? sourceKeys : (keyFrame.sourceKeys || []).slice(),
        legType: legType,
        predicate: predicate,
        streak: violating.length,
        threshold: strikeThreshold(cfg),
        runs: runs,
        rows: rows,
        missingPostconditions: missing
    };
}

/** The run may still be landing (within the grace window) — P4b must not
 *  count it as rowless-violating. */
function withinGrace(ended, grace, nowMs) {
    return ended !== null && nowMs !== null && nowMs !== undefined && ended + grace >= nowMs;
}

/** The trailing run observations since the last landing/reset (a row or the
 *  grace window stops the walk), newest first -> oldest last. */
function trailingViolations(keyFrame, grace, nowMs) {
    var violating = [];
    for (var i = keyFrame.runs.length - 1; i >= 0; i--) {
        var obs = keyFrame.runs[i];
        if (obs.row) break; // landing/reset: a row exists for this run
        if (withinGrace(obs.endedMs, grace, nowMs)) {
            break; // within grace — the row may still be landing
        }
        violating.push(obs);
    }
    violating.reverse();
    return violating;
}

/** P4b 'rowless run': the trailing run walk found a threshold-sized streak
 *  of grace-expired runs with no token row — the leg burned and landed
 *  nothing. */
function rowlessRunStrike(keyFrame, cfg, nowMs) {
    var grace = ((cfg && cfg.graceMinutes) || 15) * 60000;
    var violating = trailingViolations(keyFrame, grace, nowMs);
    if (violating.length < strikeThreshold(cfg)) return null;
    return makeStrike(keyFrame, 'P4b', null, violating, cfg);
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        strikeThreshold: strikeThreshold,
        capFor: capFor,
        makeStrike: makeStrike,
        rowlessRunStrike: rowlessRunStrike
    };
}
