/**
 * Inter-leg branch delta marker & report for PR rework legs.
 *
 * Records the finalized post-action HEAD SHA inside the session state directory
 * (`.last-finalized-head.txt` alongside `.session-input-manifest.json` on the
 * `fa-sess/<anchor>` branch) after `developTicketAndCreatePR` or
 * `pushReworkChanges` finishes committing, squashing WIP auto-saves, syncing,
 * and pushing.
 *
 * At the start of the next `preCliReworkSetup` run, compares that finalized SHA
 * against the PR branch's current HEAD:
 *   - Equal (or no prior marker): nothing landed between legs -> no file written.
 *   - Advanced (silent base-branch refresh, golden-regen commit, guest push, or
 *     a previous interrupted run's WIP auto-saves): writes a concise
 *     `input/<ticket>/branch_changes_since_last_leg.md` report with the exact
 *     commit list and `--stat` summary, and exposes a compact markdown block for
 *     `session_delta.md`.
 *
 * Pure + GraalJS/Node dual-runtime compatible (`var`, plain functions, CC <= 5).
 */
'use strict';

var sessionDelta = require('./sessionDelta.js');
var wipSquash = require('./wipSquash.js');

var LAST_FINALIZED_HEAD_FILENAME = '.last-finalized-head.txt';
var BRANCH_CHANGES_FILENAME = 'branch_changes_since_last_leg.md';
var MAX_LOG_LINES = 30;
var MAX_STAT_CHARS = 4000;

function trimSlashes(value) {
    return String(value || '').replace(/\/+$/, '');
}


function execGitSafe(command, options) {
    if (options && typeof options.runCommand === 'function') {
        return String(options.runCommand(command) || '');
    }
    var args = { command: command };
    if (options && options.workingDir) args.workingDirectory = options.workingDir;
    return String(cli_execute_command(args) || '');
}

function cleanGitOutput(raw) {
    return String(raw || '')
        .replace(/^(Script started|Script done|COMMAND=|COMMAND_EXIT_CODE=).*$/gm, '')
        .trim();
}

function extractShaToken(raw) {
    var cleaned = cleanGitOutput(raw)
        .replace(/^(warning:|note:).*$/gm, '')
        .trim();
    return wipSquash.isValidGitSha(cleaned) ? cleaned : null;
}

function parseRepoFromPrUrl(prUrl) {
    var m = /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(String(prUrl || ''));
    return m ? m[1] : '';
}

function parseTargetRepoFromParams(customParams) {
    var tr = customParams && customParams.targetRepository;
    if (!tr || !tr.owner || !tr.repo) return '';
    return tr.owner + '/' + tr.repo;
}

function resolveRepoFromCtx(ctx) {
    if (!ctx) return '';
    return String(ctx.repo || parseRepoFromPrUrl(ctx.prUrl) || parseTargetRepoFromParams(ctx.customParams));
}

function resolveMarkerPath(ctx) {
    var normalized = Object.assign({}, ctx || {});
    if (!normalized.repo) {
        var derived = resolveRepoFromCtx(normalized);
        if (derived) normalized.repo = derived;
    }
    var dir = sessionDelta.resolveSessionStateDir(normalized);
    return trimSlashes(dir) + '/' + LAST_FINALIZED_HEAD_FILENAME;
}

/**
 * Reads the finalized HEAD SHA recorded by the previous leg's post-action, or
 * null when absent or invalid.
 */
function readLastFinalizedHead(ctx) {
    return extractShaToken(sessionDelta.readFileSafe(resolveMarkerPath(ctx), ctx));
}

/**
 * Resolves `HEAD` in the target repository when no explicit `headSha` was
 * supplied by the caller.
 */
function probeCurrentHeadSha(ctx) {
    if (ctx && wipSquash.isValidGitSha(ctx.headSha)) {
        return String(ctx.headSha).trim();
    }
    try {
        return extractShaToken(execGitSafe('git rev-parse HEAD', ctx));
    } catch (e) {
        return null;
    }
}

/**
 * Records the finalized post-action HEAD SHA into `<sessionDir>/.last-finalized-head.txt`.
 * Best-effort: returns `{ recorded: boolean, headSha: string|null, path: string }`.
 */
function recordFinalizedHead(ctx) {
    ctx = ctx || {};
    var sha = probeCurrentHeadSha(ctx);
    var path = resolveMarkerPath(ctx);
    if (!sha) return { recorded: false, headSha: null, path: path };
    var ok = sessionDelta.writeFileSafe(path, sha + '\n', ctx);
    return { recorded: Boolean(ok), headSha: sha, path: path };
}

function isAncestorCommit(ancestor, descendant, ctx) {
    try {
        execGitSafe('git merge-base --is-ancestor ' + ancestor + ' ' + descendant, ctx);
        return true;
    } catch (e) {
        return false;
    }
}

function collectRangeCommits(rangeSpec, ctx) {
    try {
        var raw = cleanGitOutput(execGitSafe('git log --oneline -n ' + MAX_LOG_LINES + ' ' + rangeSpec, ctx));
        return raw ? raw.split('\n').map(function (l) { return l.trim(); }).filter(Boolean) : [];
    } catch (e) {
        return [];
    }
}

function collectRangeDiffStat(fromSha, toSha, ctx) {
    try {
        var raw = cleanGitOutput(execGitSafe('git diff --stat ' + fromSha + '..' + toSha, ctx));
        if (raw.length <= MAX_STAT_CHARS) return raw;
        return raw.substring(0, MAX_STAT_CHARS) + '\n... (truncated)';
    } catch (e) {
        return '';
    }
}

/**
 * Inspects git changes between `lastSha` and `currentSha`. Returns null when
 * either SHA is missing/invalid or when `lastSha === currentSha` (nothing
 * changed since the last post-action).
 */
function inspectInterLegChanges(lastSha, currentSha, ctx) {
    if (!wipSquash.isValidGitSha(lastSha) || !wipSquash.isValidGitSha(currentSha)) {
        return null;
    }
    if (lastSha === currentSha) return null;
    var linear = isAncestorCommit(lastSha, currentSha, ctx);
    var rangeSpec = linear ? (lastSha + '..' + currentSha) : (lastSha + '...' + currentSha + ' --right-only');
    var commits = collectRangeCommits(rangeSpec, ctx);
    if (!linear && commits.length === 0) {
        commits = collectRangeCommits('-n 5 ' + currentSha, ctx);
    }
    return {
        fromSha: lastSha,
        toSha: currentSha,
        rewrittenHistory: !linear,
        commits: commits,
        diffStat: linear ? collectRangeDiffStat(lastSha, currentSha, ctx) : ''
    };
}

function shortSha(sha) {
    return String(sha || '').substring(0, 8);
}

/**
 * Renders the standalone `input/<ticket>/branch_changes_since_last_leg.md` file.
 */
function renderBranchChangesMd(report) {
    if (!report) return '';
    var modeNote = report.rewrittenHistory
        ? ' *(branch history was force-updated / rewritten between legs)*'
        : '';
    var lines = [
        '# Branch Changes Since Your Last Finalized Run',
        '',
        '- **Previous finalized HEAD**: `' + shortSha(report.fromSha) + '` (`' + report.fromSha + '`)',
        '- **Current setup HEAD**: `' + shortSha(report.toSha) + '` (`' + report.toSha + '`)' + modeNote,
        '',
        'The commits below landed on the PR branch AFTER your previous post-action finished (for example: base-branch sync, automated golden/format updates, or manual commits). Do NOT run `git log` to rediscover branch history — everything that changed between legs is listed here:',
        ''
    ];
    (report.commits || []).forEach(function (c) { lines.push('- `' + c + '`'); });
    if (report.diffStat) {
        lines.push('', '## Changed Files (`git diff --stat`)', '', '```text', report.diffStat, '```');
    }
    return lines.join('\n') + '\n';
}

/**
 * Writes `input/<ticket>/branch_changes_since_last_leg.md` ONLY when commits
 * landed after the previous leg's finalized HEAD. Call this BEFORE
 * `sessionDelta.prepareLegSessionDelta` so the file is indexed in `session_delta.md`.
 */
function prepareInterLegBranchChanges(ctx) {
    ctx = ctx || {};
    var folder = trimSlashes(ctx.inputFolder);
    if (!folder) return { changed: false, reason: 'missing-input-folder' };
    var lastSha = readLastFinalizedHead(ctx);
    if (!lastSha) return { changed: false, reason: 'no-prior-finalized-head' };
    var currentSha = probeCurrentHeadSha(ctx);
    if (!currentSha) return { changed: false, reason: 'missing-current-head' };
    var report = inspectInterLegChanges(lastSha, currentSha, ctx);
    if (!report) return { changed: false, reason: 'unchanged', headSha: currentSha };
    var markdown = renderBranchChangesMd(report);
    var outPath = folder + '/' + BRANCH_CHANGES_FILENAME;
    if (!sessionDelta.writeFileSafe(outPath, markdown, ctx)) {
        console.warn('interLegGitDelta: failed to write ' + outPath);
    }
    return {
        changed: true,
        fromSha: lastSha,
        toSha: currentSha,
        commits: report.commits,
        filePath: outPath,
        markdown: markdown
    };
}

/**
 * Setup-time orchestrator for `preCliReworkSetup`: probes the local post-merge
 * HEAD (falling back to `deltaCtx.headSha`), writes
 * `branch_changes_since_last_leg.md` when commits landed between legs, and
 * delegates to `sessionDelta.prepareLegSessionDelta` with the resolved HEAD.
 * Every sub-step is isolated so a failure never aborts rework setup.
 */
function resolveEffectiveReworkHead(deltaCtx) {
    var probed = probeCurrentHeadSha({ workingDir: deltaCtx.workingDir, runCommand: deltaCtx.runCommand });
    return probed || deltaCtx.headSha || null;
}

function runInterLegBranchStepSafely(ctxWithHead) {
    try {
        prepareInterLegBranchChanges(ctxWithHead);
    } catch (e) {
        console.warn('interLegGitDelta.prepareInterLegBranchChanges failed (non-fatal):', e);
    }
}

function runSessionDeltaStepSafely(ctxWithHead, sessionDeltaOverride) {
    var sd = sessionDeltaOverride || sessionDelta;
    try {
        if (sd && typeof sd.prepareLegSessionDelta === 'function') {
            sd.prepareLegSessionDelta(ctxWithHead);
        }
    } catch (e2) {
        console.warn('sessionDelta.prepareLegSessionDelta failed (non-fatal):', e2);
    }
}

function prepareReworkSessionAndGitDelta(deltaCtx, sessionDeltaOverride) {
    if (!deltaCtx) return;
    var ctxWithHead = Object.assign({}, deltaCtx, { headSha: resolveEffectiveReworkHead(deltaCtx) });
    runInterLegBranchStepSafely(ctxWithHead);
    runSessionDeltaStepSafely(ctxWithHead, sessionDeltaOverride);
}

module.exports = {
    LAST_FINALIZED_HEAD_FILENAME: LAST_FINALIZED_HEAD_FILENAME,
    BRANCH_CHANGES_FILENAME: BRANCH_CHANGES_FILENAME,
    cleanGitOutput: cleanGitOutput,
    resolveRepoFromCtx: resolveRepoFromCtx,
    resolveMarkerPath: resolveMarkerPath,
    readLastFinalizedHead: readLastFinalizedHead,
    probeCurrentHeadSha: probeCurrentHeadSha,
    recordFinalizedHead: recordFinalizedHead,
    isAncestorCommit: isAncestorCommit,
    collectRangeCommits: collectRangeCommits,
    collectRangeDiffStat: collectRangeDiffStat,
    inspectInterLegChanges: inspectInterLegChanges,
    renderBranchChangesMd: renderBranchChangesMd,
    prepareInterLegBranchChanges: prepareInterLegBranchChanges,
    prepareReworkSessionAndGitDelta: prepareReworkSessionAndGitDelta
};
