/**
 * Pre-CLI Memory Revisit Setup Action (preCliJSAction for memory_revisit agent)
 *
 * Prepares a scheduled/on-demand curation pass over the unified `flutter_agent_memory`
 * store (`.fah/memory` by default, or `customParams.knowledgeDir` / `knowledgeRepoDir`):
 *   1. Overlays the latest unmerged rolling memory branch (`ai/memory-sync`).
 *   2. Runs deterministic `agent_memory memory revisit -o <path> --apply --json`
 *      when `agent_memory` CLI is installed.
 *   3. Writes `input/<folder>/memory_revisit_task.md` so the CLI agent performs
 *      semantic near-duplicate consolidation, codebase-drift pruning, and
 *      `MEMORY.md` overview refresh.
 */
'use strict';

var configLoader = require('./configLoader.js');
var agentMemorySync = require('./common/agentMemorySync.js');

function resolveActualParams(params) {
    if (!params) return {};
    return params.inputFolderPath ? params : (params.jobParams || params);
}

function resolveCustomParams(params, actualParams) {
    var jp = params && params.jobParams;
    return (jp && jp.customParams) || actualParams.customParams || {};
}

function writeNoOpRevisitTask(inputFolder, reason) {
    file_write({
        path: inputFolder + '/memory_revisit_task.md',
        content: '# Memory Revisit — nothing to do\n\n' + reason +
            '\n\nWrite `outputs/response.md` noting that no memory store is present and stop.\n'
    });
}

function execCliInDir(command, workingDir, expectNonZeroExit) {
    var args = { command: command };
    if (workingDir) args.workingDirectory = workingDir;
    if (expectNonZeroExit) args.expectNonZeroExit = true;
    return cli_execute_command(args);
}

function isAgentMemoryOnPath(workingDir) {
    try {
        execCliInDir('command -v agent_memory', workingDir, true);
        return true;
    } catch (e) {
        return false;
    }
}

function runDeterministicRevisitPass(agentPath, staleDays, workingDir) {
    if (typeof cli_execute_command !== 'function') {
        return { ran: false, reason: 'no cli' };
    }
    if (!isAgentMemoryOnPath(workingDir)) {
        return { ran: false, reason: 'agent_memory binary not on PATH' };
    }
    var days = parseInt(staleDays, 10) || 30;
    try {
        var cmd = 'agent_memory memory revisit -o "' + agentPath + '" --stale-days ' + days + ' --apply --json';
        var out = String(execCliInDir(cmd, workingDir, false) || '').trim();
        return { ran: true, reportJson: out };
    } catch (eRun) {
        return { ran: false, reason: String(eRun.message || eRun) };
    }
}

function buildRevisitTaskMarkdown(agentPath, passResult) {
    var statusText = passResult.ran ? 'executed (`--apply`)' : ('skipped (' + passResult.reason + ')');
    var reportBlock = passResult.reportJson ? ('\n```json\n' + passResult.reportJson.slice(0, 2000) + '\n```\n') : '';
    return [
        '# Scheduled Memory Revisit & Consolidation Task',
        '',
        '- **Target memory store:** `' + agentPath + '`',
        '- **Deterministic `MemoryRevisitPass` pre-pass:** ' + statusText,
        reportBlock,
        '## Curation Checklist',
        '1. Review active records in `' + agentPath + '/notes/` (and `questions/`/`answers/` if present).',
        '2. **Merge semantic near-duplicates:** when 2+ notes express the same underlying rule/invariant, update the clearest record with the union of concrete tags (`dev-self-check`, `test-gap`, `review-watch`, subsystem tags) and tombstone the redundant duplicate (`memory_delete` in `fa` or `agent_memory memory delete -o "' + agentPath + '" --id <id>`) so its deletion ledger entry prevents re-capture.',
        '3. **Prune codebase drift:** check notes that reference specific files, classes, or scripts against the current repository tree — update stale paths or tombstone obsolete workarounds.',
        '4. **Refresh overview:** rebuild `' + agentPath + '/GRAPH.md` (`agent_memory memory graph -o "' + agentPath + '"`) and ensure `' + agentPath + '/MEMORY.md` stays sharp and compact.',
        '5. Touch ONLY files inside `' + agentPath + '` and write a summary table to `outputs/response.md`.'
    ].join('\n');
}

function prepareRevisitWorkspace(config, customParams) {
    var memCfg = agentMemorySync.resolveMemoryConfig(config, Object.assign({ memoryEnabled: true }, customParams));
    var workingDir = (config && config.workingDir) || null;
    agentMemorySync.overlayKnowledgeWorkspaceQuietly(config, customParams, memCfg.memoryDir);
    var execFn = typeof cli_execute_command === 'function' ? function (a) { return cli_execute_command(a); } : null;
    var existsFn = typeof file_exists === 'function' ? file_exists : null;
    var exists = execFn ? agentMemorySync.hasMemoryStoreOnDisk(execFn, existsFn, workingDir, memCfg.agentMemoryPath) : false;
    return { memCfg: memCfg, workingDir: workingDir, exists: exists };
}

function executeRevisitRun(params) {
    var actualParams = resolveActualParams(params);
    var inputFolder = actualParams.inputFolderPath || 'input/memory_revisit';
    var config = configLoader.loadProjectConfig((params && params.jobParams) || params || {});
    var customParams = resolveCustomParams(params, actualParams);
    var ws = prepareRevisitWorkspace(config, customParams);
    if (!ws.exists) {
        writeNoOpRevisitTask(inputFolder, 'No memory store found at `' + ws.memCfg.agentMemoryPath + '`.');
        return { success: true, skipped: true, agentMemoryPath: ws.memCfg.agentMemoryPath };
    }
    var passResult = runDeterministicRevisitPass(ws.memCfg.agentMemoryPath, customParams.staleDays || 30, ws.workingDir);
    file_write({
        path: inputFolder + '/memory_revisit_task.md',
        content: buildRevisitTaskMarkdown(ws.memCfg.agentMemoryPath, passResult)
    });
    return { success: true, agentMemoryPath: ws.memCfg.agentMemoryPath, deterministicPassRan: passResult.ran };
}

function action(params) {
    try {
        return executeRevisitRun(params);
    } catch (error) {
        console.error('❌ Error in preCliMemoryRevisitSetup:', error);
        return { success: false, error: error.toString() };
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        action: action,
        runDeterministicRevisitPass: runDeterministicRevisitPass,
        buildRevisitTaskMarkdown: buildRevisitTaskMarkdown
    };
}
