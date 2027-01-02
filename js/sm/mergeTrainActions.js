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
// gh-1632 owner review: every interpolated ref/branch in a shell command is quoted.
var shellQuote = require('../factory/token_usage.js').shellQuote;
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

/** Live head/base fields for one candidate PR object (raw REST payload). */
function trainCandidateHead(item, obj) {
    return {
        branch: (obj.head && obj.head.ref) || item.branch,
        headSha: (obj.head && obj.head.sha) || null,
        baseRef: (obj.base && obj.base.ref) || null
    };
}

function trainCandidateFields(item, obj) {
    var head = trainCandidateHead(item, obj);
    return {
        number: item.prNumber,
        labels: item.labels,
        state: obj.state || 'OPEN',
        draft: !!obj.draft,
        branch: head.branch,
        headSha: head.headSha,
        issueNumber: mergeTrain.linkedIssueOf(obj),
        baseRef: head.baseRef,
        title: obj.title || ''
    };
}

/** Live head sha / base branch for one candidate PR (raw REST via deps.getPr). */
function enrichCandidate(deps, repoInfo, item) {
    try {
        var obj = mcpParse(deps.getPr(repoInfo, item.prNumber)) || {};
        return trainCandidateFields(item, obj);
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
                shellQuote(baseBranch) + ' --jq .commit.sha' }) || '').trim();
            return out || null;
        }
    };
}

// ── assemble_merge_train ─────────────────────────────────────────────────

/** Eligible approved PRs enriched with live head data, OPEN/draft-filtered, FIFO-ordered. */
function collectTrainCandidates(deps, repoInfo, prList) {
    var enriched = mergeTrain.eligibleMembers(prList).map(function (p) {
        return enrichCandidate(deps, repoInfo, { prNumber: p.number, labels: namesOf(p), branch: mergeTrain.branchOf(p), issueNumber: null });
    }).filter(function (c) { return !!c; });
    var open = enriched.filter(function (c) {
        return String(c.state || 'OPEN').toUpperCase() === 'OPEN' && !c.draft;
    });
    return mergeTrain.orderFifo(open, DEFAULT_PRIORITY_LABELS);
}

/** The assembly plan for the live candidates (base head + cooldown window probed). */
function assemblePlan(deps, repoInfo, effectiveConfig, candidates) {
    var baseBranch = (candidates[0] && candidates[0].baseRef) || null;
    var baseHeadSha = baseBranch ? mergeTrainIoDeps(deps).baseHeadSha(repoInfo, baseBranch) : null;
    var cooldownBodies = candidates.length ? (deps.fetchPrCommentList(repoInfo, candidates[0].number) || []) : [];
    var machineLogins = machineAuthorModule.machineAuthorLogins(machineAuthorModule.resolveMachineAuthor(deps.jobParams, effectiveConfig));
    return mergeTrain.planAssembly({
        candidates: candidates,
        openTrainPr: null,
        baseBranch: baseBranch || 'main',
        baseHeadSha: baseHeadSha,
        now: Date.now(),
        cooldownMin: cooldownWindowMin(deps.jobParams),
        cooldownBodies: cooldownBodies,
        cooldownLogins: machineLogins
    });
}

function handleAssembleMergeTrainAction(deps, rule, effectiveConfig, repoInfo, ticket, key, processedKeys) {
    try {
        var ctx = trainContext(deps, repoInfo);
        if (ctx.openTrainPr) {
            deps.log('  ⏭️  ' + key + ' train PR #' + ctx.openTrainPr.number + ' already open — max 1 train per base branch');
            return;
        }
        var candidates = collectTrainCandidates(deps, repoInfo, ctx.prList);
        var plan = assemblePlan(deps, repoInfo, effectiveConfig, candidates);
        if (plan.action !== 'assemble') {
            deps.log('  ⏭️  ' + key + ' no train assembled (' + plan.reason + ') — the solo path owns the queue');
            return;
        }
        var res = mergeTrain.assemble(mergeTrainIoDeps(deps), repoInfo, plan);
        if (res.trainPr != null) {
            processedKeys.push(key);
            if (deps.dropOpenPrsCache) deps.dropOpenPrsCache(repoInfo); // optional dep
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
        if (deps.dropOpenPrsCache) deps.dropOpenPrsCache(repoInfo); // optional dep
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
        if (deps.dropOpenPrsCache) deps.dropOpenPrsCache(repoInfo); // optional dep
    } catch (e) {
        deps.error('  ❌ sweep_orphan_in_merge_train failed for ' + key + ': ' + (e.message || e));
    }
}

// ── dissolve_stuck_train ─────────────────────────────────────────────────

/** The train branch name from the live payload, falling back to the query item. */
function stuckTrainBranchOf(trainObj, openTrainPr) {
    return mergeTrain.branchOf(trainObj) || mergeTrain.branchOf(openTrainPr) || null;
}

/** Null when the train PR is genuinely stuck and eligible to dissolve; skip reason otherwise. */
function stuckDissolveSkipReason(openTrainPr, trainObj) {
    if (!openTrainPr) return 'no open train PR — nothing to dissolve';
    if (prTerminalStateModule.isTerminalPrState(trainObj.state, trainObj.merged)) {
        return 'train PR #' + openTrainPr.number + ' already terminal';
    }
    var target = (trainObj && trainObj.labels) ? trainObj : openTrainPr;
    if (!mergeTrain.isStuckTrainPr(target)) {
        return 'train PR #' + openTrainPr.number + ' is not stuck (requires validation_failed + rework-loop-escalated) — dissolution skipped';
    }
    return null;
}

function handleDissolveStuckTrainAction(deps, rule, effectiveConfig, repoInfo, ticket, key, processedKeys) {
    try {
        var ctx = trainContext(deps, repoInfo);
        var trainObj = ctx.openTrainPr ? prNumberOf(deps, repoInfo, ctx.openTrainPr.number) : {};
        var skipReason = stuckDissolveSkipReason(ctx.openTrainPr, trainObj);
        if (skipReason) {
            deps.log('  ⏭️  ' + key + ' ' + skipReason);
            return;
        }
        mergeTrain.dissolve(mergeTrainIoDeps(deps), repoInfo, ctx.openTrainPr.number, ctx.members,
            'stuck train (validation_failed + rework-loop-escalated)', stuckTrainBranchOf(trainObj, ctx.openTrainPr));
        processedKeys.push(key);
        if (deps.dropOpenPrsCache) deps.dropOpenPrsCache(repoInfo); // optional dep
    } catch (e) {
        deps.error('  ❌ dissolve_stuck_train failed for ' + key + ': ' + (e.message || e));
    }
}

// ── post-merge settlement hook (merge_pr path) ───────────────────────────

/** The live PR payload of one ticket PR number (empty object on a missing number). */
function prNumberOf(deps, repoInfo, prNumber) {
    return prNumber ? (mcpParse(deps.getPr(repoInfo, prNumber)) || {}) : {};
}

/** The merged train PR's manifest members, or null (unparseable body → settlement skipped). */
function mergedTrainMembers(deps, repoInfo, ticket) {
    var trainObj = prNumberOf(deps, repoInfo, ticket.prNumber);
    var members = mergeTrain.parseManifestFromBody(trainObj.body);
    if (!members || !members.length) {
        deps.warn('  ⚠️  merged train PR #' + ticket.prNumber + ' carries no parseable manifest — settlement skipped');
        return null;
    }
    return {
        trainObj: trainObj,
        members: members,
        mergeCommitSha: trainObj.merge_commit_sha || trainObj.mergeCommitSha || null,
        trainBranch: mergeTrain.branchOf(trainObj) || null
    };
}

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
        var found = mergedTrainMembers(deps, repoInfo, ticket);
        if (!found) return outcome;
        mergeTrain.settle(mergeTrainIoDeps(deps), repoInfo, ticket.prNumber, found.members,
            found.mergeCommitSha, found.trainBranch);
    } catch (e) {
        deps.warn('  ⚠️  merge-train settlement failed (non-fatal): ' + (e.message || e));
    }
    return outcome;
}

// ── event-driven merge path (gh-1632 owner review finding 4) ────────────
// machine-merge squashes the TRAIN PR through mergeBot — not only smAgent's
// handleMergePrAction — so settlement must run there too, or member PRs stay
// frozen until the orphan sweep unfreezes shipped code back into solo lanes.
// One idempotent entry: settle cross-checks every manifest member against the
// live PR set (verifiedMembersOf), so a member the smAgent path already
// settled is skipped here untouched. Idempotent fallback contract preserved:
// smAgent's handleMergePrAction keeps settleMergedTrainForOutcome.

/** Settlement io-deps built from the merge runtime's MCP tool globals (the machine-merge runtime always carries them). */
function githubGlobalsIo(jobParams, say) {
    var log = say || function () {};
    return {
        dry: false,
        jobParams: jobParams || {},
        log: log,
        warn: log,
        getPr: function (r, n) {
            return github_get_pr({ workspace: r.owner, repository: r.repo, pullRequestId: n });
        },
        exec: function (o) {
            return exec(o && o.command ? o.command : o);
        },
        closeIssue: function (r, n) {
            github_close_issue({ workspace: r.owner, repository: r.repo, number: n });
        },
        githubTracker: function (r) {
            return {
                addLabel: function (n, l) {
                    github_add_labels({ workspace: r.owner, repository: r.repo, number: n, labels: [l] });
                },
                removeLabel: function (n, l) {
                    github_remove_label({ workspace: r.owner, repository: r.repo, number: n, label: l });
                },
                postComment: function (n, b) {
                    github_create_comment({ workspace: r.owner, repository: r.repo, pullRequestId: n, text: b });
                }
            };
        },
        fetchPrCommentList: function () { return []; }
    };
}

/**
 * mergeBot's post-merge hook: settle a squash-merged TRAIN PR (non-train
 * PRs are a no-op). settleMergedTrainForOutcome never throws (its own
 * catch warns through run.say), so the merge flow itself cannot fail here.
 */
function settleMergedTrainForMergeBot(run, pr) {
    if (!pr || namesOf(pr).indexOf(mergeTrain.TRAIN_LABEL) === -1) return false;
    settleMergedTrainForOutcome(githubGlobalsIo(run && run.jobParams, run && run.say),
        { owner: run.owner, repo: run.name },
        { prNumber: pr.number, labels: namesOf(pr) }, 'merged');
    return true;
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
        openTrainMembers: openTrainMembers,
        githubGlobalsIo: githubGlobalsIo,
        settleMergedTrainForMergeBot: settleMergedTrainForMergeBot
    };
}
