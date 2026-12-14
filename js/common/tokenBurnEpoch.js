/**
 * tokenBurnEpoch — the closed-issue epoch mute for the token-burn defender.
 *
 * Owner design (2026-12-08, verdicts Q1–Q4): a human closing an entity's
 * reaction issue means "fixed everything for this entity" — the entity's
 * ENTIRE pre-epoch run history stops being evidence. The epoch is
 * max(closedAt) over CLOSED issues carrying any of the entity's tb: dedup
 * labels (tb:gh-N ∪ tb:pr-M family — tokenBurnReaction.dedupeLabelsFor
 * parity; the label-set shape lives here as dedupeLabelsForKeys and the
 * reaction delegates to it, ONE implementation).
 *
 *   - Q1 per-entity: closing ANY reaction issue of the entity mutes ALL
 *     predicates for THAT entity (counters reset, listen fresh); no parsing
 *     of what was fixed.
 *   - Q2 the mute slices PER-ENTITY observations at frame assembly
 *     (tokenBurnEval.buildFrame, via the epochProbe this module wires);
 *     the shared tick-wide inputs (rowsMap, the run list) are NEVER
 *     filtered — other entities need them intact and P4a/P4b's per-entity
 *     walks must not see manufactured orphans.
 *   - Q3 NO config knob — unconditional core behavior (this module takes
 *     no epoch switch; the caller may skip probing only by not wiring an
 *     epochProbe, which tests/legacy callers do).
 *   - Q4 the closed-issue probe is LABEL-SEARCH ONLY
 *     (io.searchClosedIssuesByLabel, `is:closed`); NO title probe. A closed
 *     issue that lost its labels is an accepted blind spot (the same
 *     non-atomicity class as the open dedup).
 *
 * Reopen revokes: the epoch applies ONLY while the issue's state is closed.
 * The search filters `is:closed` server-side AND strongestEpochFrom
 * re-checks the state on every hit — but the server filter is the
 * AUTHORITY on closedness (trust boundary, live polygon drill
 * 2026-12-08): a hit WITHOUT a state field accepts (it is a closed search
 * result by construction), and only an EXPLICIT non-closed state
 * ('open', 'reopened', any case) rejects — a stale payload for a reopened
 * issue must not resurrect an epoch (state=open → the full history window
 * returns). The closedAt source accepts BOTH spellings (closedAt ||
 * closed_at — the io adapter normalizes GitHub REST snake_case items, but
 * this module stays defensive against either shape). A hit without a
 * parseable closedAt cannot set the boundary and never contributes.
 *
 * Revival: strikes derive ONLY from post-epoch concluded runs (the slicing
 * happens in buildFrame; the streak machinery then starts from zero);
 * strikeThreshold fresh violations file a NEW reaction issue whose body
 * carries the ci_analyst-precedent linkage line (revivalLinkLine):
 * `Follows up #<oldIssueNumber> (closed at <ISO closedAt>)`.
 *
 * IO is injected as plain arguments (no dmtools globals here): every probe
 * failure is loud on console and non-fatal (that label yields nothing — no
 * epoch means the pre-feature full-history behavior).
 *
 * GraalJS-compatible: var/plain functions, hoisted requires (gh-823), no
 * Node APIs, JSON-safe structures.
 */

'use strict';

// parseMs: the ISO→ms primitive shared with the eval frame (one Date-parsing
// implementation across the defender's modules).
var parseMs = require('./tokenBurnEvalRows.js').parseMs;

// ── the tb: dedup label set ──────────────────────────────────────────────────

/** The tb: dedup labels for ONE entity from its key + source keys (order
 *  preserved, deduped): tb:<key> first, then every member source key's
 *  label — needs-human issues filed by earlier pack rounds carry tb:pr-<m>
 *  (pr keys were standalone entities then), and a closed tb:pr-M must set
 *  the epoch for the tb:gh-N filing of the same burn (r2 FINDING 3 parity).
 *  tokenBurnReaction.dedupeLabelsFor delegates here (one implementation). */
function dedupeLabelsForKeys(key, sourceKeys) {
    var labels = ['tb:' + String(key)];
    var keys = Array.isArray(sourceKeys) ? sourceKeys : [];
    for (var k = 0; k < keys.length; k++) {
        var label = 'tb:' + String(keys[k]);
        if (labels.indexOf(label) === -1) labels.push(label);
    }
    return labels;
}

// ── closed-issue candidates ──────────────────────────────────────────────────

/** One usable epoch candidate { issue, closedAt, epochMs } from a search
 *  hit, or null. The shape tolerance lives in the inner helpers below —
 *  the state check (stateRejectsOf) owns the closedness trust boundary,
 *  the closedAt read (closedAtMsOf) owns both spellings + the parse —
 *  and this function composes them: a non-object hit, a rejecting state,
 *  or an unparsable boundary each yield null (never a candidate). */
function closedIssueCandidateOf(issue) {
    /** TRUST BOUNDARY (live polygon drill 2026-12-08): the search bridge
     *  filters `is:closed` SERVER-SIDE and is the authority on
     *  closedness, so a MISSING state ACCEPTS (a hit without a state
     *  field is still a closed search result) and ONLY an EXPLICIT
     *  non-closed state rejects (state 'open'/'OPEN'/'reopened' = stale/
     *  reopened payload — REOPEN REVOKES: the epoch applies only while
     *  the issue is closed). */
    function stateRejectsOf(issue) {
        var state = String(issue.state || '').toLowerCase();
        return state !== '' && state !== 'closed';
    }
    /** The hit's closedAt in EITHER spelling — closedAt || closed_at (the
     *  io adapter normalizes REST snake_case items, but the module stays
     *  defensive) — with its parsed ms; null when the value cannot set
     *  the boundary (a hit without a parseable closedAt in either
     *  spelling never contributes). */
    function closedAtMsOf(issue) {
        var closedAt = issue.closedAt || issue.closed_at;
        var ms = parseMs(closedAt);
        return ms === null ? null : { closedAt: closedAt, epochMs: ms };
    }
    /** The hit's issue number, or null when missing (defensive shape). */
    function candidateNumberOf(issue) {
        return issue.number !== undefined && issue.number !== null ? issue.number : null;
    }
    if (!issue || typeof issue !== 'object') return null;
    if (stateRejectsOf(issue)) return null;
    var boundary = closedAtMsOf(issue);
    if (boundary === null) return null;
    return {
        issue: candidateNumberOf(issue),
        closedAt: String(boundary.closedAt),
        epochMs: boundary.epochMs
    };
}

/** The strongest epoch candidate of one closed-issue search result:
 *  max(closedAt) (owner Q-dedup: multiple closed issues → the LATEST close
 *  is the epoch — the earliest would unmute evidence the human closed
 *  later); ties keep the first hit. Null when no hit is usable. */
function strongestEpochFrom(closedIssues) {
    var best = null;
    var list = Array.isArray(closedIssues) ? closedIssues : [];
    for (var i = 0; i < list.length; i++) {
        var candidate = closedIssueCandidateOf(list[i]);
        if (candidate && (best === null || candidate.epochMs > best.epochMs)) best = candidate;
    }
    return best;
}

/** One label's closed-issue search through the injected io: a missing
 *  bridge degrades to [] quietly; a throwing bridge is loud on console and
 *  degrades to [] (that label yields nothing — never fatal). */
function closedIssuesByLabel(io, cfg, label) {
    if (!io || typeof io.searchClosedIssuesByLabel !== 'function') return [];
    try {
        return io.searchClosedIssuesByLabel(cfg, label) || [];
    } catch (e) {
        console.error('token-burn: closed-issue epoch probe failed for ' + label +
            ' (' + e + ')');
        return [];
    }
}

/** The epoch provenance for ONE entity over its dedup label set:
 *  max(closedAt) across the closed issues every label search returns —
 *  { issue, closedAt, epochMs } | null (null = no epoch = the entity
 *  evaluates its full history window, the pre-feature behavior). */
function probeEntityEpoch(io, cfg, labels) {
    var best = null;
    var list = Array.isArray(labels) ? labels : [];
    for (var i = 0; i < list.length; i++) {
        var candidate = strongestEpochFrom(closedIssuesByLabel(io, cfg, list[i]));
        if (candidate && (best === null || candidate.epochMs > best.epochMs)) best = candidate;
    }
    return best;
}

// ── revival linkage (ci_analyst precedent) ───────────────────────────────────

/** The linkage line for a revived entity's NEW reaction issue body:
 *  `Follows up #<oldIssueNumber> (closed at <ISO closedAt>)`. Reads the
 *  epoch sources the defender stamps on cfg (cfg.epochSources[key] — the
 *  D4-surviving provenance of THIS tick); null when the entity carries no
 *  epoch source (the pre-feature body shape). */
function revivalLinkLine(cfg, key) {
    var sources = (cfg && cfg.epochSources) || null;
    var source = sources ? sources[key] : null;
    if (!source || source.issue === undefined || source.issue === null) return null;
    return 'Follows up #' + source.issue + ' (closed at ' + String(source.closedAt || '?') + ')';
}

// ── exports ──────────────────────────────────────────────────────────────────

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        dedupeLabelsForKeys: dedupeLabelsForKeys,
        closedIssueCandidateOf: closedIssueCandidateOf,
        strongestEpochFrom: strongestEpochFrom,
        probeEntityEpoch: probeEntityEpoch,
        revivalLinkLine: revivalLinkLine
    };
}
