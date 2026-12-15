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

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        parseMs: parseMs,
        rowAtMs: rowAtMs,
        firstDefined: firstDefined,
        normalizeRow: normalizeRow,
        normalizedRowsSorted: normalizedRowsSorted
    };
}
