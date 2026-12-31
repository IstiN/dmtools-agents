/**
 * Rolling Memory Branch Landing (`ai/memory-sync` → `<baseBranch>`, ZERO PRs) —
 * js/sm/memoryBranchSync.js.
 *
 * Lands accumulated `.fah/memory/**` updates from the rolling branch
 * (`ai/memory-sync`) directly into `<baseBranch>` via GitHub's `POST /repos/{o}/{r}/merges`
 * API under the SM's bypass identity (`dmtools-factory-bot` App token) ONLY at
 * zero-churn moments:
 *   1. **Piggyback right after a product PR merged** (`justMergedPr === true`):
 *      `main` ALREADY moved this tick, so open PRs are ALREADY `BEHIND` and will
 *      refresh once — landing `ai/memory-sync` right now causes ZERO extra CI resets!
 *   2. **Queue empty** (`openProductPrCount === 0`):
 *      No open product PRs exist to be marked `BEHIND` — land immediately!
 *
 * Security & correctness invariants:
 *   - Strict path allowlist: verifies EVERY changed file in `baseBranch...syncBranch`
 *     lives strictly inside `<memoryDir>/` (default `.fah/memory/`).
 *   - Deletes `refs/heads/<syncBranch>` cleanly after merging into `<baseBranch>`.
 */
'use strict';

var DEFAULT_SYNC_BRANCH = 'ai/memory-sync';
var DEFAULT_MEMORY_DIR = '.fah/memory';

function shellQuote(val) {
    return "'" + String(val == null ? '' : val).replace(/'/g, "'\\''") + "'";
}

function parseJsonSafe(raw) {
    if (!raw) return null;
    try {
        return typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (e) {
        return null;
    }
}

function pickStr(primary, secondary, fallback) {
    if (primary) return String(primary);
    if (secondary) return String(secondary);
    return fallback;
}

function isPolicyEnabled(mem, jp, syncMode) {
    var flagOn = mem.enabled !== false && jp.memorySyncEnabled !== false;
    return flagOn && syncMode !== 'off' && syncMode !== 'manual';
}

function resolveBaseBranch(projectConfig) {
    var gitCfg = projectConfig && projectConfig.git;
    return (gitCfg && gitCfg.baseBranch) || 'main';
}

function resolveSyncPolicy(projectConfig, jobParams) {
    var mem = (projectConfig && projectConfig.memory) || {};
    var jp = jobParams || {};
    var syncMode = pickStr(jp.memorySyncMode, mem.syncMode, 'piggyback').toLowerCase();
    var syncBranch = pickStr(jp.memorySyncBranch, mem.syncBranch, DEFAULT_SYNC_BRANCH).trim();
    var rawDir = pickStr(jp.memoryDir, mem.dir, DEFAULT_MEMORY_DIR);
    var memoryDir = rawDir.replace(/^\/+|\/+$/g, '').trim();
    return {
        enabled: isPolicyEnabled(mem, jp, syncMode),
        syncMode: syncMode,
        syncBranch: syncBranch,
        memoryDir: memoryDir,
        baseBranch: resolveBaseBranch(projectConfig)
    };
}

function shouldAttemptLanding(policy, openProductPrCount, justMergedPr) {
    if (!policy || !policy.enabled) return { allow: false, reason: 'disabled' };
    if (policy.syncMode === 'immediate') return { allow: true, trigger: 'immediate' };
    if (justMergedPr) return { allow: true, trigger: 'piggyback-after-merge' };
    if (openProductPrCount === 0) return { allow: true, trigger: 'empty-pr-queue' };
    return { allow: false, reason: 'waiting-for-merge-or-empty-queue' };
}

function isSafeMemoryPath(filePath, prefix) {
    if (!filePath) return false;
    return filePath.indexOf(prefix) === 0 && filePath.indexOf('..') === -1;
}

function entryFilenameOf(f) {
    if (!f) return '';
    return typeof f === 'string' ? f : String(f.filename || '');
}

function collectOffendingPathsForEntry(f, prefix, offending) {
    var name = entryFilenameOf(f);
    if (!isSafeMemoryPath(name, prefix)) offending.push(name || '(empty)');
    var prev = (f && f.previous_filename) ? String(f.previous_filename) : '';
    if (prev && !isSafeMemoryPath(prev, prefix)) offending.push(prev);
}

function allFilesWithinMemoryDir(files, memoryDir) {
    if (!Array.isArray(files) || files.length === 0) {
        return { ok: false, reason: 'no-files', offending: [] };
    }
    var prefix = memoryDir.replace(/\/+$/, '') + '/';
    var offending = [];
    for (var i = 0; i < files.length; i++) {
        collectOffendingPathsForEntry(files[i], prefix, offending);
    }
    return {
        ok: offending.length === 0,
        reason: offending.length === 0 ? 'ok' : 'forbidden-paths',
        offending: offending
    };
}

function extractPrList(parsed) {
    if (!parsed) return [];
    if (Array.isArray(parsed)) return parsed;
    return parsed.items || parsed.pullRequests || [];
}

function prHeadRefOf(pr) {
    if (!pr) return '';
    if (pr.head) return pr.head.ref || pr.head;
    return pr.headRefName || '';
}

function countOpenProductPrs(deps, repoInfo, syncBranch) {
    var list = extractPrList(parseJsonSafe(deps.listOpenPrs(repoInfo)));
    var count = 0;
    for (var i = 0; i < list.length; i++) {
        var headRef = prHeadRefOf(list[i]);
        if (list[i] && headRef !== syncBranch) count++;
    }
    return count;
}

function extractExecOutput(res) {
    if (!res) return '';
    if (typeof res === 'string') return res.trim();
    return String(res.output || res.stdout || '').trim();
}

function compareSyncBranch(deps, repoInfo, baseBranch, syncBranch) {
    var endpoint = 'repos/' + repoInfo.owner + '/' + repoInfo.repo + '/compare/' +
        encodeURIComponent(baseBranch) + '...' + encodeURIComponent(syncBranch);
    var cmd = 'gh api ' + shellQuote(endpoint) +
        ' --jq \'{status:.status,ahead_by:.ahead_by,behind_by:.behind_by,head_sha:(.commits[-1].sha//null),total_commits:.total_commits,files:[(.files//[])[]|{filename:.filename,previous_filename:.previous_filename}]}\'';
    return parseJsonSafe(extractExecOutput(deps.exec({ command: cmd, expectNonZeroExit: true })));
}

function postMergeBranches(deps, repoInfo, baseRef, headRef, msg) {
    var endpoint = 'repos/' + repoInfo.owner + '/' + repoInfo.repo + '/merges';
    var cmd = 'gh api -X POST ' + shellQuote(endpoint) +
        ' -f base=' + shellQuote(baseRef) +
        ' -f head=' + shellQuote(headRef) +
        ' -f commit_message=' + shellQuote(msg);
    return parseJsonSafe(extractExecOutput(deps.exec({ command: cmd })));
}

function headShaFromObj(obj, fallback) {
    var raw = obj && (obj.head_sha || obj.sha);
    return raw ? String(raw) : fallback;
}

function verifyRefreshedDiff(deps, repoInfo, policy, fallbackSha) {
    var recheck = compareSyncBranch(deps, repoInfo, policy.baseBranch, policy.syncBranch) || {};
    var check = allFilesWithinMemoryDir(recheck.files || [], policy.memoryDir);
    if (!check.ok) {
        deps.warn('  🛑 memory-sync REFUSED after refresh on ' + policy.syncBranch + ' (' + check.reason + '): ' + check.offending.join(', '));
        return { ok: false, result: { synced: false, reason: check.reason, offending: check.offending } };
    }
    var sha = headShaFromObj(recheck, fallbackSha);
    if (!sha) return { ok: false, result: { synced: false, reason: 'missing-head-sha' } };
    return { ok: true, headSha: sha };
}

function refreshAndVerifySyncHead(deps, repoInfo, policy, cmp) {
    var headSha = headShaFromObj(cmp, null);
    var needsRefresh = cmp.behind_by == null || cmp.behind_by > 0;
    if (!needsRefresh && headSha) return { ok: true, headSha: headSha };
    var msg = 'chore(memory): refresh ' + policy.syncBranch + ' from ' + policy.baseBranch + ' [skip ci]';
    var refreshed = postMergeBranches(deps, repoInfo, policy.syncBranch, policy.baseBranch, msg);
    return verifyRefreshedDiff(deps, repoInfo, policy, headShaFromObj(refreshed, headSha));
}

/**
 * Stamps the deployment's bridge-free validationChecks (same check-runs the SM
 * stamps on verified PR heads) ONLY on the exact commit `headSha` that already
 * passed `allFilesWithinMemoryDir` (100% `.fah/memory/**` markdown/provenance,
 * zero executable or workflow files) AND is merged by immutable SHA below.
 */
function stampMemoryChecksQuietly(deps, repoInfo, headSha) {
    if (!headSha || typeof deps.stampValidationChecks !== 'function') return;
    try {
        deps.stampValidationChecks(repoInfo, headSha, 'completed', 'success', null);
    } catch (eStamp) {
        deps.warn('  ⚠️  memory-sync check stamp on ' + headSha.slice(0, 7) + ' failed (non-fatal): ' + String(eStamp.message || eStamp));
    }
}

function mergeSyncHeadIntoBase(deps, repoInfo, baseBranch, verifiedHeadSha, trigger) {
    var msg = 'chore(memory): sync project agent memory (' + trigger + ') [skip ci]';
    return postMergeBranches(deps, repoInfo, baseBranch, verifiedHeadSha, msg);
}
function deleteMergedSyncBranchQuietly(deps, repoInfo, syncBranch) {
    try {
        var endpoint = 'repos/' + repoInfo.owner + '/' + repoInfo.repo + '/git/refs/heads/' + syncBranch;
        deps.exec({ command: 'gh api -X DELETE ' + shellQuote(endpoint) });
    } catch (eDel) {
        deps.warn('  ⚠️  memory-sync: merged into base, could not delete ' + syncBranch + ' ref (non-fatal): ' + String(eDel.message || eDel));
    }
}

function resolveOpenCountGate(deps, repoInfo, policy, o) {
    if (o.justMergedPr || policy.syncMode === 'immediate') {
        return shouldAttemptLanding(policy, 0, !!o.justMergedPr);
    }
    try {
        var count = typeof o.openProductPrCount === 'number'
            ? o.openProductPrCount
            : countOpenProductPrs(deps, repoInfo, policy.syncBranch);
        return shouldAttemptLanding(policy, count, false);
    } catch (eListPrs) {
        return { allow: false, reason: 'probe-unavailable' };
    }
}

function finishBaseMerge(deps, repoInfo, policy, merged, trigger) {
    var fullSha = headShaFromObj(merged, null);
    deps.log('  🧠 memory-sync landed ' + policy.syncBranch + ' → ' + policy.baseBranch + ' (' + trigger + ', sha=' + (fullSha ? fullSha.slice(0, 7) : 'ok') + ')');
    deleteMergedSyncBranchQuietly(deps, repoInfo, policy.syncBranch);
    return { synced: true, trigger: trigger, sha: fullSha };
}

function performBaseMerge(deps, repoInfo, policy, cmp, trigger) {
    try {
        var prep = refreshAndVerifySyncHead(deps, repoInfo, policy, cmp);
        if (!prep.ok) return prep.result;
        stampMemoryChecksQuietly(deps, repoInfo, prep.headSha);
        return finishBaseMerge(deps, repoInfo, policy, mergeSyncHeadIntoBase(deps, repoInfo, policy.baseBranch, prep.headSha, trigger), trigger);
    } catch (eMerge) {
        deps.warn('  ⚠️  memory-sync merge ' + policy.syncBranch + ' → ' + policy.baseBranch + ' skipped (' + String(eMerge.message || eMerge) + ')');
        return { synced: false, reason: 'merge-failed' };
    }
}

function executeVerifiedLanding(deps, repoInfo, policy, cmp, trigger) {
    if (deps.dry) {
        deps.log('  [dryRun] 🧠 would merge ' + policy.syncBranch + ' → ' + policy.baseBranch + ' (' + trigger + ', ' + cmp.ahead_by + ' commit(s))');
        return { synced: true, dryRun: true, trigger: trigger };
    }
    return performBaseMerge(deps, repoInfo, policy, cmp, trigger);
}

function fetchCompareOrNull(deps, repoInfo, policy) {
    try {
        return compareSyncBranch(deps, repoInfo, policy.baseBranch, policy.syncBranch);
    } catch (eNotFound) {
        return null;
    }
}

function compareAheadOrCleanup(deps, repoInfo, policy) {
    var cmp = fetchCompareOrNull(deps, repoInfo, policy);
    if (!cmp) return { ok: false, result: { synced: false, reason: 'no-sync-branch' } };
    if (!cmp.ahead_by || cmp.ahead_by <= 0) {
        if (cmp.ahead_by === 0 && !deps.dry) deleteMergedSyncBranchQuietly(deps, repoInfo, policy.syncBranch);
        return { ok: false, result: { synced: false, reason: 'nothing-ahead' } };
    }
    return { ok: true, cmp: cmp };
}

function syncMemoryBranchIfEligible(deps, repoInfo, projectConfig, opts) {
    var policy = resolveSyncPolicy(projectConfig, deps.jobParams);
    if (!policy.enabled) return { synced: false, reason: 'disabled' };

    var gate = resolveOpenCountGate(deps, repoInfo, policy, opts || {});
    if (!gate.allow) return { synced: false, reason: gate.reason };

    var probe = compareAheadOrCleanup(deps, repoInfo, policy);
    if (!probe.ok) return probe.result;

    var check = allFilesWithinMemoryDir(probe.cmp.files || [], policy.memoryDir);
    if (!check.ok) {
        deps.warn('  🛑 memory-sync REFUSED on ' + policy.syncBranch + ' (' + check.reason + '): ' + check.offending.join(', '));
        return { synced: false, reason: check.reason, offending: check.offending };
    }
    return executeVerifiedLanding(deps, repoInfo, policy, probe.cmp, gate.trigger);
}

function syncEndOfTickForGitHub(deps, repoInfo, projectConfig, mergeSlotSpent) {
    if (deps.smForge !== 'github') return { synced: false, reason: 'not-github' };
    return syncMemoryBranchIfEligible(deps, repoInfo, projectConfig, {
        justMergedPr: mergeSlotSpent === 'merged'
    });
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        DEFAULT_SYNC_BRANCH: DEFAULT_SYNC_BRANCH,
        DEFAULT_MEMORY_DIR: DEFAULT_MEMORY_DIR,
        resolveSyncPolicy: resolveSyncPolicy,
        shouldAttemptLanding: shouldAttemptLanding,
        allFilesWithinMemoryDir: allFilesWithinMemoryDir,
        countOpenProductPrs: countOpenProductPrs,
        syncMemoryBranchIfEligible: syncMemoryBranchIfEligible,
        syncEndOfTickForGitHub: syncEndOfTickForGitHub
    };
}
