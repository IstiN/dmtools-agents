/**
 * Push Knowledge Update Post-Action (postJSAction for pr_knowledge_update & memory_revisit)
 *
 * Commits and pushes whatever the CLI agent changed under knowledgeDir:
 *   - Supports `customParams.knowledgeRepoDir` (#348) via `git -C "<repoDir>"`.
 *   - Supports two commit modes (`customParams.commitMode` / `config.memory.commitMode`):
 *       1. `'rolling'` — pushes deltas onto `ai/memory-sync` with rebase retry.
 *       2. `'branch'` — legacy per-PR branch `knowledge/<slug>-review-lessons`.
 */

var configLoader = require('./configLoader.js');
const { GIT_CONFIG } = require('./config.js');
var branchSetup = require('./common/branchSetup.js');

function cleanOutput(output) {
    return (output || '').toString().trim();
}

function branchSlugFor(customParams) {
    if (customParams.prNumber) {
        return 'pr-' + String(customParams.prNumber).toLowerCase();
    }
    var ts = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
    return 'update-' + ts;
}

function gitCommand(customParams, args) {
    var repoDir = customParams && customParams.knowledgeRepoDir;
    return repoDir ? 'git -C "' + repoDir + '" ' + args : 'git ' + args;
}

function configureKnowledgeGitAuthor(config, customParams) {
    var author = branchSetup.resolveGitAuthor(config && config.git, GIT_CONFIG);
    cli_execute_command({ command: gitCommand(customParams, 'config user.name "' + author.authorName + '"') });
    cli_execute_command({ command: gitCommand(customParams, 'config user.email "' + author.authorEmail + '"') });
}

function resolveKnowledgeDirName(memCfg, cp) {
    if (cp.knowledgeDir) return cp.knowledgeDir;
    if (memCfg.enabled === true) return memCfg.dir || '.fah/memory';
    return null;
}

function resolveCommitMode(knowledgeDir, memCfg, cp) {
    var explicit = cp.commitMode || memCfg.commitMode || '';
    if (explicit) return String(explicit).toLowerCase();
    var isUnifiedDefault = (knowledgeDir === '.fah/memory' || memCfg.enabled === true) && !cp.knowledgeRepoDir;
    return isUnifiedDefault ? 'rolling' : 'branch';
}

function resolveKnowledgeTarget(config, customParams) {
    var memCfg = (config && config.memory) || {};
    var cp = customParams || {};
    var knowledgeDir = resolveKnowledgeDirName(memCfg, cp);
    if (!knowledgeDir) return null;
    return {
        knowledgeDir: knowledgeDir,
        knowledgeRepoDir: cp.knowledgeRepoDir || null,
        commitMode: resolveCommitMode(knowledgeDir, memCfg, cp),
        syncBranch: cp.memorySyncBranch || memCfg.syncBranch || 'ai/memory-sync'
    };
}

function commitSubjectFor(customParams, skipCi) {
    var base = customParams.prNumber
        ? 'knowledge(pr-' + customParams.prNumber + '): distill review lessons from merged PR'
        : 'knowledge: distill review lessons';
    return skipCi ? (base + ' [skip ci]') : base;
}

function rebaseOntoRemoteSyncBranch(syncBranch, customParams) {
    var fetchArgs = 'fetch --no-tags --depth 50 origin "+refs/heads/' + syncBranch + ':refs/remotes/origin/' + syncBranch + '"';
    cli_execute_command({ command: gitCommand(customParams, fetchArgs) });
    cli_execute_command({ command: gitCommand(customParams, 'rebase "refs/remotes/origin/' + syncBranch + '"') });
}

function tryPushRollingOnce(syncBranch, customParams, attempt) {
    var out = cleanOutput(cli_execute_command({
        command: gitCommand(customParams, 'push origin HEAD:refs/heads/' + syncBranch)
    }));
    console.log('pushKnowledgeUpdate: synced to rolling branch', syncBranch, '(attempt ' + attempt + ')');
    if (out) console.log(out);
    return syncBranch;
}

function pushRollingMemoryBranch(target, customParams) {
    cli_execute_command({ command: gitCommand(customParams, 'add -A -- "' + target.knowledgeDir + '"') });
    cli_execute_command({ command: gitCommand(customParams, 'commit -m "' + commitSubjectFor(customParams, true) + '"') });

    var lastErr = null;
    for (var attempt = 1; attempt <= 3; attempt++) {
        try {
            return tryPushRollingOnce(target.syncBranch, customParams, attempt);
        } catch (pushErr) {
            lastErr = pushErr;
            console.warn('pushKnowledgeUpdate: push race on ' + target.syncBranch + ' (attempt ' + attempt + '/3) — rebasing...');
            rebaseOntoRemoteSyncBranch(target.syncBranch, customParams);
        }
    }
    throw lastErr;
}

function pushDedicatedLessonBranch(target, customParams) {
    var branchName = 'knowledge/' + branchSlugFor(customParams) + '-review-lessons';
    cli_execute_command({ command: gitCommand(customParams, 'checkout -b "' + branchName + '"') });
    cli_execute_command({ command: gitCommand(customParams, 'add -- "' + target.knowledgeDir + '"') });
    cli_execute_command({ command: gitCommand(customParams, 'commit -m "' + commitSubjectFor(customParams, false) + '"') });

    var pushOutput = cleanOutput(cli_execute_command({
        command: gitCommand(customParams, 'push -u origin "' + branchName + '"')
    }));
    console.log('pushKnowledgeUpdate: pushed branch', branchName);
    console.log(pushOutput);
    return branchName;
}

function dispatchTargetPush(target, customParams) {
    var branchName = target.commitMode === 'rolling'
        ? pushRollingMemoryBranch(target, customParams)
        : pushDedicatedLessonBranch(target, customParams);
    var res = {
        success: true,
        branchName: branchName,
        commitMode: target.commitMode,
        knowledgeDir: target.knowledgeDir
    };
    if (target.knowledgeRepoDir) res.knowledgeRepoDir = target.knowledgeRepoDir;
    return res;
}

function extractCustomParams(params) {
    var actual = params.inputFolderPath ? params : (params.jobParams || params);
    return (params.jobParams && params.jobParams.customParams) || actual.customParams || {};
}

function action(params) {
    try {
        var config = configLoader.loadProjectConfig(params.jobParams || params);
        var customParams = extractCustomParams(params);
        var target = resolveKnowledgeTarget(config, customParams);
        if (!target) {
            console.log('pushKnowledgeUpdate: no customParams.knowledgeDir configured — nothing to push.');
            return { success: true, skipped: true };
        }
        var status = cleanOutput(cli_execute_command({
            command: gitCommand(customParams, 'status --porcelain -- "' + target.knowledgeDir + '"')
        }));
        if (!status) {
            console.log('pushKnowledgeUpdate: no changes under', target.knowledgeDir, '— nothing to push.');
            return { success: true, skipped: true };
        }
        console.log('pushKnowledgeUpdate: detected changes under', target.knowledgeDir, ':\n' + status);
        configureKnowledgeGitAuthor(config, customParams);
        return dispatchTargetPush(target, customParams);
    } catch (error) {
        console.error('❌ Error in pushKnowledgeUpdate:', error);
        return { success: false, error: error.toString() };
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        action: action,
        gitCommand: gitCommand,
        resolveKnowledgeTarget: resolveKnowledgeTarget
    };
}
