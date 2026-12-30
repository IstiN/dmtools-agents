/**
 * Merge-train localAction handlers — js/sm/mergeTrainActions.js (gh-1632).
 *
 * Implements assemble_merge_train, reconcile_train_members,
 * sweep_orphan_in_merge_train, dissolve_stuck_train and the post-merge
 * settlement hook (settleMergedTrainForOutcome — called from the merge_pr
 * path when the merged PR carries merge_train).
 *
 * All decisions live in js/sm/mergeTrain.js; this module is the glue
 * between the SM actionDeps bag (smAgent buildActionHandlerDeps) and the
 * pure core: it re-derives the repo-wide train picture per invocation
 * (open trains, frozen PRs, eligible candidates), enriches the candidates
 * with live head SHAs (the rule query carries none — it never filters on
 * checks), and delegates.
 *
 * GraalJS: var only, load-time requires (gh-823).
 */

'use strict';

var mergeTrain = require('./mergeTrain.js');
var mcpParse = require('../common/mcpParse.js').parseMcp;
var machineAuthorModule = require('../common/machineAuthor.js');
var prTerminalStateModule = require('../common/prTerminalState.js');

var DEFAULT_PRIORITY_LABELS = { blocker: 'priority_blocker', medium: 'priority_medium', low: 'priority_low' };

function labelNames(raw) {
    var p = mcpParse(raw);
    return Array.isArray(p) ? p : (p && (p.pullRequests || p.items || p.data)) || [];
}

function namesOf(prLike) {
    return mergeTrain.labelNamesOf(prLike);
}

/** The OPEN train PR (merge_train label or ai/train-* branch), or null. */
function findOpenTrainPr(prList) {
    var hits = (prList || []).filter(function (p) {
        return mergeTrain.isTrainPr(p) && String(p.state || 'OPEN').toUpperCase() === 'OPEN' && !p.draft;
    });
    return hits.length ? hits[0] : null;
}

function frozenPrs(prList) {
    return (prList || []).filter(function (p) {
        return namesOf(p).indexOf(mergeTrain.MEMBER_LABEL) !== -1 &&
            String(p.state || 'OPEN').toUpperCase() === 'OPEN';
    });
}

/** Manifest members of every OPEN train PR (body-scraped, fail-closed to []). */
function openTrainMembers(deps, repoInfo, trainPrList) {
    var members = [];
    (trainPrList || []).forEach(function (tp) {
        var body = null;
        try {
            var obj = mcpParse(deps.getPr(repoInfo, tp.number));
            body = obj && obj.body;
        } catch (e) {
            deps.warn('  ⚠️  train PR #' + tp.number + ' body probe failed: ' + (e.message || e));
        }
        var parsed = mergeTrain.parseManifestFromBody(body);
        if (parsed) members = members.concat(parsed);
    });
    return members;
}

/** Live head sha / base branch for one candidate PR (raw REST via deps.getPr). */
function enrichCandidate(deps, repoInfo, item) {
    try {
        var obj = mcpParse(deps.getPr(repoInfo, item.prNumber)) || {};
        return {
            number: item.prNumber,
            labels: item.labels,
            state: obj.state || 'OPEN',
            draft: !!obj.draft,
            branch: (obj.head && obj.head.ref) || item.branch,
            headSha: (obj.head && obj.head.sha) || null,
            issueNumber: mergeTrain.linkedIssueOf(obj),
            baseRef: (obj.base && obj.base.ref) || null,
            title: obj.title || ''
        };
    } catch (e) {
        deps.warn('  ⚠️  train candidate #' + item.prNumber + ' probe failed: ' + (e.message || e));
        return null;
    }
}

function cooldownWindowMin(jobParams) {
    var n = (jobParams || {}).mergeTrainCooldownMinutes;
    n = typeof n === 'string' ? parseInt(n, 10) : n;
    return (typeof n === 'number' && !isNaN(n) && n >= 0) ? Math.floor(n) : mergeTrain.DEFAULT_COOLDOWN_MIN;
}

/**
 * The repo-wide merge-train picture: { openTrainPr, frozen, members }.
 * One listOpenPrs + one getPr per open train PR.
 */
function trainContext(deps, repoInfo) {
    var prList = labelNames(deps.listOpenPrs(repoInfo));
    var trainPrs = (prList || []).filter(function (p) {
        return mergeTrain.isTrainPr(p);
    });
    return {
        prList: prList,
        openTrainPr: findOpenTrainPr(prList),
        trainPrs: trainPrs,
        frozen: frozenPrs(prList),
        members: openTrainMembers(deps, repoInfo, trainPrs)
    };
}

function mergeTrainIoDeps(deps) {
    return {
        dry: deps.dry,
        jobParams: deps.jobParams,
        log: deps.log,
        warn: deps.warn,
        exec: function (opts) { return deps.exec(opts); },
        parseJson: function (t) { return mcpParse(t); },
        githubTracker: function (r) { return deps.githubTracker(r); },
        closeIssue: function (r, n) { return deps.closeIssue(r, n); },
        // PRs are issues on GitHub — one close tool serves both carriers.
        closePr: function (r, n, comment) {
            return deps.closePr ? deps.closePr(r, n, comment) : deps.closeIssue(r, n, comment);
        },
        fetchPr: function (r, n) {
            var obj = mcpParse(deps.getPr(r, n));
            return obj || null;
        },
        baseHeadSha: function (r, baseBranch) {
            var out = String(deps.exec({ command: 'gh api repos/' + r.owner + '/' + r.repo + '/branches/' +
                baseBranch + ' --jq .commit.sha' }) || '').trim();
            return out || null;
        }
    };
}

// ── assemble_merge_train ─────────────────────────────────────────────────

function handleAssembleMergeTrainAction(deps, rule, effectiveConfig, repoInfo, ticket, key, processedKeys) {
    try {
        var ctx = trainContext(deps, repoInfo);
        if (ctx.openTrainPr) {
            deps.log('  ⏭️  ' + key + ' train PR #' + ctx.openTrainPr.number + ' already open — max 1 train per base branch');
            return;
        }
        var candidates = mergeTrain.eligibleMembers(ctx.prList).map(function (p) {
            return enrichCandidate(deps, repoInfo, { prNumber: p.number, labels: namesOf(p), branch: mergeTrain.branchOf(p), issueNumber: null });
        }).filter(function (c) { return !!c; });
        candidates = candidates.filter(function (c) {
            return String(c.state || 'OPEN').toUpperCase() === 'OPEN' && !c.draft;
        });
        candidates = mergeTrain.orderFifo(candidates, DEFAULT_PRIORITY_LABELS);
        var baseBranch = (candidates[0] && candidates[0].baseRef) || null;
        var baseHeadSha = baseBranch ? mergeTrainIoDeps(deps).baseHeadSha(repoInfo, baseBranch) : null;
        var cooldownBodies = candidates.length ? (deps.fetchPrCommentList(repoInfo, candidates[0].number) || []) : [];
        var machineLogins = [machineAuthorModule.resolveMachineAuthor(deps.jobParams, effectiveConfig)].filter(function (l) { return !!l; });
        var plan = mergeTrain.planAssembly({
            candidates: candidates,
            openTrainPr: null,
            baseBranch: baseBranch || 'main',
            baseHeadSha: baseHeadSha,
            now: Date.now(),
            cooldownMin: cooldownWindowMin(deps.jobParams),
            cooldownBodies: cooldownBodies,
            cooldownLogins: machineLogins
        });
        if (plan.action !== 'assemble') {
            deps.log('  ⏭️  ' + key + ' no train assembled (' + plan.reason + ') — the solo path owns the queue');
            return;
        }
        var res = mergeTrain.assemble(mergeTrainIoDeps(deps), repoInfo, plan);
        if (res.trainPr != null) {
            processedKeys.push(key);
            try { deps.dropOpenPrsCache(repoInfo); } catch (eCache) { /* optional dep */ }
        }
    } catch (e) {
        deps.error('  ❌ assemble_merge_train failed for ' + key + ': ' + (e.message || e));
    }
}

// ── reconcile_train_members (human escape) ───────────────────────────────

function handleReconcileTrainMembersAction(deps, rule, effectiveConfig, repoInfo, ticket, key, processedKeys) {
    try {
        var ctx = trainContext(deps, repoInfo);
        if (!ctx.openTrainPr) {
            deps.log('  ⏭️  ' + key + ' no open train PR — nothing to reconcile');
            return;
        }
        var io = mergeTrainIoDeps(deps);
        var res = mergeTrain.reconcile(io, repoInfo, ctx.openTrainPr, ctx.members);
        if (!res.evicted.length) {
            deps.log('  ⏭️  ' + key + ' train manifest clean — every member matches its signed sha/labels');
            return;
        }
        processedKeys.push(key);
        try { deps.dropOpenPrsCache(repoInfo); } catch (eCache) { /* optional dep */ }
    } catch (e) {
        deps.error('  ❌ reconcile_train_members failed for ' + key + ': ' + (e.message || e));
    }
}

// ── sweep_orphan_in_merge_train ──────────────────────────────────────────

function handleSweepOrphanInMergeTrainAction(deps, rule, effectiveConfig, repoInfo, ticket, key, processedKeys) {
    try {
        var ctx = trainContext(deps, repoInfo);
        var orphans = mergeTrain.orphanMembers(ctx.frozen, ctx.members);
        if (!orphans.length) {
            deps.log('  ⏭️  ' + key + ' no orphan freezes — every in_merge_train PR is in an open train manifest');
            return;
        }
        mergeTrain.sweepOrphans(mergeTrainIoDeps(deps), repoInfo, orphans);
        processedKeys.push(key);
        try { deps.dropOpenPrsCache(repoInfo); } catch (eCache) { /* optional dep */ }
    } catch (e) {
        deps.error('  ❌ sweep_orphan_in_merge_train failed for ' + key + ': ' + (e.message || e));
    }
}

// ── dissolve_stuck_train ─────────────────────────────────────────────────

function handleDissolveStuckTrainAction(deps, rule, effectiveConfig, repoInfo, ticket, key, processedKeys) {
    try {
        var ctx = trainContext(deps, repoInfo);
        if (!ctx.openTrainPr) {
            deps.log('  ⏭️  ' + key + ' no open train PR — nothing to dissolve');
            return;
        }
        var trainObj = mcpParse(deps.getPr(repoInfo, ctx.openTrainPr.number)) || {};
        if (prTerminalStateModule.isTerminalPrState(trainObj.state, trainObj.merged)) {
            deps.log('  ⏭️  ' + key + ' train PR #' + ctx.openTrainPr.number + ' already terminal');
            return;
        }
        mergeTrain.dissolve(mergeTrainIoDeps(deps), repoInfo, ctx.openTrainPr.number, ctx.members,
            'stuck train (validation_failed + rework-loop-escalated)', mergeTrain.branchOf(trainObj) || mergeTrain.branchOf(ctx.openTrainPr) || null);
        processedKeys.push(key);
        try { deps.dropOpenPrsCache(repoInfo); } catch (eCache) { /* optional dep */ }
    } catch (e) {
        deps.error('  ❌ dissolve_stuck_train failed for ' + key + ': ' + (e.message || e));
    }
}

// ── post-merge settlement hook (merge_pr path) ───────────────────────────

/**
 * Called from afterMergeOutcome when a MERGED PR carries merge_train:
 * settle every manifest member (close + unfreeze + issue close + branch
 * deletes). Non-fatal: any member failure is logged, never thrown.
 */
function settleMergedTrainForOutcome(deps, repoInfo, ticket, outcome) {
    if (outcome !== 'merged') return outcome;
    var labels = namesOf(ticket);
    if (labels.indexOf(mergeTrain.TRAIN_LABEL) === -1) return outcome;
    try {
        var trainObj = ticket.prNumber ? (mcpParse(deps.getPr(repoInfo, ticket.prNumber)) || {}) : {};
        var members = mergeTrain.parseManifestFromBody(trainObj.body);
        if (!members || !members.length) {
            deps.warn('  ⚠️  merged train PR #' + ticket.prNumber + ' carries no parseable manifest — settlement skipped');
            return outcome;
        }
        mergeTrain.settle(mergeTrainIoDeps(deps), repoInfo, ticket.prNumber, members,
            trainObj.merge_commit_sha || trainObj.mergeCommitSha || null, mergeTrain.branchOf(trainObj) || null);
    } catch (e) {
        deps.warn('  ⚠️  merge-train settlement failed (non-fatal): ' + (e.message || e));
    }
    return outcome;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        handleAssembleMergeTrainAction: handleAssembleMergeTrainAction,
        handleReconcileTrainMembersAction: handleReconcileTrainMembersAction,
        handleSweepOrphanInMergeTrainAction: handleSweepOrphanInMergeTrainAction,
        handleDissolveStuckTrainAction: handleDissolveStuckTrainAction,
        settleMergedTrainForOutcome: settleMergedTrainForOutcome,
        trainContext: trainContext,
        findOpenTrainPr: findOpenTrainPr,
        frozenPrs: frozenPrs,
        openTrainMembers: openTrainMembers
    };
}
