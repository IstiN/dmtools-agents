/**
 * tokenBurnEvalRows — time/field primitives + the agents-tokens.json row
 * normalizer for the token-burn defender frame (extracted from
 * tokenBurnEval.js: the module-size ratchet owns one rows module; the eval
 * file aliases these back in, call sites unchanged).
 *
 * The row shape is the factory-data contract: request counts + source only —
 * the proven dossier carries NO token amounts (the analyst's tokens:null
 * honesty is a behavior-test finding, keep it).
 *
 * GraalJS-compatible: var/plain functions, no Node APIs, JSON-safe data.
 * No dmtools globals — everything arrives as plain arguments.
 */

'use strict';

var MS_PER_MINUTE = 60000;

// gh-1615: 2 missed every long-post-tail leg (the row publishes at the
// leg's own post step while `endedAt` waits for ALL post steps — the live
// case landed 29 s outside). 10 absorbs the verdict/registry/resolve
// tail; deterministic runId rows bypass the window entirely.
var DEFAULT_ROW_WINDOW_BEFORE_MINUTES = 10;
var DEFAULT_GRACE_MINUTES = 15;

/** ISO-8601 → epoch ms, or null when unparsable/absent. */
function parseMs(iso) {
    if (iso === null || iso === undefined || iso === '') return null;
    var ms = Date.parse(String(iso));
    return isNaN(ms) ? null : ms;
}

/** Row `at` stamp → epoch ms (null when absent/unparsable). */
function rowAtMs(row) {
    return parseMs(row && row.at);
}

/** First non-null/undefined/empty-string value among the candidates. */
function firstDefined() {
    for (var i = 0; i < arguments.length; i++) {
        var v = arguments[i];
        if (v !== null && v !== undefined && v !== '') return v;
    }
    return null;
}

/** Numeric field guard: the number, or null for anything else. */
function numberOrNull(value) {
    return typeof value === 'number' ? value : null;
}

/** '' IS a meaningful source (the P4a population) — only absent stays ''. */
function rowSourceOf(raw) {
    return (raw.source === undefined || raw.source === null) ? '' : String(raw.source);
}

/** The row's runId in its string form (null for legacy rows — absent/blank).
 *  REST ids arrive numeric, the producer's printf row is a string — one
 *  spelling for the join comparisons. */
function rowRunIdRaw(raw) {
    var id = firstDefined(raw.runId, null);
    return (id === null || id === undefined || id === '') ? null : String(id);
}

/** Normalize one agents-tokens.json row (unknown fields dropped).
 *  `runId` (gh-1615): the producing leg's workflow run id — the defender's
 *  deterministic row↔run join key; null on legacy rows (they ride the
 *  timestamp window fallback). */
function normalizeRow(raw) {
    if (!raw || typeof raw !== 'object') return null;
    return {
        leg: firstDefined(raw.leg, null),
        at: firstDefined(raw.at, null),
        requests: numberOrNull(raw.requests),
        source: rowSourceOf(raw),
        total: numberOrNull(raw.total),
        prompt: numberOrNull(raw.prompt),
        completion: numberOrNull(raw.completion),
        cacheRead: numberOrNull(raw.cacheRead),
        model: firstDefined(raw.model, null),
        runId: rowRunIdRaw(raw)
    };
}

/** Sort rows by the `at` stamp: absent stamps first (factory-data order). */
function byRowAt(a, b) {
    var am = rowAtMs(a), bm = rowAtMs(b);
    if (am === null && bm === null) return 0;
    if (am === null) return -1;
    if (bm === null) return 1;
    return am - bm;
}

/** Normalized rows, sorted by `at` (junk rows dropped). */
function normalizedRowsSorted(raw) {
    if (!Array.isArray(raw)) return [];
    var out = [];
    for (var i = 0; i < raw.length; i++) {
        var row = normalizeRow(raw[i]);
        if (row) out.push(row);
    }
    out.sort(byRowAt);
    return out;
}

// ── the row↔run join (gh-1615 — moved here with the window primitives;
// tokenBurnEval.js aliases these back in, call sites unchanged) ──────────────
// The producer stamps `at` at publish time while GitHub stamps run `endedAt`
// only after ALL post steps finish — a long-post-tail leg's row lands outside
// any fixed window and the run reads rowless (false P4b). Rows published with
// a `runId` (the leg's own workflow run id) therefore join their run
// DIRECTLY; the timestamp window stays only as the fallback for legacy rows.

/** The join window's grace half in ms. */
function joinGraceMs(cfg) {
    return ((cfg && cfg.graceMinutes) || DEFAULT_GRACE_MINUTES) * MS_PER_MINUTE;
}

/** The join window's before half in ms (a junk/negative cfg keeps the default). */
function joinBeforeMs(cfg) {
    var beforeCfg = cfg ? cfg.rowWindowBeforeMinutes : undefined;
    return (typeof beforeCfg === 'number' && beforeCfg >= 0
        ? beforeCfg : DEFAULT_ROW_WINDOW_BEFORE_MINUTES) * MS_PER_MINUTE;
}

/** Row `at` inside the join window [end − before, end + grace]. */
function rowInWindow(row, endedMs, cfg) {
    var at = rowAtMs(row);
    if (at === null || endedMs === null) return false;
    return at >= (endedMs - joinBeforeMs(cfg)) && at <= (endedMs + joinGraceMs(cfg));
}

/** Closest-to-run-end row inside the join window, or null. */
function matchRow(rows, endedMs, cfg) {
    var best = null;
    var bestDelta = null;
    for (var i = 0; i < rows.length; i++) {
        if (!rowInWindow(rows[i], endedMs, cfg)) continue;
        var delta = Math.abs(rowAtMs(rows[i]) - endedMs);
        if (bestDelta === null || delta < bestDelta) {
            best = rows[i];
            bestDelta = delta;
        }
    }
    return best;
}

/** The run's id as a string ('' when the run record carries none). */
function runIdOf(run) {
    return (run && run.id != null) ? String(run.id) : '';
}

/** The row's runId as a string ('' for legacy rows — absent/blank). */
function rowRunIdOf(row) {
    var id = row ? row.runId : null;
    return (id === null || id === undefined || id === '') ? '' : String(id);
}

/** The newest-`at` row published for exactly this runId, or null. */
function newestRowForRunId(rows, runId) {
    var best = null;
    for (var i = 0; i < rows.length; i++) {
        if (rowRunIdOf(rows[i]) !== runId) continue;
        if (best === null || rowAtMs(rows[i]) >= rowAtMs(best)) best = rows[i];
    }
    return best;
}

/** The legacy (runId-less) rows — the only population the timestamp window
 *  may match, so a foreign run's deterministic row is never stolen into
 *  another run's window. */
function legacyRowsOf(rows) {
    var out = [];
    for (var i = 0; i < rows.length; i++) {
        if (rowRunIdOf(rows[i])) continue;
        out.push(rows[i]);
    }
    return out;
}

/** runId-first join over ALREADY-NORMALIZED rows: the newest-`at` row
 *  carrying this runId wins outright; with none the timestamp window
 *  applies to the legacy (runId-less) rows only. `endedMs` is the
 *  caller's run-end epoch ms (null when the run carries no end stamp). */
function matchRowForRunId(rows, runId, endedMs, cfg) {
    if (!runId) return matchRow(legacyRowsOf(rows), endedMs, cfg);
    var best = newestRowForRunId(rows, runId);
    if (best !== null) return best;
    return matchRow(legacyRowsOf(rows), endedMs, cfg);
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        parseMs: parseMs,
        rowAtMs: rowAtMs,
        firstDefined: firstDefined,
        normalizeRow: normalizeRow,
        normalizedRowsSorted: normalizedRowsSorted,
        joinGraceMs: joinGraceMs,
        joinBeforeMs: joinBeforeMs,
        rowInWindow: rowInWindow,
        matchRow: matchRow,
        runIdOf: runIdOf,
        rowRunIdOf: rowRunIdOf,
        matchRowForRunId: matchRowForRunId
    };
}
