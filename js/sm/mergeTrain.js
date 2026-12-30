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

var MEMBER_LABEL = 'in_merge_train';
var TRAIN_LABEL = 'merge_train';
var TRAIN_BRANCH_PREFIX = 'ai/train-';
var TRAIN_PR_LABELS = ['pr_approved', 'ai_pr_reviewed', TRAIN_LABEL];
var DEFAULT_COOLDOWN_MIN = 360;
var COLDOWN_MARKER = '🚂 train-cooldown:';
var TRAIN_BODY_MARKER_RE = /<!--\s*dmtools-merge-train:\s*(\{[\s\S]*?\})\s*-->/;

// Labels that make a PR ineligible for train assembly: frozen, mid-flight,
// parked, human-held, machine-skipped, escalated, or factory lockstep.
var INELIGIBLE_LABELS = [MEMBER_LABEL, TRAIN_LABEL, 'ai_validating', 'validation_failed',
    'rework-loop-escalated', 'chore:pin', 'blocked', 'agent:skip'];
var DEFAULT_PRIORITY_LABELS = { blocker: 'priority_blocker', medium: 'priority_medium', low: 'priority_low' };

// ── naming / detection (pure) ────────────────────────────────────────────

function shortSha(sha) {
    return String(sha || '').substring(0, 7);
}

function trainBranchName(firstPrNumber, headSha) {
    return TRAIN_BRANCH_PREFIX + String(firstPrNumber) + '-' + shortSha(headSha);
}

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
    var m = /(?:closes|fixes|resolves)\s+#(\d+)/i.exec(String((prObj && prObj.body) || ''));
    if (m) return parseInt(m[1], 10);
    var bm = /(?:^|\/)gh-(\d+)$/i.exec(String((prObj && prObj.head && prObj.head.ref) || (prObj && prObj.branch) || ''));
    return bm ? parseInt(bm[1], 10) : null;
}

function manifestMarker(members) {
    return '<!-- dmtools-merge-train: ' + JSON.stringify({ members: members }) + ' -->';
}

function parseManifestFromBody(body) {
    var m = TRAIN_BODY_MARKER_RE.exec(String(body || ''));
    if (!m) return null;
    try {
        var obj = JSON.parse(m[1]);
        if (!obj || !Array.isArray(obj.members)) return null;
        return obj.members.filter(function (mm) {
            return mm && typeof mm.pr === 'number';
        });
    } catch (e) {
        return null;
    }
}

function trainPrTitle(members) {
    return '[train] ' + (members || []).map(function (m) {
        return '#' + m.pr;
    }).join(' + ');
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
    lines.push(manifestMarker(members));
    return lines.join('\n');
}

// ── cooldown tuple markers (pure) ────────────────────────────────────────

function memberTuple(members) {
    return (members || []).map(function (m) {
        return m.pr;
    }).sort(function (a, b) { return a - b; }).join(',');
}

function cooldownMarkerLine(tuple, atIso) {
    return COLDOWN_MARKER + ' ' + tuple + ' at ' + atIso;
}

function parseCooldownMarkers(comments, machineLogins) {
    var out = [];
    (comments || []).forEach(function (c) {
        var body = String((c && c.body) || '');
        var idx = body.indexOf(COLDOWN_MARKER);
        if (idx === -1) return;
        if (machineLogins && machineLogins.length) {
            var login = (c && c.user && c.user.login) || '';
            if (machineLogins.indexOf(login) === -1) return;
        }
        var rest = body.substring(idx + COLDOWN_MARKER.length).trim();
        var m = /^(\S+) at (\S+)$/.exec(rest);
        if (m) out.push({ tuple: m[1], at: m[2] });
    });
    return out;
}

function cooldownActive(markers, tuple, nowMs, cooldownMin) {
    var windowMs = (cooldownMin == null ? DEFAULT_COOLDOWN_MIN : cooldownMin) * 60 * 1000;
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

function toMember(prLike) {
    return {
        pr: prLike.number,
        issue: prLike.issueNumber != null ? prLike.issueNumber : null,
        sha: headShaOf(prLike),
        branch: branchOf(prLike)
    };
}

function planAssembly(opts) {
    var o = opts || {};
    var candidates = o.candidates || [];
    if (o.openTrainPr) {
        return { action: 'skip', reason: 'train-already-open', trainPr: o.openTrainPr.number || null };
    }
    var members = candidates.map(toMember).filter(function (m) {
        return m.pr && m.sha; // a headless candidate cannot be folded — drop, fail-safe
    });
    if (members.length < 2) {
        return { action: 'skip', reason: 'fewer-than-two' };
    }
    var tuple = memberTuple(members);
    var nowMs = o.now || Date.now();
    if (cooldownActive(parseCooldownMarkers(o.cooldownBodies || []), tuple, nowMs, o.cooldownMin)) {
        return { action: 'skip', reason: 'cooldown', tuple: tuple };
    }
    var baseHeadSha = o.baseHeadSha || '';
    return {
        action: 'assemble',
        branch: trainBranchName(members[0].pr, baseHeadSha),
        baseBranch: o.baseBranch || 'main',
        baseHeadSha: baseHeadSha,
        members: members,
        tuple: tuple,
        title: trainPrTitle(members),
        body: buildTrainPrBody(members)
    };
}

// ── eviction / settlement / orphan decisions (pure) ──────────────────────

function isFrozenLabelSet(prLike) {
    var labels = labelNamesOf(prLike);
    return {
        blocked: labels.indexOf('blocked') !== -1 || labels.indexOf('agent:skip') !== -1,
        approved: labels.indexOf('pr_approved') !== -1
    };
}

function memberEvictions(members, liveByPr) {
    var out = [];
    (members || []).forEach(function (m) {
        var live = liveByPr ? liveByPr[m.pr] : null;
        if (!live) return; // probe failed — fail-open to keeping the freeze
        if (String(live.state || 'OPEN').toUpperCase() !== 'OPEN') {
            out.push({ pr: m.pr, reason: 'closed' });
            return;
        }
        var f = isFrozenLabelSet(live);
        if (f.blocked) {
            out.push({ pr: m.pr, reason: 'blocked' });
            return;
        }
        if (!f.approved) {
            out.push({ pr: m.pr, reason: 'pr-approved-removed' });
            return;
        }
        var liveSha = headShaOf(live);
        if (liveSha && m.sha && liveSha !== m.sha) {
            out.push({ pr: m.pr, reason: 'head-moved' });
        }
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
        lines.push('## Member PR #' + m.pr + (m.issue ? ' (issue #' + m.issue + ')' : ''));
        lines.push('- Branch: `' + (m.branch || '?') + '`');
        lines.push('- Head: `' + (m.sha || '?') + '`');
        if (o.titleByPr && o.titleByPr[m.pr]) lines.push('- Title: ' + o.titleByPr[m.pr]);
        lines.push('');
        var diff = o.diffByPr && o.diffByPr[m.pr];
        if (diff) {
            lines.push('Member diff (truncated context):');
            lines.push('```diff');
            String(diff).split('\n').slice(0, 60).forEach(function (dl) { lines.push(dl); });
            lines.push('```');
            lines.push('');
        }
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
        ' -f head=' + head +
        ' -f base=' + base +
        ' -f body=' + q(body);
}

// ── IO (deps-injected) ───────────────────────────────────────────────────

function safeAddLabel(deps, repoInfo, number, label) {
    try {
        deps.githubTracker(repoInfo).addLabel(number, label);
        return true;
    } catch (e) {
        deps.warn('  ⚠️  merge-train label ' + label + ' on #' + number + ' failed: ' + (e.message || e));
        return false;
    }
}

function safeRemoveLabel(deps, repoInfo, number, label) {
    try {
        deps.githubTracker(repoInfo).removeLabel(number, label);
        return true;
    } catch (e) {
        deps.warn('  ⚠️  merge-train unlabel ' + label + ' on #' + number + ' failed: ' + (e.message || e));
        return false;
    }
}

function safePostComment(deps, repoInfo, number, body) {
    try {
        deps.githubTracker(repoInfo).postComment(number, body);
        return true;
    } catch (e) {
        deps.warn('  ⚠️  merge-train comment on #' + number + ' failed: ' + (e.message || e));
        return false;
    }
}

function safeDeleteBranch(deps, repoInfo, branch) {
    if (!branch) return false;
    try {
        deps.exec({ command: guestTransplant.buildDeleteRefCommand(repoInfo.owner, repoInfo.repo, branch) });
        return true;
    } catch (e) {
        deps.warn('  ⚠️  branch delete ' + branch + ' failed: ' + (e.message || e));
        return false;
    }
}

/**
 * Execute an assembly plan. Returns
 * { assembled: [member], skipped: [member+error], trainPr: number|null, branch, aborted? }.
 * A failed branch cut or a failed PR open aborts the whole assembly and
 * unwinds every freeze label (the train never half-exists).
 */
function assemble(deps, repoInfo, plan) {
    var members = plan.members || [];
    var assembled = [];
    var skipped = [];
    if (deps.dry) {
        deps.log('  🧪 [dry] would cut ' + plan.branch + ' from ' + plan.baseBranch +
            ' at ' + shortSha(plan.baseHeadSha) + ' and fold ' + memberTuple(members));
        return { assembled: members.slice(), skipped: [], trainPr: null, branch: plan.branch, dry: true };
    }
    try {
        deps.exec({ command: guestTransplant.buildCreateRefCommand(repoInfo.owner, repoInfo.repo, plan.branch, plan.baseHeadSha) });
    } catch (eCut) {
        deps.warn('  ⚠️  train branch cut failed (' + plan.branch + '): ' + (eCut.message || eCut) + ' — no member frozen, retried next tick');
        return { assembled: [], skipped: [], trainPr: null, branch: plan.branch, aborted: 'branch-cut' };
    }
    (members || []).forEach(function (m) {
        try {
            deps.exec({ command: guestTransplant.buildApiMergeCommand(repoInfo.owner, repoInfo.repo, plan.branch, m.sha) });
            assembled.push(m);
            safeAddLabel(deps, repoInfo, m.pr, MEMBER_LABEL);
        } catch (eFold) {
            // 409 textual conflict → SKIP the member: never auto-resolve,
            // never strip pr_approved (it stays in the approved queue).
            skipped.push({ pr: m.pr, issue: m.issue, sha: m.sha, branch: m.branch, error: String(eFold.message || eFold) });
        }
    });
    if (!assembled.length) {
        safeDeleteBranch(deps, repoInfo, plan.branch);
        deps.warn('  ⚠️  every train member conflicted — branch deleted, nothing assembled');
        return { assembled: [], skipped: skipped, trainPr: null, branch: plan.branch, aborted: 'empty-train' };
    }
    var trainPr = null;
    try {
        var out = deps.parseJson(deps.exec({ command: buildCreateTrainPrCommand(repoInfo.owner, repoInfo.repo,
            trainPrTitle(assembled), plan.branch, plan.baseBranch, buildTrainPrBody(assembled)) })) || {};
        trainPr = typeof out.number === 'number' ? out.number : null;
    } catch (ePr) {
        deps.warn('  ⚠️  train PR open failed: ' + (ePr.message || ePr) + ' — unwinding the assembly');
        assembled.forEach(function (m) { safeRemoveLabel(deps, repoInfo, m.pr, MEMBER_LABEL); });
        safeDeleteBranch(deps, repoInfo, plan.branch);
        return { assembled: [], skipped: skipped, trainPr: null, branch: plan.branch, aborted: 'pr-open' };
    }
    TRAIN_PR_LABELS.forEach(function (l) {
        if (trainPr != null) safeAddLabel(deps, repoInfo, trainPr, l);
    });
    deps.log('  🚂 train assembled: ' + plan.branch + ' → PR #' + trainPr +
        ' members ' + memberTuple(assembled) +
        (skipped.length ? ' (conflict-skipped: ' + memberTuple(skipped) + ')' : ''));
    return { assembled: assembled, skipped: skipped, trainPr: trainPr, branch: plan.branch };
}

/** Post-merge settlement: close members, strip the freeze, close issues, delete branches. */
function settle(deps, repoInfo, trainPr, members, mergeCommitSha, trainBranch) {
    var plan = settlementPlan(members, trainPr, mergeCommitSha);
    plan.forEach(function (p) {
        if (deps.dry) {
            deps.log('  🧪 [dry] would close member PR #' + p.pr + ' ("' + p.closeComment + '")' +
                (p.issue ? ' + issue #' + p.issue : '') + ' + delete ' + p.branch);
            return;
        }
        if (p.branch) safeDeleteBranch(deps, repoInfo, p.branch);
        safeRemoveLabel(deps, repoInfo, p.pr, MEMBER_LABEL);
        safePostComment(deps, repoInfo, p.pr, p.closeComment);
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
    });
    if (trainBranch) safeDeleteBranch(deps, repoInfo, trainBranch);
    deps.log('  🚂 train settled: PR #' + trainPr + ' merged at ' + shortSha(mergeCommitSha) +
        ' — members closed ' + memberTuple(members));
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
    var tuple = memberTuple(members);
    var stampCooldown = !(opts && opts.stampCooldown === false);
    if (deps.dry) {
        deps.log('  🧪 [dry] would dissolve train PR #' + trainPr + ' (' + reason + ') — unfreeze ' + tuple);
        return;
    }
    safePostComment(deps, repoInfo, trainPr, '🚂 Train dissolved — ' + reason +
        '. Every member PR is unfrozen (in_merge_train stripped, pr_approved KEPT — sticky) and' +
        ' returns to the solo FIFO queue. A cooldown marker prevents the identical member set' +
        ' from immediately re-training.');
    try {
        deps.closePr(repoInfo, trainPr, null);
    } catch (eClose) {
        deps.warn('  ⚠️  train PR #' + trainPr + ' close failed: ' + (eClose.message || eClose));
    }
    (members || []).forEach(function (m) {
        safeRemoveLabel(deps, repoInfo, m.pr, MEMBER_LABEL);
    });
    if (members && members.length && stampCooldown) {
        safePostComment(deps, repoInfo, members[0].pr, cooldownMarkerLine(tuple, new Date().toISOString()) +
        ' — the merge train #' + trainPr + ' (' + reason + ') was dissolved; this exact member' +
        ' tuple will not re-train inside the cooldown window.');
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
        safeRemoveLabel(deps, repoInfo, p.number, MEMBER_LABEL);
        safePostComment(deps, repoInfo, p.number, '🚂 in_merge_train stripped — no open merge train' +
            ' lists this PR (orphan freeze sweep, gh-1632). The PR re-enters its normal lanes.');
        deps.log('  🧹 pr-' + p.number + ' orphan in_merge_train stripped (no open train manifest lists it)');
    });
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        MEMBER_LABEL: MEMBER_LABEL,
        TRAIN_LABEL: TRAIN_LABEL,
        TRAIN_BRANCH_PREFIX: TRAIN_BRANCH_PREFIX,
        TRAIN_PR_LABELS: TRAIN_PR_LABELS,
        COLDOWN_MARKER: COLDOWN_MARKER,
        DEFAULT_COOLDOWN_MIN: DEFAULT_COOLDOWN_MIN,
        shortSha: shortSha,
        trainBranchName: trainBranchName,
        isTrainBranch: isTrainBranch,
        isTrainPr: isTrainPr,
        labelNamesOf: labelNamesOf,
        branchOf: branchOf,
        headShaOf: headShaOf,
        linkedIssueOf: linkedIssueOf,
        manifestMarker: manifestMarker,
        parseManifestFromBody: parseManifestFromBody,
        trainPrTitle: trainPrTitle,
        buildTrainPrBody: buildTrainPrBody,
        memberTuple: memberTuple,
        cooldownMarkerLine: cooldownMarkerLine,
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
