/**
 * tokenUsageNopRows.js — gh-1615 no-op zero-token row projection for the
 * token-usage reporter, extracted from aiTeammateTokenUsageReporter.js
 * (the module-size ratchet owns the split; the reporter keeps the anchor-
 * aware buildNopTokenRow composition and aliases the pure parts back).
 *
 * A fast SUCCESS run with NO token usage is the guard latch-off /
 * duplicate-dispatch shape (zero AI work — genuinely nothing to report).
 * The defender's P4b walk counts such a run as rowless-violating; the
 * projected no-op row makes it join AND reset instead. Bound to the
 * defender's rowlessMinDurationMinutes default (3 min): published no-op
 * rows cover exactly the population the exemption covers. Slow zero-usage
 * runs project NOTHING — a burn whose ledger never landed must stay
 * rowless or P4b goes blind. Reports (CSV/JSON/HTML) are untouched: the
 * no-op rows ride the keyed tokens projection only.
 *
 * Pure functions, no Node APIs, JSON-safe data.
 */

'use strict';

/** Fast-success bound: the defender's 3-min rowlessMinDurationMinutes. */
var NOP_ROW_MAX_SECONDS = 180;

/** True when a zero-usage run is the no-op shape: concluded success and
 *  fast. durationSeconds 0 (unparseable stamps) never projects — an
 *  untimed run cannot prove it was fast. */
function isNoOpRun(run, durationSeconds) {
    return String((run && run.conclusion) || '') === 'success' &&
        durationSeconds > 0 && durationSeconds < NOP_ROW_MAX_SECONDS;
}

/** The zero-token no-op row shape: `at` is the run END stamp (the row
 *  joins the defender's legacy window fallback too, delta ≈ 0 — not just
 *  the runId join), `source: 'no-op'` is a legitimate source (never the
 *  P4a empty-source population), `runId` rides the deterministic join. */
function zeroTokenRowOf(leg, at, runId) {
    return {
        leg: leg,
        at: at,
        prompt: 0,
        completion: 0,
        total: 0,
        cacheRead: 0,
        requests: 0,
        source: 'no-op',
        model: '',
        runId: runId
    };
}

/** Cache a zero-usage run (the noUsage marker); `nop` (gh-1615) rides the
 *  entry so the projection survives cache-only rebuilds. */
function cacheNoUsage(state, runId, options, nop) {
    if (!options.useCache) return;
    var entry = { runId: runId, noUsage: true, cachedAt: new Date().toISOString() };
    if (nop) entry.nop = nop; // gh-1615: the no-op projection survives cache-only rebuilds
    state.cache.entries[runId] = entry;
}

/** The cache's no-op entries (cache-only rebuild): the projected rows. */
function collectCacheNops(cache) {
    var nops = [];
    Object.keys((cache && cache.entries) || {}).forEach(function(runId) {
        var entry = cache.entries[runId];
        if (entry && entry.nop) nops.push(entry.nop);
    });
    return nops;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        NOP_ROW_MAX_SECONDS: NOP_ROW_MAX_SECONDS,
        isNoOpRun: isNoOpRun,
        zeroTokenRowOf: zeroTokenRowOf,
        cacheNoUsage: cacheNoUsage,
        collectCacheNops: collectCacheNops
    };
}
