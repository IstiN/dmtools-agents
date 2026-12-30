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

var guestTransplant = require('../common/guestTransplant.js');
var checkRunStampModule = require('../common/checkRunStamp.js');
// The pure naming/markup builders live in their own module (gh-1632 — the
// module-size function-count bar); mergeTrain re-exports them unchanged.
var naming = require('./mergeTrainNaming.js');

var MEMBER_LABEL = 'in_merge_train';
var TRAIN_LABEL = 'merge_train';
var TRAIN_BRANCH_PREFIX = 'ai/train-';
var TRAIN_PR_LABELS = ['pr_approved', 'ai_pr_reviewed', TRAIN_LABEL];

// Labels that make a PR ineligible for train assembly: frozen, mid-flight,
// parked, human-held, machine-skipped, escalated, or factory lockstep.
var INELIGIBLE_LABELS = [MEMBER_LABEL, TRAIN_LABEL, 'ai_validating', 'validation_failed',
    'rework-loop-escalated', 'chore:pin', 'blocked', 'agent:skip'];
var DEFAULT_PRIORITY_LABELS = { blocker: 'priority_blocker', medium: 'priority_medium', low: 'priority_low' };

// ── detection (pure) ─────────────────────────────────────────────────────

function isTrainBranch(branch) {
    return String(branch || '').indexOf(TRAIN_BRANCH_PREFIX) === 0;
}

function labelNamesOf(prLike) {
    return ((prLike && prLike.labels) || []).map(function (l) {
        return (l && l.name) || l;
    });
}

function branchOf(prLike) {
    return (prLike && prLike.branch) || (prLike && prLike.head && prLike.head.ref) || '';
}

function headShaOf(prLike) {
    return (prLike && prLike.headSha) || (prLike && prLike.head && prLike.head.sha) || null;
}

function isTrainPr(prLike) {
    if (!prLike) return false;
    return labelNamesOf(prLike).indexOf(TRAIN_LABEL) !== -1 || isTrainBranch(branchOf(prLike));
}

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

function buildTrainPrBody(members) {
    var lines = ['Merge train assembled by the SM (gh-1632): the member PRs below are'];
    lines.push('individually reviewed (`pr_approved` — sticky); this PR validates the CROSS-PR');
    lines.push('combination. Members are frozen behind `in_merge_train` until this PR lands.');
    lines.push('');
    (members || []).forEach(function (m) {
        if (m.issue) lines.push('Closes #' + m.issue);
    });
    lines.push('');
    lines.push(naming.manifestMarker(members));
    return lines.join('\n');
}

// ── cooldown tuple markers (pure) ────────────────────────────────────────

/** One comment's cooldown marker, or null (wrong author / no parseable marker). */
function cooldownMarkerOf(comment, machineLogins) {
    var body = String((comment && comment.body) || '');
    var idx = body.indexOf(naming.COLDOWN_MARKER);
    if (idx === -1) return null;
    if (!naming.machineCommenterOf(comment, machineLogins)) return null;
    var m = /^(\S+) at (\S+)$/.exec(body.substring(idx + naming.COLDOWN_MARKER.length).trim());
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
        var labels = labelNamesOf(p);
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
    var labels = labelNamesOf(prLike);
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
            sha: headShaOf(prLike),
            branch: branchOf(prLike)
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
        body: buildTrainPrBody(members)
    };
}

// ── eviction / settlement / orphan decisions (pure) ──────────────────────

/** A member's live freeze state against its signed manifest sha. */
function memberFrozenState(live, m) {
    var labels = labelNamesOf(live);
    var liveSha = headShaOf(live);
    return {
        blocked: labels.indexOf('blocked') !== -1 || labels.indexOf('agent:skip') !== -1,
        approved: labels.indexOf('pr_approved') !== -1,
        frozen: labels.indexOf(MEMBER_LABEL) !== -1,
        open: String(live.state || 'OPEN').toUpperCase() === 'OPEN',
        headMoved: !!(liveSha && m.sha && liveSha !== m.sha)
    };
}

/** Why a member must be evicted from its train (null = healthy, stays frozen). */
function memberEvictionReason(m, live) {
    if (!live) return null; // probe failed — fail-open to keeping the freeze
    if (String(live.state || 'OPEN').toUpperCase() !== 'OPEN') return 'closed';
    var f = memberFrozenState(live, m);
    if (f.blocked) return 'blocked';
    if (!f.approved) return 'pr-approved-removed';
    return f.headMoved ? 'head-moved' : null;
}

function memberEvictions(members, liveByPr) {
    var out = [];
    (members || []).forEach(function (m) {
        var reason = memberEvictionReason(m, liveByPr ? liveByPr[m.pr] : null);
        if (reason) out.push({ pr: m.pr, reason: reason });
    });
    return out;
}

function orphanMembers(frozenPrList, openTrainMembers) {
    var listed = {};
    (openTrainMembers || []).forEach(function (m) {
        listed[m.pr] = true;
    });
    return (frozenPrList || []).filter(function (p) {
        return !listed[p.number];
    });
}

function settlementPlan(members, trainPr, mergeCommitSha) {
    return (members || []).map(function (m) {
        return {
            pr: m.pr,
            issue: m.issue || null,
            branch: m.branch || null,
            closeComment: 'Merged via train PR #' + trainPr + ' (' + String(mergeCommitSha || '') + ')' +
                ' — the member PR was frozen behind `in_merge_train` (gh-1632); its own' +
                ' `pr_approved` verdict shipped with the train.'
        };
    });
}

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

// ── transport commands (gh api; reuse guest-transplant builders) ─────────

function buildCreateTrainPrCommand(owner, repo, title, head, base, body) {
    var q = checkRunStampModule.shellQuote;
    return 'gh api repos/' + owner + '/' + repo + '/pulls -X POST' +
        ' -f title=' + q(title) +
        ' -f head=' + q(head) +
        ' -f base=' + q(base) +
        ' -f body=' + q(body);
}

// ── IO (deps-injected) ───────────────────────────────────────────────────

/** One guarded merge-train IO step: warn (never throw) on failure. */
function safeIo(deps, warnText, op) {
    try {
        op();
        return true;
    } catch (e) {
        deps.warn('  ⚠️  ' + warnText + ' failed: ' + (e.message || e));
        return false;
    }
}

function safeDeleteBranch(deps, repoInfo, branch) {
    if (!branch) return false;
    // gh-1632 security (CWE-78): the branch reaches the shell — only the
    // machine-owned train family may ever be deleted.
    if (!naming.isSafeTrainBranch(branch)) {
        deps.warn('  ⚠️  branch delete refused (outside the train-branch allowlist): ' + branch);
        return false;
    }
    return safeIo(deps, 'branch delete ' + branch, function () {
        deps.exec({ command: guestTransplant.buildDeleteRefCommand(repoInfo.owner, repoInfo.repo, branch) });
    });
}

/** Fold every member into the freshly cut train branch; 409 conflict → skip (never auto-resolve). */
function foldMembers(deps, repoInfo, plan, members) {
    var assembled = [];
    var skipped = [];
    (members || []).forEach(function (m) {
        try {
            deps.exec({ command: guestTransplant.buildApiMergeCommand(repoInfo.owner, repoInfo.repo, plan.branch, m.sha) });
            assembled.push(m);
            safeIo(deps, 'merge-train label ' + MEMBER_LABEL + ' on #' + m.pr, function () {
                deps.githubTracker(repoInfo).addLabel(m.pr, MEMBER_LABEL);
            });
        } catch (eFold) {
            // 409 textual conflict → SKIP the member: never auto-resolve,
            // never strip pr_approved (it stays in the approved queue).
            skipped.push({ pr: m.pr, issue: m.issue, sha: m.sha, branch: m.branch, error: String(eFold.message || eFold) });
        }
    });
    return { assembled: assembled, skipped: skipped };
}

/** Open the machine-authored train PR; a failure unwinds every freeze label + the branch. */
function openTrainPullRequest(deps, repoInfo, plan, folded) {
    var trainPr = null;
    try {
        var out = deps.parseJson(deps.exec({ command: buildCreateTrainPrCommand(repoInfo.owner, repoInfo.repo,
            naming.trainPrTitle(folded.assembled), plan.branch, plan.baseBranch, buildTrainPrBody(folded.assembled)) })) || {};
        trainPr = typeof out.number === 'number' ? out.number : null;
    } catch (ePr) {
        deps.warn('  ⚠️  train PR open failed: ' + (ePr.message || ePr) + ' — unwinding the assembly');
        folded.assembled.forEach(function (m) {
            safeIo(deps, 'merge-train unlabel ' + MEMBER_LABEL + ' on #' + m.pr, function () {
                deps.githubTracker(repoInfo).removeLabel(m.pr, MEMBER_LABEL);
            });
        });
        safeDeleteBranch(deps, repoInfo, plan.branch);
        return { assembled: [], skipped: folded.skipped, trainPr: null, branch: plan.branch, aborted: 'pr-open' };
    }
    TRAIN_PR_LABELS.forEach(function (l) {
        if (trainPr != null) {
            safeIo(deps, 'merge-train label ' + l + ' on #' + trainPr, function () {
                deps.githubTracker(repoInfo).addLabel(trainPr, l);
            });
        }
    });
    deps.log('  🚂 train assembled: ' + plan.branch + ' → PR #' + trainPr +
        ' members ' + naming.memberTuple(folded.assembled) +
        (folded.skipped.length ? ' (conflict-skipped: ' + naming.memberTuple(folded.skipped) + ')' : ''));
    return { assembled: folded.assembled, skipped: folded.skipped, trainPr: trainPr, branch: plan.branch };
}

/**
 * Execute an assembly plan. Returns
 * { assembled: [member], skipped: [member+error], trainPr: number|null, branch, aborted? }.
 * A failed branch cut or a failed PR open aborts the whole assembly and
 * unwinds every freeze label (the train never half-exists).
 */
function assemble(deps, repoInfo, plan) {
    var members = plan.members || [];
    if (deps.dry) {
        deps.log('  🧪 [dry] would cut ' + plan.branch + ' from ' + plan.baseBranch +
            ' at ' + naming.shortSha(plan.baseHeadSha) + ' and fold ' + naming.memberTuple(members));
        return { assembled: members.slice(), skipped: [], trainPr: null, branch: plan.branch, dry: true };
    }
    try {
        deps.exec({ command: guestTransplant.buildCreateRefCommand(repoInfo.owner, repoInfo.repo, plan.branch, plan.baseHeadSha) });
    } catch (eCut) {
        deps.warn('  ⚠️  train branch cut failed (' + plan.branch + '): ' + (eCut.message || eCut) + ' — no member frozen, retried next tick');
        return { assembled: [], skipped: [], trainPr: null, branch: plan.branch, aborted: 'branch-cut' };
    }
    var folded = foldMembers(deps, repoInfo, plan, members);
    if (!folded.assembled.length) {
        safeDeleteBranch(deps, repoInfo, plan.branch);
        deps.warn('  ⚠️  every train member conflicted — branch deleted, nothing assembled');
        return { assembled: [], skipped: folded.skipped, trainPr: null, branch: plan.branch, aborted: 'empty-train' };
    }
    return openTrainPullRequest(deps, repoInfo, plan, folded);
}

/** One member's settlement: delete branch, strip the freeze, comment, close PR + linked issue. */
function settleMember(deps, repoInfo, p) {
    if (p.branch) safeDeleteBranch(deps, repoInfo, p.branch);
    safeIo(deps, 'merge-train unlabel ' + MEMBER_LABEL + ' on #' + p.pr, function () {
        deps.githubTracker(repoInfo).removeLabel(p.pr, MEMBER_LABEL);
    });
    safeIo(deps, 'merge-train comment on #' + p.pr, function () {
        deps.githubTracker(repoInfo).postComment(p.pr, p.closeComment);
    });
    try {
        deps.closePr(repoInfo, p.pr, p.closeComment);
    } catch (eClose) {
        deps.warn('  ⚠️  member PR #' + p.pr + ' close failed: ' + (eClose.message || eClose));
    }
    if (p.issue) {
        try {
            deps.closeIssue(repoInfo, p.issue);
        } catch (eIssue) {
            deps.warn('  ⚠️  linked issue #' + p.issue + ' close failed: ' + (eIssue.message || eIssue));
        }
    }
}

/**
 * gh-1632 security: settlement acts ONLY on manifest members the live PR set
 * still confirms — open, frozen behind in_merge_train, pr_approved sticky and
 * on the signed sha. A member edited into the manifest by hand (or drifted
 * from it) is skipped untouched; the orphan sweep / reconcile own it.
 */
function verifiedMembersOf(deps, repoInfo, members) {
    return (members || []).filter(function (m) {
        var live = null;
        try {
            live = deps.fetchPr(repoInfo, m.pr);
        } catch (eProbe) {
            live = null;
        }
        if (!live) {
            deps.warn('  ⚠️  settlement skipped member #' + m.pr + ' — live probe failed (fail-closed)');
            return false;
        }
        var f = memberFrozenState(live, m);
        if (!f.open || !f.frozen || !f.approved || f.headMoved) {
            deps.warn('  ⚠️  settlement skipped member #' + m.pr +
                ' — live: open=' + f.open + ' frozen=' + f.frozen + ' approved=' + f.approved + ' headMoved=' + f.headMoved);
            return false;
        }
        return true;
    });
}

/** Post-merge settlement: close members, strip the freeze, close issues, delete branches. */
function settle(deps, repoInfo, trainPr, members, mergeCommitSha, trainBranch) {
    var verified = deps.dry ? (members || []) : verifiedMembersOf(deps, repoInfo, members);
    var plan = settlementPlan(verified, trainPr, mergeCommitSha);
    plan.forEach(function (p) {
        if (deps.dry) {
            deps.log('  🧪 [dry] would close member PR #' + p.pr + ' ("' + p.closeComment + '")' +
                (p.issue ? ' + issue #' + p.issue : '') + ' + delete ' + p.branch);
            return;
        }
        settleMember(deps, repoInfo, p);
    });
    if (trainBranch) safeDeleteBranch(deps, repoInfo, trainBranch);
    deps.log('  🚂 train settled: PR #' + trainPr + ' merged at ' + naming.shortSha(mergeCommitSha) +
        ' — members closed ' + naming.memberTuple(verified));
}

function unfreezeMembers(deps, repoInfo, members) {
    (members || []).forEach(function (m) {
        safeIo(deps, 'merge-train unlabel ' + MEMBER_LABEL + ' on #' + m.pr, function () {
            deps.githubTracker(repoInfo).removeLabel(m.pr, MEMBER_LABEL);
        });
    });
}

/**
 * Stuck-train escape hatch: close the train PR, unfreeze EVERY member
 * (keeping pr_approved — sticky), stamp the tuple cooldown marker on the
 * oldest member, delete the train branch. The solo FIFO queue resumes.
 * opts.stampCooldown === false (the human-eviction rebuild path) skips the
 * cooldown marker — a rebuild is not a stuck dissolution, and the remaining
 * member set re-trains freely (its tuple differs from the stamped one).
 */
function dissolve(deps, repoInfo, trainPr, members, reason, trainBranch, opts) {
    var tuple = naming.memberTuple(members);
    var stampCooldown = !(opts && opts.stampCooldown === false);
    if (deps.dry) {
        deps.log('  🧪 [dry] would dissolve train PR #' + trainPr + ' (' + reason + ') — unfreeze ' + tuple);
        return;
    }
    safeIo(deps, 'merge-train comment on #' + trainPr, function () {
        deps.githubTracker(repoInfo).postComment(trainPr, '🚂 Train dissolved — ' + reason +
            '. Every member PR is unfrozen (in_merge_train stripped, pr_approved KEPT — sticky) and' +
            ' returns to the solo FIFO queue. A cooldown marker prevents the identical member set' +
            ' from immediately re-training.');
    });
    try {
        deps.closePr(repoInfo, trainPr, null);
    } catch (eClose) {
        deps.warn('  ⚠️  train PR #' + trainPr + ' close failed: ' + (eClose.message || eClose));
    }
    unfreezeMembers(deps, repoInfo, members);
    if (members && members.length && stampCooldown) {
        // The tuple cooldown marker on the OLDEST member — this exact set re-trains only after the window.
        safeIo(deps, 'merge-train cooldown marker on #' + members[0].pr, function () {
            deps.githubTracker(repoInfo).postComment(members[0].pr, naming.cooldownMarkerLine(tuple, new Date().toISOString()) +
                ' — the merge train #' + trainPr + ' (' + reason + ') was dissolved; this exact member' +
                ' tuple will not re-train inside the cooldown window.');
        });
    }
    safeDeleteBranch(deps, repoInfo, trainBranch);
    deps.log('  🚂 train dissolved: PR #' + trainPr + ' (' + reason + ') — members released ' + tuple);
}

/** Human-escape reconciliation: evict members a human touched; any eviction dissolves the train for a rebuild. */
function reconcile(deps, repoInfo, trainPr, members) {
    var liveByPr = {};
    (members || []).forEach(function (m) {
        try {
            liveByPr[m.pr] = deps.fetchPr(repoInfo, m.pr);
        } catch (eProbe) {
            deps.warn('  ⚠️  train member probe #' + m.pr + ' failed (kept frozen): ' + (eProbe.message || eProbe));
        }
    });
    var evicted = memberEvictions(members, liveByPr);
    if (!evicted.length) {
        return { evicted: [], dissolved: false };
    }
    var why = evicted.map(function (e) { return '#' + e.pr + ' (' + e.reason + ')'; }).join(', ');
    dissolve(deps, repoInfo, trainPr.number, members, 'member evicted by human intervention: ' + why,
        branchOf(trainPr) || null, { stampCooldown: false });
    return { evicted: evicted, dissolved: true };
}

/** Orphan sweep: strip in_merge_train from frozen PRs no open train manifest lists. */
function sweepOrphans(deps, repoInfo, orphans) {
    (orphans || []).forEach(function (p) {
        if (deps.dry) {
            deps.log('  🧪 [dry] would strip ' + MEMBER_LABEL + ' from orphan PR #' + p.number);
            return;
        }
        safeIo(deps, 'merge-train unlabel ' + MEMBER_LABEL + ' on #' + p.number, function () {
            deps.githubTracker(repoInfo).removeLabel(p.number, MEMBER_LABEL);
        });
        safeIo(deps, 'merge-train comment on #' + p.number, function () {
            deps.githubTracker(repoInfo).postComment(p.number, '🚂 in_merge_train stripped — no open merge train' +
                ' lists this PR (orphan freeze sweep, gh-1632). The PR re-enters its normal lanes.');
        });
        deps.log('  🧹 pr-' + p.number + ' orphan in_merge_train stripped (no open train manifest lists it)');
    });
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
        isTrainBranch: isTrainBranch,
        isTrainPr: isTrainPr,
        labelNamesOf: labelNamesOf,
        branchOf: branchOf,
        headShaOf: headShaOf,
        linkedIssueOf: linkedIssueOf,
        isSafeTrainBranch: naming.isSafeTrainBranch,
        manifestMarker: naming.manifestMarker,
        parseManifestFromBody: naming.parseManifestFromBody,
        trainPrTitle: naming.trainPrTitle,
        buildTrainPrBody: buildTrainPrBody,
        memberTuple: naming.memberTuple,
        cooldownMarkerLine: naming.cooldownMarkerLine,
        parseCooldownMarkers: parseCooldownMarkers,
        cooldownActive: cooldownActive,
        eligibleMembers: eligibleMembers,
        orderFifo: orderFifo,
        planAssembly: planAssembly,
        memberEvictions: memberEvictions,
        orphanMembers: orphanMembers,
        settlementPlan: settlementPlan,
        trainMembersMarkdown: trainMembersMarkdown,
        buildCreateTrainPrCommand: buildCreateTrainPrCommand,
        assemble: assemble,
        settle: settle,
        dissolve: dissolve,
        reconcile: reconcile,
        sweepOrphans: sweepOrphans
    };
}
