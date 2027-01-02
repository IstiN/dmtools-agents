/**
 * Merge Train — js/sm/mergeTrain.js (gh-1632).
 *
 * Multiple conflict-free `pr_approved` PRs combine OLDEST → NEWEST onto a
 * dedicated train PR (`ai/train-<firstPr>-<shortSha>`); every member is
 * frozen behind `in_merge_train` while keeping `pr_approved` STICKY, the
 * train PR carries `pr_approved` + `ai_pr_reviewed` + `merge_train` and is
 * driven through the existing validate/merge lanes. A red combined CI is a
 * cross-PR interaction: the train PR itself enters `pr_rework` (PR-anchored —
 * redVerdict/conflict-rework never resolve a linked issue from the train
 * body's `Closes #N` member lines). Only when the train is STUCK
 * (validation_failed + rework-loop-escalated) does `dissolve_stuck_train`
 * close it, unfreeze the members (keeping `pr_approved`), stamp a tuple
 * cooldown marker and fall back to solo FIFO.
 *
 * Transport: GitHub API only — the guest-transplant command builders
 * (git/refs cut, merges fold, pulls open). Member branches (`ai/gh-*`) are
 * NEVER mutated: all combination merges and integration fixes happen on
 * `ai/train-*`.
 *
 * Signed manifest: the train PR body ends with
 * `<!-- dmtools-merge-train: {"members":[{pr,issue,sha,branch},...]} -->` —
 * the ONE source of truth for settlement, reconciliation and the orphan
 * sweep (a closed/edited train PR can no longer be read from labels alone).
 *
 * Pure decision core + deps-injected IO (smAgent io-deps convention), so
 * every path unit-tests without the bridge globals. GraalJS: var only,
 * JSON-safe data, load-time requires (gh-823).
 */

'use strict';

// The pure naming/markup builders and the label vocabulary live in their own
// module (gh-1632 — the module-size function-count bar; owner review finding 6
// moved the IO/settlement block to js/sm/mergeTrainSetlement.js). mergeTrain
// re-exports everything unchanged — loaders and call sites keep their shape.
var naming = require('./mergeTrainNaming.js');
var settlement = require('./mergeTrainSetlement.js');

var MEMBER_LABEL = naming.MEMBER_LABEL;
var TRAIN_LABEL = naming.TRAIN_LABEL;
var TRAIN_BRANCH_PREFIX = naming.TRAIN_BRANCH_PREFIX;
var TRAIN_PR_LABELS = naming.TRAIN_PR_LABELS;

// Labels that make a PR ineligible for train assembly: frozen, mid-flight,
// parked, human-held, machine-skipped, escalated, or factory lockstep.
var INELIGIBLE_LABELS = [MEMBER_LABEL, TRAIN_LABEL, 'ai_validating', 'validation_failed',
    'rework-loop-escalated', 'chore:pin', 'blocked', 'agent:skip'];
var DEFAULT_PRIORITY_LABELS = { blocker: 'priority_blocker', medium: 'priority_medium', low: 'priority_low' };

// ── detection (pure) ─────────────────────────────────────────────────────



// ── signed manifest (pure) ───────────────────────────────────────────────

/**
 * The linked issue of a PR object: the first `Closes/Fixes/Resolves #N`
 * body line, else the `gh-<N>` branch suffix. null when neither resolves.
 * (The same linkage the SM rules read from the query items — expressed
 * here so the train actions resolve it from RAW PR payloads.)
 */
function linkedIssueOf(prObj) {
    return naming.issueFromBody(prObj) || naming.issueFromBranch(prObj);
}

// ── cooldown tuple markers (pure) ────────────────────────────────────────

/** One comment's cooldown marker, or null (wrong author / no parseable marker). */
function cooldownMarkerOf(comment, machineLogins) {
    var body = String((comment && comment.body) || '');
    var idx = body.indexOf(naming.COLDOWN_MARKER);
    if (idx === -1) return null;
    if (!naming.machineCommenterOf(comment, machineLogins)) return null;
    var m = /^(\S+) at (\S+)(?:\s|$)/.exec(body.substring(idx + naming.COLDOWN_MARKER.length).trim());
    return m ? { tuple: m[1], at: m[2] } : null;
}

function parseCooldownMarkers(comments, machineLogins) {
    var out = [];
    (comments || []).forEach(function (c) {
        var marker = cooldownMarkerOf(c, machineLogins);
        if (marker) out.push(marker);
    });
    return out;
}

function cooldownActive(markers, tuple, nowMs, cooldownMin) {
    var windowMs = (cooldownMin == null ? naming.DEFAULT_COOLDOWN_MIN : cooldownMin) * 60 * 1000;
    if (windowMs <= 0) return false;
    for (var i = 0; i < (markers || []).length; i++) {
        var mk = markers[i];
        if (mk.tuple !== tuple) continue;
        var at = Date.parse(mk.at);
        if (isNaN(at)) continue;
        if (nowMs - at < windowMs) return true;
    }
    return false;
}

// ── eligibility / ordering (pure) ────────────────────────────────────────

function eligibleMembers(prList) {
    return (prList || []).filter(function (p) {
        var labels = naming.labelNamesOf(p);
        if (labels.indexOf('pr_approved') === -1) return false;
        if (String(p.state || 'OPEN').toUpperCase() !== 'OPEN') return false;
        if (p.draft) return false;
        for (var i = 0; i < INELIGIBLE_LABELS.length; i++) {
            if (labels.indexOf(INELIGIBLE_LABELS[i]) !== -1) return false;
        }
        return true;
    });
}

function tierRankOf(prLike, priorityLabels) {
    var pl = priorityLabels || DEFAULT_PRIORITY_LABELS;
    var labels = naming.labelNamesOf(prLike);
    if (labels.indexOf(pl.blocker) !== -1) return 0;
    if (labels.indexOf(pl.low) !== -1) return 2;
    return 1; // medium or unlabeled
}

function orderFifo(prList, priorityLabels) {
    return (prList || []).slice().sort(function (a, b) {
        var ra = tierRankOf(a, priorityLabels), rb = tierRankOf(b, priorityLabels);
        if (ra !== rb) return ra - rb;
        return (a.number || 0) - (b.number || 0);
    });
}

// ── assembly plan (pure) ─────────────────────────────────────────────────

/** Candidate PRs → member records; headless candidates cannot be folded — dropped, fail-safe. */
function trainMembersOf(candidates) {
    return (candidates || []).map(function (prLike) {
        return {
            pr: prLike.number,
            issue: prLike.issueNumber != null ? prLike.issueNumber : null,
            sha: naming.headShaOf(prLike),
            branch: naming.branchOf(prLike)
        };
    }).filter(function (m) {
        // gh-1632 security: the manifest branch feeds shell commands —
        // only machine-owned train-family branch names are ever accepted.
        return m.pr && m.sha && naming.isSafeTrainBranch(m.branch);
    });
}

/** The skip decision for an assembly request, or null when the train may be cut. */
function assemblySkip(o, members, tuple, nowMs) {
    if (o.openTrainPr) {
        return { action: 'skip', reason: 'train-already-open', trainPr: o.openTrainPr.number || null };
    }
    if (members.length < 2) {
        return { action: 'skip', reason: 'fewer-than-two' };
    }
    if (cooldownActive(parseCooldownMarkers(o.cooldownBodies || [], o.cooldownLogins), tuple, nowMs, o.cooldownMin)) {
        return { action: 'skip', reason: 'cooldown', tuple: tuple };
    }
    return null;
}

function planAssembly(opts) {
    var o = opts || {};
    var members = trainMembersOf(o.candidates);
    var nowMs = o.now || Date.now();
    var tuple = naming.memberTuple(members);
    var skip = assemblySkip(o, members, tuple, nowMs);
    if (skip) return skip;
    var baseHeadSha = o.baseHeadSha || '';
    return {
        action: 'assemble',
        branch: naming.trainBranchName(members[0].pr, baseHeadSha),
        baseBranch: o.baseBranch || 'main',
        baseHeadSha: baseHeadSha,
        members: members,
        tuple: tuple,
        title: naming.trainPrTitle(members),
        body: settlement.buildTrainPrBody(members)
    };
}

// ── eviction / settlement / orphan decisions (pure) ──────────────────────

// ── train_members.md (pure) ──────────────────────────────────────────────

/** One member's diff block (empty when the probe carried no diff). */
function memberDiffLines(o, m) {
    var diff = o.diffByPr && o.diffByPr[m.pr];
    if (!diff) return [];
    return ['Member diff (truncated context):', '```diff']
        .concat(String(diff).split('\n').slice(0, 60).map(function (line) {
            return naming.fenceSafe(line);
        }))
        .concat(['```', '']);
}

/** One member's markdown section: header, branch/head/title, optional diff. */
function trainMemberSection(m, o) {
    return ['## Member PR #' + m.pr + (m.issue ? ' (issue #' + m.issue + ')' : ''),
        '- Branch: `' + (m.branch || '?') + '`',
        '- Head: `' + (m.sha || '?') + '`']
        .concat(o.titleByPr && o.titleByPr[m.pr] ? ['- Title: ' + naming.fenceSafe(o.titleByPr[m.pr], 120)] : [])
        .concat([''])
        .concat(memberDiffLines(o, m));
}

function trainMembersMarkdown(members, ctx) {
    var o = ctx || {};
    var lines = ['# Merge Train Members — combined rework context'];
    lines.push('');
    lines.push('This rework runs on the TRAIN PR #' + (o.trainPr || '?') +
        ' (`ai/train-*`). Every member PR below is individually reviewed (`pr_approved` — sticky),' +
        ' frozen behind `in_merge_train`, and healthy ON ITS OWN. A red train CI is a CROSS-PR');
    lines.push('interaction none of the members can see: fix the seam ON THIS BRANCH. Do NOT push');
    lines.push('to member branches — they must never be mutated while frozen.');
    lines.push('');
    lines.push('**Members:** ' + (members || []).map(function (m) { return '#' + m.pr; }).join(', '));
    lines.push('');
    lines.push('Context file: `input/train_members.md` (this document).');
    (members || []).forEach(function (m) {
        lines = lines.concat(trainMemberSection(m, o));
    });
    if (o.failingJobs && o.failingJobs.length) {
        lines.push('**Failing jobs on the train CI:** ' + o.failingJobs.join(', '));
        lines.push('');
    }
    lines.push('Labels to keep in mind: members carry `in_merge_train` + `pr_approved`; this train PR');
    lines.push('carries `merge_train` + `pr_approved`. Settlement closes members and their linked');
    lines.push('issues automatically once the train merges.');
    return lines.join('\n');
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        MEMBER_LABEL: MEMBER_LABEL,
        TRAIN_LABEL: TRAIN_LABEL,
        TRAIN_BRANCH_PREFIX: TRAIN_BRANCH_PREFIX,
        TRAIN_PR_LABELS: TRAIN_PR_LABELS,
        COLDOWN_MARKER: naming.COLDOWN_MARKER,
        DEFAULT_COOLDOWN_MIN: naming.DEFAULT_COOLDOWN_MIN,
        shortSha: naming.shortSha,
        trainBranchName: naming.trainBranchName,
        isTrainBranch: naming.isTrainBranch,
        isTrainPr: naming.isTrainPr,
        isStuckTrainPr: naming.isStuckTrainPr,
        labelNamesOf: naming.labelNamesOf,
        branchOf: naming.branchOf,
        headShaOf: naming.headShaOf,
        linkedIssueOf: linkedIssueOf,
        isSafeTrainBranch: naming.isSafeTrainBranch,
        manifestMarker: naming.manifestMarker,
        parseManifestFromBody: naming.parseManifestFromBody,
        trainPrTitle: naming.trainPrTitle,
        buildTrainPrBody: settlement.buildTrainPrBody,
        memberTuple: naming.memberTuple,
        cooldownMarkerLine: naming.cooldownMarkerLine,
        parseCooldownMarkers: parseCooldownMarkers,
        cooldownActive: cooldownActive,
        eligibleMembers: eligibleMembers,
        orderFifo: orderFifo,
        planAssembly: planAssembly,
        memberEvictions: settlement.memberEvictions,
        orphanMembers: settlement.orphanMembers,
        settlementPlan: settlement.settlementPlan,
        memberFrozenState: settlement.memberFrozenState,
        memberEvictionReason: settlement.memberEvictionReason,
        trainMembersMarkdown: trainMembersMarkdown,
        buildCreateTrainPrCommand: settlement.buildCreateTrainPrCommand,
        assemble: settlement.assemble,
        settle: settlement.settle,
        dissolve: settlement.dissolve,
        reconcile: settlement.reconcile,
        sweepOrphans: settlement.sweepOrphans
    };
}
