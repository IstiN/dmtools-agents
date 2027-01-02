/**
 * Merge-train IO + settlement (gh-1632 owner review finding 6): the
 * deps-injected transport (branch cut/fold/train-PR open) and the
 * post-merge lifecycle (settle / dissolve / reconcile / orphan sweep),
 * split out of js/sm/mergeTrain.js so every merge-train module stays
 * ≤ 500 lines / ≤ 40 top-level functions. mergeTrain re-exports
 * every moved function unchanged — loaders and call sites keep their
 * shape. GralJS: var only (gh-823).
 */

'use strict';

var guestTransplant = require('../common/guestTransplant.js');
var checkRunStampModule = require('../common/checkRunStamp.js');
var mcpParse = require('../common/mcpParse.js').parseMcp;
var naming = require('./mergeTrainNaming.js');

var MEMBER_LABEL = naming.MEMBER_LABEL;
var TRAIN_LABEL = naming.TRAIN_LABEL;
var TRAIN_PR_LABELS = naming.TRAIN_PR_LABELS;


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
    if (folded.assembled.length < 2) {
        unfreezeMembers(deps, repoInfo, folded.assembled);
        safeDeleteBranch(deps, repoInfo, plan.branch);
        deps.warn('  ⚠️  fewer than 2 train members folded cleanly (' + folded.assembled.length + ') — unwound to solo path');
        return { assembled: [], skipped: folded.skipped, trainPr: null, branch: plan.branch, aborted: folded.assembled.length ? 'fewer-than-two-folded' : 'empty-train' };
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
        naming.branchOf(trainPr) || null, { stampCooldown: false });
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

/** A member's live freeze state against its signed manifest sha. */
function memberFrozenState(live, m) {
    var labels = naming.labelNamesOf(live);
    var liveSha = naming.headShaOf(live);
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

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        buildCreateTrainPrCommand: buildCreateTrainPrCommand,
        safeIo: safeIo,
        safeDeleteBranch: safeDeleteBranch,
        foldMembers: foldMembers,
        openTrainPullRequest: openTrainPullRequest,
        assemble: assemble,
        settleMember: settleMember,
        verifiedMembersOf: verifiedMembersOf,
        settle: settle,
        unfreezeMembers: unfreezeMembers,
        dissolve: dissolve,
        reconcile: reconcile,
        sweepOrphans: sweepOrphans,
        memberFrozenState: memberFrozenState,
        memberEvictionReason: memberEvictionReason,
        memberEvictions: memberEvictions,
        orphanMembers: orphanMembers,
        settlementPlan: settlementPlan,
        buildTrainPrBody: buildTrainPrBody
    };
}
