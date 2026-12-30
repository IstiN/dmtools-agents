/**
 * Unified Agent Memory Sync & Retrieval Helper — js/common/agentMemorySync.js
 *
 * Bridges `flutter_agent_memory` (`.fah/memory/` — `notes/*.md`, `deleted/`
 * tombstones, `MEMORY.md` consolidated overview) across ALL CLI providers:
 *   - `fa`: uses native `memory_search` / `memory_add` / `memory_delete` over
 *     `.fah/memory/`, steered by role/subsystem tags in `fa.sh`.
 *   - Non-`fa` (`claude-code`, `copilot`, `cursor`, `kimi`, `codemie`): reads
 *     consolidated `.fah/memory/MEMORY.md` + tag-matched hints materialized into
 *     `.dmtools/agent-memory-appendix.md` (and `input/<KEY>/memory_hints.md`),
 *     and can query/update `.fah/memory/` via the native `agent_memory` CLI.
 *
 * Rolling branch overlay:
 *   - Memory deltas produced by legs or post-merge distillation accumulate on
 *     `origin/ai/memory-sync` (zero open PRs, zero `main` churn while PRs fly).
 *   - Before every leg (`dev`, `rework`, `review`), `overlayMemoryBranchAndPrepare`
 *     fetches `origin/ai/memory-sync` and overlays `.fah/memory` into the local
 *     working tree UNSTAGED (`git restore --staged`), so every leg immediately
 *     sees the freshest memory while `gitStaging.js` excludes `.fah/memory` from
 *     product PR commits.
 *
 * GraalJS-compatible: var / plain functions only, no Node-only APIs.
 */
'use strict';

var DEFAULT_MEMORY_DIR = '.fah/memory';
var DEFAULT_SYNC_BRANCH = 'ai/memory-sync';
var APPENDIX_RUNTIME_PATH = '.dmtools/agent-memory-appendix.md';

var ROLE_TAGS_BY_LEG = {
    dev: ['dev-self-check', 'test-gap', 'test-must-cover'],
    rework: ['dev-self-check', 'test-gap', 'test-must-cover'],
    review: ['review-watch']
};

var STOP_TOKENS = {
    the: 1, and: 1, for: 1, with: 1, from: 1, into: 1,
    this: 1, that: 1, src: 1, lib: 1, test: 1, tests: 1,
    dart: 1, java: 1, json: 1
};

function sanitizeRefOrPath(value, fallback) {
    var raw = value ? String(value).trim() : '';
    var invalid = !raw || /["'`$;|&<>\\\r\n]/.test(raw) || raw.indexOf('..') !== -1;
    return invalid ? fallback : raw;
}

function pickFirstValue(primary, secondary, fallback) {
    if (primary) return primary;
    if (secondary) return secondary;
    return fallback;
}

function isMemoryEnabled(memCfg, cp) {
    return memCfg.enabled !== false && cp.memoryEnabled !== false;
}

function resolveMemoryConfig(config, customParams) {
    var memCfg = (config && config.memory) || {};
    var cp = customParams || {};
    var repoRaw = pickFirstValue(cp.knowledgeRepoDir, memCfg.knowledgeRepoDir, '');
    var dirRaw = pickFirstValue(cp.knowledgeDir, memCfg.dir, DEFAULT_MEMORY_DIR);
    var branchRaw = pickFirstValue(cp.memorySyncBranch, memCfg.syncBranch, DEFAULT_SYNC_BRANCH);
    var modeRaw = pickFirstValue(cp.memorySyncMode, memCfg.syncMode, 'piggyback');
    var knowledgeRepoDir = sanitizeRefOrPath(repoRaw, '');
    var memoryDir = sanitizeRefOrPath(dirRaw, DEFAULT_MEMORY_DIR);
    var syncBranch = sanitizeRefOrPath(branchRaw, DEFAULT_SYNC_BRANCH);
    return {
        enabled: isMemoryEnabled(memCfg, cp),
        knowledgeRepoDir: knowledgeRepoDir || null,
        memoryDir: memoryDir,
        agentMemoryPath: knowledgeRepoDir ? (knowledgeRepoDir + '/' + memoryDir) : memoryDir,
        syncBranch: syncBranch,
        syncMode: String(modeRaw).toLowerCase()
    };
}

function runInDir(execFn, command, workingDir, expectNonZeroExit) {
    var args = { command: command };
    if (workingDir) args.workingDirectory = workingDir;
    if (expectNonZeroExit) args.expectNonZeroExit = true;
    return execFn(args);
}

function fetchSyncBranchQuietly(execFn, workingDir, syncBranch, ref) {
    try {
        var cmd = 'git fetch --no-tags --depth 1 origin "+refs/heads/' + syncBranch + ':' + ref + '"';
        runInDir(execFn, cmd, workingDir, true);
        return true;
    } catch (eFetch) {
        return false;
    }
}

function unstageMemoryDir(execFn, workingDir, memoryDir) {
    try {
        runInDir(execFn, 'git restore --staged -- "' + memoryDir + '"', workingDir, true);
    } catch (eUnstage) {
        runInDir(execFn, 'git reset HEAD -- "' + memoryDir + '"', workingDir, true);
    }
}

function checkoutAndUnstageOverlay(execFn, workingDir, ref, cfg) {
    var treeCmd = 'git ls-tree --name-only "' + ref + '" -- "' + cfg.memoryDir + '"';
    var treeOut = String(runInDir(execFn, treeCmd, workingDir, true) || '').trim();
    if (!treeOut) {
        return { overlaid: false, reason: 'empty-memory-tree' };
    }
    runInDir(execFn, 'git checkout "' + ref + '" -- "' + cfg.memoryDir + '"', workingDir, false);
    unstageMemoryDir(execFn, workingDir, cfg.memoryDir);
    return { overlaid: true, syncBranch: cfg.syncBranch, memoryDir: cfg.memoryDir };
}

function overlayFromSyncBranch(execFn, workingDir, cfg) {
    if (!cfg || !cfg.enabled || cfg.knowledgeRepoDir) {
        return { overlaid: false, reason: 'disabled-or-external-repo' };
    }
    var ref = 'refs/remotes/origin/' + cfg.syncBranch;
    if (!fetchSyncBranchQuietly(execFn, workingDir, cfg.syncBranch, ref)) {
        return { overlaid: false, reason: 'no-remote-sync-branch' };
    }
    try {
        return checkoutAndUnstageOverlay(execFn, workingDir, ref, cfg);
    } catch (eOverlay) {
        return { overlaid: false, reason: 'overlay-failed: ' + String(eOverlay.message || eOverlay) };
    }
}

function checkMemoryMdViaTool(fileExistsFn, memMdPath) {
    if (typeof fileExistsFn !== 'function') return false;
    try {
        return !!fileExistsFn({ path: memMdPath });
    } catch (e) {
        return false;
    }
}

function hasMemoryStoreOnDisk(execFn, fileExistsFn, workingDir, agentMemoryPath) {
    var prefix = workingDir ? (workingDir + '/') : '';
    if (checkMemoryMdViaTool(fileExistsFn, prefix + agentMemoryPath + '/MEMORY.md')) {
        return true;
    }
    try {
        var cmd = 'test -d "' + agentMemoryPath + '/notes" -o -f "' + agentMemoryPath + '/MEMORY.md" && echo yes';
        var out = String(runInDir(execFn, cmd, workingDir, true) || '').trim();
        return out.indexOf('yes') !== -1;
    } catch (e2) {
        return false;
    }
}

function isUsableTagToken(t) {
    if (t.length < 3 || t.length > 32) return false;
    if (/^\d+$/.test(t)) return false;
    return !STOP_TOKENS[t];
}

function extractCandidateTags(contextHintText) {
    var raw = String(contextHintText || '').toLowerCase();
    if (!raw) return [];
    var seen = {};
    var out = [];
    var tokens = raw.split(/[^a-z0-9_-]+/);
    for (var i = 0; i < tokens.length && out.length < 8; i++) {
        var t = tokens[i].replace(/^[-_]+|[-_]+$/g, '');
        if (isUsableTagToken(t) && !seen[t]) {
            seen[t] = true;
            out.push(t);
        }
    }
    return out;
}

function hasAgentMemoryBinary(execFn, workingDir) {
    try {
        runInDir(execFn, 'command -v agent_memory', workingDir, true);
        return true;
    } catch (e) {
        return false;
    }
}

function hasIntersection(tags, roleTags) {
    for (var i = 0; i < roleTags.length; i++) {
        if (tags.indexOf(roleTags[i]) !== -1) return true;
    }
    return false;
}

function selectNestedRecord(r) {
    if (r.note) return r.note;
    if (r.answer) return r.answer;
    return r.question || r;
}

function unwrapMemoryRecord(item) {
    var r = item || {};
    var rec = selectNestedRecord(r);
    var rawText = rec.text || rec.content || r.text || '';
    return {
        tags: rec.tags || r.tags || [],
        text: String(rawText).replace(/\s+/g, ' ').trim()
    };
}

function formatMemoryRecordLine(item, roleTags) {
    var entry = unwrapMemoryRecord(item);
    if (!entry.text || !hasIntersection(entry.tags, roleTags)) return '';
    return '- `[' + entry.tags.join(', ') + ']` ' + entry.text.slice(0, 320);
}

function parseSearchTagsOutput(raw, roleTags) {
    var parsed = JSON.parse(raw);
    var items = Array.isArray(parsed) ? parsed : ((parsed && parsed.results) || []);
    var lines = [];
    for (var i = 0; i < items.length && lines.length < 12; i++) {
        var line = formatMemoryRecordLine(items[i], roleTags);
        if (line) lines.push(line);
    }
    return lines.join('\n');
}

function queryRoleTagHintsViaCli(execFn, workingDir, agentMemoryPath, leg, extraTags) {
    if (!hasAgentMemoryBinary(execFn, workingDir)) return '';
    var roleTags = ROLE_TAGS_BY_LEG[leg] || ROLE_TAGS_BY_LEG.dev;
    var queryTags = roleTags.concat(extraTags || []).join(',');
    try {
        var cmd = 'agent_memory search-tags -o "' + agentMemoryPath + '" -t "' + queryTags + '" --match-any --json';
        var raw = String(runInDir(execFn, cmd, workingDir, true) || '').trim();
        return raw ? parseSearchTagsOutput(raw, roleTags) : '';
    } catch (eSearch) {
        return '';
    }
}

function readConsolidatedOverview(fileReadFn, workingDir, agentMemoryPath) {
    if (typeof fileReadFn !== 'function') return '';
    var prefix = workingDir ? (workingDir + '/') : '';
    try {
        var raw = fileReadFn({ path: prefix + agentMemoryPath + '/MEMORY.md' });
        var text = raw ? String(raw).trim() : '';
        if (!text) return '';
        return text.length > 4000
            ? (text.slice(0, 4000) + '\n… (truncated; inspect `' + agentMemoryPath + '/MEMORY.md` for full index)')
            : text;
    } catch (e) {
        return '';
    }
}

function buildAppendixMarkdown(leg, agentMemoryPath, roleHints, overviewExcerpt) {
    var roleTags = (ROLE_TAGS_BY_LEG[leg] || ROLE_TAGS_BY_LEG.dev).join('`, `');
    var legBullet = leg === 'review'
        ? '- **Reviewer check:** verify touched subsystems against `review-watch` notes below (or query `agent_memory search-tags -o ' + agentMemoryPath + ' -t review-watch --match-any` if `agent_memory` is on `PATH`).'
        : '- **Developer / Rework TDD & self-check:** turn every matching `test-gap` / `test-must-cover` note for your touched area into an explicit unit/IT edge-case test up front, and verify all matching `dev-self-check` invariants before writing `outputs/response.md`.';
    var parts = [
        '## Project Self-Learning Memory (`' + agentMemoryPath + '`)',
        '',
        'This repository maintains a tag-indexed `flutter_agent_memory` store in `' + agentMemoryPath + '` containing distilled defect patterns, test gaps, and architecture invariants from prior PR cycles.',
        '',
        '- **Relevant role tags for this `' + leg + '` leg:** `' + roleTags + '` (plus concrete subsystem tags matching your touched files).',
        legBullet,
        '- **Do NOT `git add` `' + agentMemoryPath + '` onto your feature branch** — memory deltas are synced automatically onto the rolling memory branch after the leg.'
    ];
    if (roleHints) parts.push('', '### Matched Tagged Heuristics (`' + roleTags + '`)', '', roleHints);
    if (overviewExcerpt) parts.push('', '### Consolidated Memory Overview (`MEMORY.md` excerpt)', '', overviewExcerpt);
    return parts.join('\n') + '\n';
}

function deleteFileQuietly(fileDeleteFn, path) {
    if (typeof fileDeleteFn !== 'function') return;
    try { fileDeleteFn({ path: path }); } catch (e) {}
}

function writeAppendixFiles(fileWriteFn, appendixPath, inputFolder, markdown, hasContent) {
    if (typeof fileWriteFn !== 'function') return;
    try { fileWriteFn({ path: appendixPath, content: markdown }); } catch (e1) {}
    if (inputFolder && hasContent) {
        try { fileWriteFn({ path: inputFolder + '/memory_hints.md', content: markdown }); } catch (e2) {}
    }
}

function materializeAppendixForStore(o, cfg, appendixPath, overlaid) {
    var extraTags = extractCandidateTags(o.contextHintText || '');
    var roleHints = queryRoleTagHintsViaCli(o.exec, o.workingDir, cfg.agentMemoryPath, o.leg || 'dev', extraTags);
    var overview = readConsolidatedOverview(o.fileRead, o.workingDir, cfg.agentMemoryPath);
    var markdown = buildAppendixMarkdown(o.leg || 'dev', cfg.agentMemoryPath, roleHints, overview);
    writeAppendixFiles(o.fileWrite, appendixPath, o.inputFolder, markdown, !!(roleHints || overview));
    return {
        active: true,
        overlaid: overlaid,
        agentMemoryPath: cfg.agentMemoryPath,
        syncBranch: cfg.syncBranch,
        hasRoleHints: !!roleHints
    };
}

function overlayMemoryBranchAndPrepare(opts) {
    var o = opts || {};
    var cfg = resolveMemoryConfig(o.config, o.customParams);
    var appendixPath = (o.workingDir ? o.workingDir + '/' : '') + APPENDIX_RUNTIME_PATH;
    if (!cfg.enabled || typeof o.exec !== 'function') {
        deleteFileQuietly(o.fileDelete, appendixPath);
        return { active: false, overlaid: false };
    }
    var overlay = overlayFromSyncBranch(o.exec, o.workingDir || null, cfg);
    if (!hasMemoryStoreOnDisk(o.exec, o.fileExists, o.workingDir || null, cfg.agentMemoryPath)) {
        deleteFileQuietly(o.fileDelete, appendixPath);
        return { active: false, overlaid: overlay.overlaid, reason: 'no-memory-store' };
    }
    return materializeAppendixForStore(o, cfg, appendixPath, overlay.overlaid);
}

function resolveAmbientFileTools(execOverride) {
    var execFn = execOverride;
    if (!execFn && typeof cli_execute_command === 'function') {
        execFn = function (args) { return cli_execute_command(args); };
    }
    return {
        exec: execFn || null,
        fileWrite: typeof file_write === 'function' ? file_write : null,
        fileRead: typeof file_read === 'function' ? file_read : null,
        fileExists: typeof file_exists === 'function' ? file_exists : null,
        fileDelete: typeof file_delete === 'function' ? file_delete : null
    };
}

function prepareLegFromAmbientGlobals(leg, config, customParams, workingDir, inputFolder, hint, execOverride) {
    var tools = resolveAmbientFileTools(execOverride);
    if (!tools.exec) return { active: false, overlaid: false };
    try {
        return overlayMemoryBranchAndPrepare(Object.assign({
            leg: leg,
            config: config,
            customParams: customParams,
            workingDir: workingDir || null,
            inputFolder: inputFolder || null,
            contextHintText: hint ? String(hint).slice(0, 4000) : ''
        }, tools));
    } catch (e) {
        return { active: false, overlaid: false };
    }
}

function overlayKnowledgeWorkspaceQuietly(config, customParams, knowledgeDir) {
    if ((customParams && customParams.knowledgeRepoDir) || typeof cli_execute_command !== 'function') {
        return { overlaid: false };
    }
    var mergedCp = Object.assign({}, customParams || {}, { knowledgeDir: knowledgeDir });
    return overlayFromSyncBranch(
        function (args) { return cli_execute_command(args); },
        (config && config.workingDir) || null,
        resolveMemoryConfig(config, mergedCp)
    );
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        DEFAULT_MEMORY_DIR: DEFAULT_MEMORY_DIR,
        DEFAULT_SYNC_BRANCH: DEFAULT_SYNC_BRANCH,
        APPENDIX_RUNTIME_PATH: APPENDIX_RUNTIME_PATH,
        ROLE_TAGS_BY_LEG: ROLE_TAGS_BY_LEG,
        resolveMemoryConfig: resolveMemoryConfig,
        overlayFromSyncBranch: overlayFromSyncBranch,
        hasMemoryStoreOnDisk: hasMemoryStoreOnDisk,
        extractCandidateTags: extractCandidateTags,
        queryRoleTagHintsViaCli: queryRoleTagHintsViaCli,
        buildAppendixMarkdown: buildAppendixMarkdown,
        overlayMemoryBranchAndPrepare: overlayMemoryBranchAndPrepare,
        prepareLegFromAmbientGlobals: prepareLegFromAmbientGlobals,
        overlayKnowledgeWorkspaceQuietly: overlayKnowledgeWorkspaceQuietly
    };
}
