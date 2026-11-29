// gh-1555 — the stale review-carrier sweep (the ai_reviewing latch expiry).
//
// The review leg stamps `ai_reviewing` on the PR (+ the linked issue) at
// leg start and clears it wherever the leg CONCLUDES: verdict time, the
// missing-review-data exit, the leg's own failure path (js/common/
// reviewCarrier.js). Every clear lives INSIDE the leg process — a leg killed
// at the runner level (cancelled run, dead runner) or a stamp from a path
// that never reaches a clear leaks the carrier forever. Live incident
// (gh-1555): an external PR sat 8+ hours armed `agent:review` + stale
// `ai_reviewing` with zero leg runs — every review arming rule skips on the
// carrier, so the PR starves silently while the SM keeps pumping other PRs. No monitor flags it (no red X, no failed run).
//
// This module heals the aftermath: a post-lane sweep (runs AFTER every
// dispatch lane of the tick, sibling of the gh-1097 naked-PR sweep) clears
// the carrier from any PR whose head has NO active leg run. Liveness is the
// SAME probe vocabulary the dispatch gate uses (gh-1028 branch gate +
// gh-1075 fork gate, js/common/branchLegGuard.js): an in_progress run always
// wins, a queued/waiting run wins while fresh — so a live leg can never be
// swept, and the residual run-list indexing lag (a just-dispatched run not
// yet visible) is closed a second time by the dispatch-time leg guard the
// cleared arm flows through before any trigger.
//
// Scope: BOTH anchors the carrier is stamped on (the PR + the linked issue
// from the branch name and the body's trailing closes reference). One audit
// comment per head (marker dedup, gh-1097 shape) — a re-stamp on the SAME
// head is cleared silently, a NEW head comments again. No dispatch from this
// sweep: the next tick's normal lanes pick the re-armed `agent:review` up.
//
// Non-fatal end to end: a failed label write or a dead tracker degrades to
// the pre-sweep behavior (the leaked carrier still starves that PR) without
// breaking the tick.
//
// GraalJS-clean: var + plain functions, JSON-safe data only.
'use strict';

var reviewCarrierModule = require('./reviewCarrier.js');

var CARRIER_LABEL = 'ai_reviewing';

var MARKER_PREFIX = '<!-- dmtools:review-latch-sweep ';
var MARKER_RE = /<!-- dmtools:review-latch-sweep (\{[^\n]*?\}) -->/;

function labelNames(raw) {
    return (raw || []).map(function (l) { return (l && l.name) || l; });
}

function carrierPresent(prLabels) {
    return labelNames(prLabels).indexOf(CARRIER_LABEL) !== -1;
}

// Both anchors the stamp side uses: the branch-encoded issue ('ai/gh-77')
// first, then the body's trailing closes/fixes/resolves reference — deduped,
// numbers only. Empty when the PR names no issue (PR-only carrier).
function linkedIssuesOf(pr) {
    var found = [];
    var byBranch = reviewCarrierModule.branchLinkedIssueNumber(pr.head && pr.head.ref);
    if (byBranch !== null) found.push(byBranch);
    var byBody = reviewCarrierModule.parseLinkedIssueNumber(pr.body);
    if (byBody !== null && found.indexOf(byBody) === -1) found.push(byBody);
    return found;
}

// Marker payload parsed out of one comment for a marker family, or null
// (absent marker / unparseable payload). Mirrors the nakedPrReconcile
// (gh-1097) shape: the regex/JSON branches live in this one small helper,
// the per-family readers stay one-liners.
function markerPayload(comment, re) {
    var m = re.exec(String((comment && comment.body) || ''));
    if (!m) return null;
    try { return JSON.parse(m[1]) || null; } catch (e) { return null; }
}

// Head sha recorded in one sweep marker, or null.
function markerHead(comment) {
    var p = markerPayload(comment, MARKER_RE);
    return p ? (p.head || null) : null;
}

// True when a sweep marker on the PR records THIS head — the carrier's
// staleness on this head is already on the page; only the clear repeats.
function alreadySwept(comments, head) {
    if (!head) return false;
    return (comments || []).some(function (c) { return markerHead(c) === head; });
}

function buildAuditComment(plan) {
    var meta = { pr: plan.pr, issues: plan.issues, head: plan.head || null };
    return MARKER_PREFIX + JSON.stringify(meta) + ' -->\n' +
        '🧹 **Stale review-carrier sweep (gh-1555)**: `ai_reviewing` sat on this PR with ' +
        '**no active review leg** on head ' + (plan.head ? '`' + plan.head + '`' : '(unknown head)') +
        ' — the leg that stamped it exited without reaching its verdict (cancelled run / crashed leg). ' +
        'Cleared the carrier so the armed review can be consumed on the next reconcile tick.';
}

// Decision for one PR: null (untouched) or { pr, branch, head, issues }.
// deps.legLive(prNumber, branch) is the caller-wired liveness probe — a
// live leg owns the carrier (the sweep must never clear under it).
function planFor(pr, deps) {
    if (!pr || !carrierPresent(pr.labels)) return null;
    var branch = String((pr.head && pr.head.ref) || '');
    if (deps.legLive(pr.number, branch)) return null;
    return { pr: pr.number, branch: branch, head: (pr.head && pr.head.sha) || null,
        issues: linkedIssuesOf(pr) };
}

function quietRemove(deps, n, label) {
    try {
        deps.removeLabel(n, label);
    } catch (e) {
        deps.log('  🧹 review-latch sweep: carrier clear failed on #' + n + ' (non-fatal): ' + (e.message || e));
    }
}

function applyPlan(plan, deps) {
    deps.log('  🧹 review-latch sweep: pr#' + plan.pr + ' stale ai_reviewing (no active leg on ' +
        plan.branch + ')' + (deps.dry ? ' [DRY]' : ''));
    if (deps.dry) return;
    quietRemove(deps, plan.pr, CARRIER_LABEL);
    (plan.issues || []).forEach(function (n) { quietRemove(deps, n, CARRIER_LABEL); });
    var comments = typeof deps.prComments === 'function' ? deps.prComments(plan.pr) : [];
    if (!alreadySwept(comments, plan.head)) {
        deps.comment(plan.pr, buildAuditComment(plan));
    }
}

// deps: { legLive(n, branch), removeLabel(n, l), prComments(n), comment(n, body),
//         log, dry }. Returns the applied plans.
function sweep(prs, deps) {
    var plans = (prs || []).map(function (pr) { return planFor(pr, deps); })
        .filter(function (p) { return p !== null; });
    plans.forEach(function (p) { applyPlan(p, deps); });
    return plans;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        CARRIER_LABEL: CARRIER_LABEL,
        MARKER_RE: MARKER_RE,
        labelNames: labelNames,
        carrierPresent: carrierPresent,
        linkedIssuesOf: linkedIssuesOf,
        markerHead: markerHead,
        alreadySwept: alreadySwept,
        buildAuditComment: buildAuditComment,
        planFor: planFor,
        applyPlan: applyPlan,
        sweep: sweep
    };
}
