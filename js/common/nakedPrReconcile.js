// gh-1097 — reconciliation sweep for naked PRs.
//
// Every SM lane is label-driven on the PR side; the escalation/reset paths
// (gh-957 rework-loop escalation, BEHIND strips, gh-807 verdict strip) can
// leave an OPEN PR with ZERO lifecycle labels while its linked issue is
// still mid-flow (agent:review / agent:rework / status:In Review / In
// Rework). No query matches such a PR again (live: dart #426, fa #1693).
//
// This module heals the aftermath: a post-lane sweep (runs AFTER every
// dispatch lane of the tick) re-derives the PR-side arm label from the
// issue state and posts ONE audit comment per re-arm. It never dispatches
// — the next tick's normal lanes pick the PR up (AC3).
//
// Excluded by design (AC2): blocked / needs-human / validation_failed on
// the PR or the issue, and human-authored PRs (not machine-authored and
// not on a machine `ai/` branch).
//
// Re-arm loop guard: the marker carries the PR head sha; a PR already
// re-armed on the same head (marker present) is skipped — a lane that
// consumes the label must not get a fresh arm + comment every tick. A new
// head re-opens the sweep. Limit: the caller lists open PRs with a single
// github_list_prs call (the bridge exposes no page/perPage), so only the
// first page of open PRs is swept.
'use strict';

var LIFECYCLE_LABELS = [
    'agent:review', 'agent:rework', 'agent:dev', 'ai_developed',
    'ai_validating', 'ai_validated', 'pr_approved', 'validation_failed',
    // gh-1540: the review leg's in-progress carrier — a PR mid-review is
    // not a naked PR (the sweep must never re-arm under a live carrier).
    'ai_reviewing',
    'blocked', 'needs-human', 'rework-loop-escalated'
];

var EXCLUDED_LABELS = ['blocked', 'needs-human', 'validation_failed'];

// Issue label → PR-side arm label (first match wins).
var REARM_TABLE = [
    { from: 'agent:review', to: 'agent:review' },
    { from: 'status:In Review', to: 'agent:review' },
    { from: 'agent:rework', to: 'agent:rework' },
    { from: 'status:In Rework', to: 'agent:rework' }
];

var MARKER_PREFIX = '<!-- dmtools:naked-pr-rearm ';

// gh-1585: the rework arm's belt-and-suspenders evidence — the closed
// no-op lap records are read through the existing reworkLoopGuard marker
// machinery (parseLapMarkers + isNopLap). No marker literals are declared
// here; the prefix/payload grammar stays owned by reworkLoopGuard.js.
var reworkLoopGuard = require('./reworkLoopGuard.js');
var reviewVerdicts = require('./reviewVerdicts.js');

// gh-1387 comment-reduction (L2): when the label strip that left the PR
// naked is itself explained by a gh-840 consumption audit marker on the
// SAME head, the re-arm comment must not repeat the full consumption
// story — the consume comment posted seconds earlier already tells it.
// The marker payload is byte-identical in both variants (the same-head
// dedup anchor and any future parser read the marker, never the tail).
var CONSUME_MARKER_RE = /<!-- dmtools:rework-consume (\{[^\n]*?\}) -->/;
function hasAny(labels, wanted) {
    var list = labels || [];
    return wanted.some(function (w) { return list.indexOf(w) !== -1; });
}

function isNakedPr(prLabels, lifecycleLabels) {
    return !hasAny(prLabels, lifecycleLabels || LIFECYCLE_LABELS);
}

// pr.machine: precomputed machine-authorship (author allowlist OR an ai/
// branch marker) — the caller owns the identity knob resolution.
function excluded(prLabels, issueLabels, pr) {
    if (hasAny(prLabels, EXCLUDED_LABELS)) return true;
    if (hasAny(issueLabels, EXCLUDED_LABELS)) return true;
    return !(pr && pr.machine);
}

function rearmLabelFor(issueLabels) {
    var list = issueLabels || [];
    for (var i = 0; i < REARM_TABLE.length; i++) {
        if (list.indexOf(REARM_TABLE[i].from) !== -1) return REARM_TABLE[i].to;
    }
    return null;
}

function buildAuditComment(prNumber, issueNumber, label, head, explained) {
    var meta = { pr: prNumber, issue: issueNumber, label: label, head: head || null };
    var tail = explained
        ? '🩹 re-armed `' + label + '` — naked because agent:rework was consumed on this head' +
          ' (gh-840 audit for this head); the next SM tick dispatches normally.'
        : '🩹 **Naked-PR reconciliation (gh-1097)**: this PR carried no lifecycle labels while ' +
          'linked issue #' + issueNumber + ' is still in flow — re-armed `' + label + '`. ' +
          'No dispatch from this sweep; the next SM tick picks it up.';
    return MARKER_PREFIX + JSON.stringify(meta) + ' -->\n' + tail;
}

function labelNames(raw) {
    return (raw || []).map(function (l) { return (l && l.name) || l; });
}

var BRANCH_RE = /^ai\/gh-(\d+)$/;

// Linked issue: branch ai/gh-N first, then the body scraper (closing
// keywords — githubSource.linkedIssueNumber) the caller injects.
function linkedIssueOf(pr, bodyLinker) {
    var m = BRANCH_RE.exec(String((pr.head && pr.head.ref) || ''));
    if (m) return parseInt(m[1], 10);
    return bodyLinker(pr.body) || null;
}

// Decision for one PR: null (untouched) or { pr, issue, label }.
function planFor(pr, deps) {
    var prLabels = labelNames(pr.labels);
    if (!isNakedPr(prLabels)) return null;
    var issue = linkedIssueOf(pr, deps.bodyLinker);
    if (!issue) return null;
    var issueLabels = deps.issueLabels(issue) || [];
    if (excluded(prLabels, issueLabels, { machine: deps.isMachine(pr) })) return null;
    var label = rearmLabelFor(issueLabels);
    return label ? { pr: pr.number, issue: issue, label: label, head: headSha(pr) } : null;
}

function headSha(pr) {
    return (pr.head && pr.head.sha) || null;
}

var MARKER_RE = /<!-- dmtools:naked-pr-rearm (\{[^\n]*?\}) -->/;

// Shared marker-payload reader (gh-1387: one body for both marker families —
// the duplication gate flags look-alike parse blocks). Returns the JSON
// payload of the first <re> marker in the body, or null (absent/malformed).
function markerPayload(comment, re) {
    var m = re.exec(String((comment && comment.body) || ''));
    if (!m) return null;
    try { return JSON.parse(m[1]) || null; } catch (e) { return null; }
}

// Head sha recorded in one comment's re-arm marker, or null.
function markerHead(comment) {
    var p = markerPayload(comment, MARKER_RE);
    return p ? (p.head || null) : null;
}

// Head sha recorded in one consume-audit marker (gh-840), or null.
// gh-1392 review: unlike reworkConsumption.parseConsumeMarkers, this reader
// deliberately has NO machineAuthor allowlist — the only thing it gates is
// the re-arm comment's VISIBLE tail (cosmetic), and the marker payload is
// byte-identical in both variants. A hand-written marker can reword the
// human-facing audit line at worst; nothing machine-readable consults this
// decision (the label still lands, the dedup anchor is the marker payload,
// and the durable gh-840 sweep re-parses consume markers behind its own
// allowlist).
function consumeMarkerHead(comment) {
    var p = markerPayload(comment, CONSUME_MARKER_RE);
    return p ? (p.head || null) : null;
}

// True when a marker of the given family on the PR records THIS head.
function anyMarkerHeadEquals(comments, head, headOf) {
    if (!head) return false;
    return (comments || []).some(function (c) { return headOf(c) === head; });
}

function alreadyRearmed(comments, head) {
    return anyMarkerHeadEquals(comments, head, markerHead);
}

// True when a gh-840 consumption audit marker for THIS head is on the PR —
// the nakedness has a same-head consumption story already on the page.
// Deliberately cosmetic + author-agnostic: see consumeMarkerHead above.
function isConsumeExplained(comments, head) {
    return anyMarkerHeadEquals(comments, head, consumeMarkerHead);
}

function notYetRearmed(plan, deps) {
    // gh-1392 review thread 4: ONE prComments fetch per plan — the same-head
    // dedup read, applyPlan's consume-explained read and the gh-1585
    // lap-record read share this list.
    plan.comments = typeof deps.prComments === 'function' ? deps.prComments(plan.pr) : [];
    if (!alreadyRearmed(plan.comments, plan.head)) return true;
    deps.log('  🩹 naked-PR sweep: pr#' + plan.pr + ' already re-armed on head ' + plan.head + ' — skip');
    return false;
}

// ── gh-1585: rework-arm evidence gate ─────────────────────────────────────
// The issue-side lifecycle label is coarse BY DESIGN (it flips only on
// review verdicts / merge), so there is always a window where the issue is
// In Rework while the PR has nothing left to rework — arming there
// dispatches a no-op rework leg (~140k tokens), the consume clears the PR
// label, and the naked PR loops (live incident: four rearms on heads with
// 0 open threads and green gates). The gate reads PR-side work signals and
// applies to the rework arm path ONLY (label === 'agent:rework'); the
// review arm path stays untouched — for review, a stale issue label
// usually produces the correct action (re-review the fresh head).
//
//   arm   ⇔  unresolvedThreads > 0  OR  headHasRedGates
//   skip  ⇔  threads == 0 AND gates green / pending / absent
//
// Evidence arrives as injected deps (sweep(prs, deps) style):
//   openThreads(prNumber) → number   (count, or -1/null when unknown)
//   headChecks(headSha)   → [{conclusion, status}] or null when absent
// A missing dep degrades that signal; with BOTH missing the gate cannot
// contradict the legacy arm (backward compat for direct applyPlan callers).

// True when at least one check run on the head concluded FAILURE or
// TIMED_OUT (noopGuardHeadIsRed parity). Empty/absent rollup is NEUTRAL —
// deliberately not headHasRealFailure's fail-open-to-red: an unprobed head
// must not arm on its own (threads-only decides).
function hasRedGates(checks) {
    if (!checks || !checks.length) return false;
    return checks.some(function (c) {
        var cl = c && c.conclusion !== undefined && c.conclusion !== null
            ? String(c.conclusion).toUpperCase() : null;
        return cl === 'FAILURE' || cl === 'TIMED_OUT';
    });
}

// Ops-log word for the gate signal when skipping: absent (no check data),
// pending (conclusions not in yet), green (at least one concluded SUCCESS),
// not red (concluded but nothing succeeded — e.g. a canceled-only rollup;
// gh-1585 review NIT: calling that "green" lies in the ops log).
// CRAP ratchet: the word is three tiny predicates (per-check normalizers +
// pending/success classifiers) instead of one 11-CC function — same doctrine
// as reworkArmSkipReason above (CRAP = CC when fully covered; gate fails > 8).
function checkStatusOf(c) {
    return c && c.status !== undefined && c.status !== null
        ? String(c.status).toUpperCase() : null;
}

function checkConclusionOf(c) {
    return c && c.conclusion !== undefined && c.conclusion !== null
        ? String(c.conclusion).toUpperCase() : null;
}

function isPendingCheck(c) {
    var st = checkStatusOf(c);
    return st === 'PENDING' || st === 'IN_PROGRESS' || st === 'QUEUED';
}

function isSuccessCheck(c) {
    return checkConclusionOf(c) === 'SUCCESS';
}

function gatesWord(checks) {
    if (!checks || !checks.length) return 'absent';
    if (checks.some(isPendingCheck)) return 'pending';
    return checks.some(isSuccessCheck) ? 'green' : 'not red';
}

// True when a dmtools:rework-lap marker with pushed:0 AND resolved:0 exists
// for THIS head among the PR comments already fetched by the sweep. Parsed
// through reworkLoopGuard.parseLapMarkers + isNoopLap — the marker grammar
// has exactly one owner; no literal copies live here.
// gh-1585 review: this read gates a MACHINE decision (the arm is withheld),
// so it parses behind the machine-login allowlist and suppression requires
// POSITIVE evidence: an empty or missing allowlist never suppresses — the
// sibling lap consumers bail the same way (handleRestoreNopGuard /
// handleArmReworkNopGuard). The author-agnostic reads in this file
// (alreadyRearmed / isConsumeExplained) are cosmetic dedup only and must
// not be cited as precedent for this one.
function isNopLapRecorded(comments, head, authorLogins) {
    if (!head || !authorLogins || !authorLogins.length) return false;
    var laps = reworkLoopGuard.parseLapMarkers(comments || [], { authorLogins: authorLogins });
    return laps.some(function (m) {
        return !!m && m.head === head && reworkLoopGuard.isNoopLap(m);
    });
}

// The gate decision for one plan: null (arm allowed) or a skip reason.
// Order matters: the lap record is belt-and-suspenders and outranks the
// census (a mocked/failed census must not override hard same-head
// evidence); then threads, then gates. Unknown census (-1 / missing dep)
// keeps the legacy arm — positive evidence is required to suppress
// (escalationIsFalsePositive doctrine), and the lap record still bounds
// any residual burn to one lap per head.
//
// CRAP ratchet: the decision reads as three small predicates (comment
// fetch, census half, gates half) instead of one 12-CC function — each
// stays under the per-function complexity budget even at 100% coverage
// (CRAP = CC when fully covered; the gate fails any function > 8).
function fetchedPlanComments(plan, deps) {
    if (plan.comments !== undefined || typeof deps.prComments !== 'function') {
        return plan.comments;
    }
    // Direct applyPlan caller (not driven through sweep) — fetch here
    // and share the list (gh-1392: ONE fetch per plan).
    var comments = deps.prComments(plan.pr);
    plan.comments = comments;
    return comments;
}

function zeroThreadsSkipReason(plan, deps) {
    var checks = typeof deps.headChecks === 'function' && plan.head
        ? deps.headChecks(plan.head) : null;
    if (hasRedGates(checks)) return null;
    return 'no rework work signals: unresolved threads 0, head gates ' + gatesWord(checks);
}

function censusSkipReason(plan, deps) {
    var threads = typeof deps.openThreads === 'function' ? deps.openThreads(plan.pr) : null;
    if (typeof threads === 'number' && threads > 0) return null;
    if (typeof threads === 'number' && threads === 0) return zeroThreadsSkipReason(plan, deps);
    return null;
}

function reworkArmSkipReason(plan, deps) {
    var comments = fetchedPlanComments(plan, deps);
    if (isNopLapRecorded(comments, plan.head, deps.lapAuthorLogins)) {
        return 'no-op lap record on head ' + String(plan.head).substring(0, 7) +
            ' (pushed 0, resolved 0) — same-head rework already audited as converged';
    }
    return censusSkipReason(plan, deps);
}

// True when a prior machine review verdict marker already exists on the PR:
// post-strip recovery (BEHIND / escalation reset) keeps working, while a
// brand-new unreviewed PR still awaiting its first validate-fresh CI run is
// NOT pre-armed into review-on-label before CI runs (live fa #2804 / gh-2803).
function hasPriorReviewVerdict(comments, authorLogins) {
    if (!authorLogins || !authorLogins.length) return true;
    return reviewVerdicts.parseVerdictRecords(comments || [], { authorLogins: authorLogins }).length > 0;
}

function reviewArmSkipReason(plan, deps) {
    var comments = fetchedPlanComments(plan, deps);
    if (hasPriorReviewVerdict(comments, deps.lapAuthorLogins)) return null;
    return 'fresh unreviewed PR has no prior review verdict — validate-fresh runs CI before review-after-dev';
}

function planSkipReason(plan, deps) {
    if (plan.label === 'agent:rework') return reworkArmSkipReason(plan, deps);
    if (plan.label === 'agent:review') return reviewArmSkipReason(plan, deps);
    return null;
}

function applyPlan(plan, deps) {
    // gh-1585 + CI-first review gate: evidence gates run AFTER planFor and
    // BEFORE any label/comment write.
    var skipReason = planSkipReason(plan, deps);
    if (skipReason) {
        deps.log('  🩹 naked-PR sweep: pr#' + plan.pr + ' ' + plan.label + ' arm skipped — ' + skipReason);
        return false;
    }
    deps.log('  🩹 naked-PR sweep: pr#' + plan.pr + ' (issue #' + plan.issue + ') → ' + plan.label +
        (deps.dry ? ' [DRY]' : ''));
    if (deps.dry) return true;
    deps.addLabel(plan.pr, plan.label);
    var comments = plan.comments;
    if (comments === undefined && typeof deps.prComments === 'function') {
        // Direct applyPlan caller (not driven through sweep) — fetch here.
        comments = deps.prComments(plan.pr);
    }
    var explained = isConsumeExplained(comments, plan.head);
    deps.comment(plan.pr, buildAuditComment(plan.pr, plan.issue, plan.label, plan.head, explained));
    return true;
}

// deps: { bodyLinker, prComments(n), issueLabels(n), isMachine(pr), addLabel(n,l),
//         comment(n,body), log, dry, openThreads(n)?, headChecks(sha)? }.
// Returns the applied plans; skipped rework arms are logged, not returned.
function sweep(prs, deps) {
    var plans = (prs || []).map(function (pr) { return planFor(pr, deps); })
        .filter(function (p) { return p && notYetRearmed(p, deps); });
    var applied = [];
    var skipped = 0;
    plans.forEach(function (p) {
        if (applyPlan(p, deps)) applied.push(p);
        else skipped++;
    });
    if (skipped) {
        deps.log('  🩹 naked-PR sweep: ' + skipped + ' naked PR(s) skipped — arm withheld by evidence/CI-first gate');
    }
    return applied;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        LIFECYCLE_LABELS: LIFECYCLE_LABELS, isNakedPr: isNakedPr, excluded: excluded,
        rearmLabelFor: rearmLabelFor, buildAuditComment: buildAuditComment,
        linkedIssueOf: linkedIssueOf, markerHead: markerHead, alreadyRearmed: alreadyRearmed,
        consumeMarkerHead: consumeMarkerHead, isConsumeExplained: isConsumeExplained,
        hasRedGates: hasRedGates, isNopLapRecorded: isNopLapRecorded,
        reworkArmSkipReason: reworkArmSkipReason, reviewArmSkipReason: reviewArmSkipReason,
        planFor: planFor, applyPlan: applyPlan, sweep: sweep
    };
}
