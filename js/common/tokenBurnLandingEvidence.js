/**
 * tokenBurnLandingEvidence — the evidence-probe reads + the per-leg landing
 * evaluators for the token-burn defender (extracted from
 * tokenBurnPredicates.js: the module-size ratchet owns one probes module;
 * the predicates file aliases these in, call sites and exports unchanged).
 *
 * Everything here is a PURE read of the evidence map that tokenBurnIo
 * gathered (prs/labels/reviews/comments/commits) — no dmtools globals, no
 * strike assembly (that stays in the predicates/strike-build modules).
 *
 * GraalJS-compatible: var/plain functions, JSON-safe structures, no globals.
 */

'use strict';

var evalFrame = require('./tokenBurnEval.js');

// ── gh-1583: the verdict-comment marker lists, single-sourced here ───────────
// The review list is the factory's machine review-verdict comments (verified
// live). The rework extras are the rework leg's OWN cycle-closing records:
// the visible completion heading (js/pushReworkChanges.js postPRComment) and
// the machine lap record (js/common/reworkLoopGuard.js LAP_MARKER_PREFIX).
// js/tokenBurnDefender.js DEFAULT_CONFIG re-uses DEFAULT_VERDICT_COMMENT_MARKERS
// so the duplicated defaults cannot drift (pinned by unit tests).
var DEFAULT_VERDICT_COMMENT_MARKERS = ['Automated PR Review Completed', 'Automated Code Review'];
var REWORK_COMPLETE_MARKER = 'Rework Complete';
var REWORK_LAP_MARKER = 'dmtools:rework-lap';
var REWORK_ONLY_MARKERS = [REWORK_COMPLETE_MARKER, REWORK_LAP_MARKER];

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

/** The comment body ('' when absent) — body/text dual spelling. */
function commentBodyOf(comment) {
    var c = comment || {};
    return String(c.body || c.text || '');
}

/** The comment's epoch stamp (null when unparsable). */
function commentCreatedAt(comment) {
    var c = comment || {};
    return evalFrame.parseMs(c.createdAt || c.created_at);
}

/** True unless the comment predates the window start (absent window keeps
 *  every comment). */
function commentInWindow(sinceMs, createdAt) {
    return !(sinceMs !== null && createdAt !== null && createdAt < sinceMs);
}

/** Any comment whose body contains one of the verdict markers, posted at/after
 * `sinceMs`. The per-run success comment never matches a marker, so a green
 * run's own chatter cannot fake a landing. */
function hasMarkerCommentSince(evidence, ticketNumber, markers, sinceMs) {
    var comments = evidenceList(evidence, 'comments', ticketNumber);
    for (var i = 0; i < comments.length; i++) {
        var body = commentBodyOf(comments[i]);
        if (!body) continue;
        if (!commentInWindow(sinceMs, commentCreatedAt(comments[i]))) continue;
        for (var m = 0; m < markers.length; m++) {
            if (body.indexOf(String(markers[m])) !== -1) return true;
        }
    }
    return false;
}

/** One commit's epoch date (null when unparsable). */
function commitMsOf(commit) {
    return evalFrame.parseMs(commit && commit.date);
}

/** The landing-lag window end: endedMs + grace (null end keeps the window
 *  open — the grace extension absorbs post-step pushes). */
function landingWindowEnd(endedMs, cfg) {
    var grace = ((cfg && cfg.graceMinutes) || 15) * 60000;
    return endedMs === null ? null : endedMs + grace;
}

/** The commit date inside [startedMs, windowEnd] (null dates never match). */
function commitInWindow(date, startedMs, windowEnd) {
    if (date === null) return false;
    if (startedMs !== null && date < startedMs) return false;
    if (windowEnd !== null && date > windowEnd) return false;
    return true;
}

/** ≥1 branch commit inside [startedMs, endedMs + grace] (the landing-lag
 * extension absorbs post-step pushes; token rows keep their own window). */
function hasCommitInWindow(evidence, branch, startedMs, endedMs, cfg) {
    if (!branch) return false;
    var commits = evidenceList(evidence, 'commits', branch);
    var windowEnd = landingWindowEnd(endedMs, cfg);
    for (var i = 0; i < commits.length; i++) {
        if (commitInWindow(commitMsOf(commits[i]), startedMs, windowEnd)) return true;
    }
    return false;
}

// ── per-leg landing evidence (P1/P2/P3 postconditions) ───────────────────────

/** The family dev branch for an ISSUE-keyed frame (r2 FINDING 1): the ONE
 *  prefix knob (cfg.devBranchPrefix) drives the join AND every probe. */
function familyBranch(keyFrame, cfg) {
    return String((cfg && cfg.devBranchPrefix) || 'ai/gh-') + keyFrame.number;
}

function reviewTargets(keyFrame, evidence, cfg) {
    // pr-N keys review PR N directly; gh-N keys review the dev PR when the
    // factory opened one (head devBranchPrefix + N) — the verdict comment
    // may land on the issue or the member PR thread (see markerTicketNumbers).
    if (keyFrame.kind === 'pr') return [keyFrame.number];
    var prs = prsByHead(evidence, familyBranch(keyFrame, cfg));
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
    return familyBranch(keyFrame, cfg);
}

/** The key's PR objects (pr-N: its own PR; gh-N: the linked dev PR(s) on
 * head devBranchPrefix + N) — the landing-history anchor reads merged state
 * from these. */
function keyPrs(keyFrame, evidence, cfg) {
    if (keyFrame.kind === 'pr') {
        var own = prByNumber(evidence, keyFrame.number);
        return own ? [own] : [];
    }
    return prsByHead(evidence, familyBranch(keyFrame, cfg));
}

/** Landing-history anchor: is any of the key's PRs MERGED? Any-time merged
 * state counts — a run started after the merge (gate-skipped no-op legs)
 * is as terminal as one that predates it, so post-merge keys never
 * re-flag. */
function keyPrMerged(keyFrame, evidence, cfg) {
    var prs = keyPrs(keyFrame, evidence, cfg);
    for (var i = 0; i < prs.length; i++) {
        if (prIsMerged(prs[i])) return true;
    }
    return false;
}

function issueNumberFor(keyFrame) {
    return keyFrame.number; // gh-N IS the issue; pr-N's ticket number is the PR
}

/** The ticket numbers whose comment threads may carry the factory's verdict
 *  marker for this entity (r2 FINDING 2): the ANCHOR always, plus every
 *  MEMBER PR conversation resolvable from the family's source keys.
 *
 *  CONTRACT-AMBIGUITY NOTE: the old pr-N contract posts PR-titled runs'
 *  verdict comments on the PR conversation, while joined runs are evaluated
 *  against the family frame (anchor N). The factory's actual posting target
 *  for PR-titled runs is contract-ambiguous, so BOTH surfaces are probed
 *  with union semantics — found anywhere = landed; a posting-target drift
 *  can never fabricate a P2/P3 violation. */
function markerTicketNumbers(keyFrame) {
    var numbers = [keyFrame.number];
    var keys = keyFrame.sourceKeys || [];
    for (var i = 0; i < keys.length; i++) {
        var m = /^pr-(\d+)$/.exec(String(keys[i]));
        if (m && parseInt(m[1], 10) !== keyFrame.number) numbers.push(parseInt(m[1], 10));
    }
    return numbers;
}

/** The marker-comment landing probe over every candidate thread (union):
 *  the anchor issue OR any member PR conversation counts as landed. */
function landedViaMarkerComment(keyFrame, evidence, ctx) {
    var tickets = markerTicketNumbers(keyFrame);
    for (var t = 0; t < tickets.length; t++) {
        if (hasMarkerCommentSince(evidence, tickets[t], ctx.markers, ctx.startedMs)) return true;
    }
    return false;
}

/** The P4 grace window in ms (cfg.graceMinutes, 15 min default). */
function graceMsOf(cfg) {
    return ((cfg && cfg.graceMinutes) || 15) * 60000;
}

/** The machine review verdict markers (cfg override, the verified defaults). */
function markersOf(cfg) {
    return (cfg && cfg.verdictCommentMarkers) || DEFAULT_VERDICT_COMMENT_MARKERS;
}

/** Union of marker lists, first occurrence order kept, duplicates dropped. */
function unionMarkers(a, b) {
    var out = [];
    for (var i = 0; i < a.length; i++) {
        if (out.indexOf(a[i]) === -1) out.push(a[i]);
    }
    for (var j = 0; j < b.length; j++) {
        if (out.indexOf(b[j]) === -1) out.push(b[j]);
    }
    return out;
}

/** The cycle-closing markers a REWORK leg counts (gh-1583): the review
 *  markers ∪ the rework leg's own closing records — the visible completion
 *  heading and the machine lap record (a no-op lap must count as landed).
 *  cfg.reworkVerdictCommentMarkers replaces the whole set when set. */
function reworkMarkersOf(cfg) {
    if (cfg && cfg.reworkVerdictCommentMarkers) return cfg.reworkVerdictCommentMarkers;
    return unionMarkers(markersOf(cfg), REWORK_ONLY_MARKERS);
}

/** The landing-evidence context: run window (+grace), markers, no landing yet. */
function landingContext(obs, cfg) {
    return {
        startedMs: obs.startedMs,
        markers: markersOf(cfg),
        landedWindowEnd: obs.endedMs === null ? null : obs.endedMs + graceMsOf(cfg),
        landed: false,
        missing: []
    };
}

/**
 * Landing evidence for one leg observation.
 * Returns { landed: bool, missing: [strings] } — missing lists EVERY absent
 * postcondition (the issue body carries the list verbatim).
 */
function landingEvidence(legType, keyFrame, obs, evidence, cfg) {
    var ctx = landingContext(obs, cfg);
    if (legType === 'rework') ctx.markers = reworkMarkersOf(cfg);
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
/** The dev PRs for one key: issue keys probe by head branch, pr keys by
 *  their own number (junk records filtered). */
function devPrsFor(keyFrame, evidence, branch) {
    return keyFrame.kind === 'issue'
        ? prsByHead(evidence, branch)
        : [prByNumber(evidence, keyFrame.number)].filter(function (p) { return !!p; });
}

/** Landed when present; otherwise the absence reason lands in ctx.missing
 *  (missing lists EVERY absent postcondition, not just the first). */
function markLanded(ctx, present, missingReason) {
    if (present) {
        ctx.landed = true;
        return;
    }
    ctx.missing.push(missingReason);
}

/** Dev postconditions (predicates.md §1 P1): PR with the key's head branch,
 * ≥1 commit in the run window (+grace), the dev-landed label. */
function devLanding(ctx, keyFrame, evidence, cfg) {
    var branch = headBranchFor(keyFrame, evidence, cfg);
    var branchName = branch || '<unknown branch>';
    var devPrs = devPrsFor(keyFrame, evidence, branch);
    markLanded(ctx, devPrs.length > 0, 'no PR with head ' + branchName);
    markLanded(ctx, hasCommitInWindow(evidence, branch, ctx.startedMs, ctx.landedWindowEnd, cfg),
        'no commits on ' + branchName + ' in run window');
    markLanded(ctx, hasLabel(evidence, issueNumberFor(keyFrame), cfg && cfg.devLandedLabel),
        'no ' + (cfg && cfg.devLandedLabel ? cfg.devLandedLabel : 'dev-landed') + ' label');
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
    var targets = reviewTargets(keyFrame, evidence, cfg);
    for (var r = 0; r < targets.length; r++) {
        if (hasReviewSince(evidence, targets[r], ctx.startedMs)) ctx.landed = true;
    }
    if (!ctx.landed) {
        ctx.missing.push('no review object posted since run start');
    }
    if (landedViaMarkerComment(keyFrame, evidence, ctx)) {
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
    if (landedViaMarkerComment(keyFrame, evidence, ctx)) {
        ctx.landed = true;
    } else {
        ctx.missing.push('no cycle-closing verdict comment (' + ctx.markers.join(' / ') + ') since run start');
    }
    return { landed: ctx.landed, missing: ctx.missing };
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        landingEvidence: landingEvidence,
        hasMarkerCommentSince: hasMarkerCommentSince,
        hasReviewSince: hasReviewSince,
        hasCommitInWindow: hasCommitInWindow,
        keyPrMerged: keyPrMerged,
        headBranchFor: headBranchFor,
        markersOf: markersOf,
        reworkMarkersOf: reworkMarkersOf,
        labelNames: labelNames,
        DEFAULT_VERDICT_COMMENT_MARKERS: DEFAULT_VERDICT_COMMENT_MARKERS,
        REWORK_COMPLETE_MARKER: REWORK_COMPLETE_MARKER,
        REWORK_LAP_MARKER: REWORK_LAP_MARKER
    };
}
