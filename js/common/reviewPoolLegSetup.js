/**
 * The reviewer-pool IN-JOB round setup for the pre-cli dispatcher
 * (preparePRForReview.js) — gh-1471.
 *
 * Split out of the dispatcher so each phase keeps its own (small) complexity
 * budget: the pool-resolution io, the hunks context, the specialist io and
 * the round execution are four functions here instead of one god function in
 * the dispatcher (whose module sits at the module-size top-level-function
 * limit). The dispatcher's module-scoped collaborators cross the boundary as
 * an explicit `deps` bag — read at CALL time, so the unit tests' mocked
 * globals keep working through the dispatcher adapter unchanged.
 */

var branchSetup = require('./branchSetup.js');
var reviewPoolModule = require('./reviewPool.js');
var reviewPoolInJob = require('./reviewPoolInJob.js');
var runAgentPath = require('./runAgentPath.js');
var MODULE_DIRNAME = typeof __dirname === 'string' ? __dirname : '';

/**
 * The pool-resolution io: file_list returns entry objects/JSON whose entry
 * values may be bare file names or ABSOLUTE paths depending on the runtime
 * (the dart dmtools bridge lists absolute, dm.ai#635 parity) — reviewPool's
 * entryNameOf normalizes both to the bare file name, so the dir-join below
 * resolves either shape. Read failures are null (no pool → no round).
 */
function poolResolveIoOf(deps, jp, params) {
    var packPrefix = runAgentPath.resolvePackPrefix(jp || params, MODULE_DIRNAME, '');
    return {
        readFile: function(path) {
            try { var r = deps.file_read({ path: path }); if (r !== null && r !== undefined) return r; } catch (e) {}
            if (packPrefix) { try { return deps.file_read({ path: packPrefix + path }); } catch (e2) {} }
            return null;
        },
        listFiles: function(dir) {
            function parseList(raw) {
                var parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
                return Array.isArray(parsed) ? parsed : (parsed && parsed.entries) ? parsed.entries : [];
            }
            try { var list = parseList(deps.file_list({ path: dir })); if (list.length > 0 || !packPrefix) return list; } catch (eList) { if (!packPrefix) return null; }
            try { return parseList(deps.file_list({ path: packPrefix + dir })); } catch (eList2) { return null; }
        }
    };
}

/**
 * The hunks context for the round: the diff-of-diff between the last
 * reviewed head and this one, as the `+++ b/` path list.
 */
function roundHunksOf(deps, ctx, prDetails, comments) {
    var heads = deps.resolveNewHunksContext(ctx, prDetails, comments);
    var hunks = heads ? deps.gitOps.getDiffBetweenCommits(heads.lastHead, heads.currentHead, ctx.config.workingDir) : null;
    var hunkPaths = [];
    if (hunks) {
        var matches = String(hunks).match(/^\+\+\+ b\/(.+)$/gm) || [];
        for (var m = 0; m < matches.length; m++) hunkPaths.push(matches[m].substring(6).trim());
    }
    return { hasNewHunks: !!hunks, newHunkPaths: hunkPaths };
}

/**
 * The in-job specialist io: the pre-cli sandbox spawns the leg sessions,
 * the prompts land in the ticket's input folder (the RETURN value is the
 * child-visible path), the candidates files resolve across the outputs/
 * and workingDir shapes.
 */
function inJobIoOf(deps, ctx) {
    return {
        executeCommand: function(command) {
            // The pre-cli sandbox exposes cli_execute_command (see
            // preCliTestAutomationSetup); `bash` is whitelisted by the
            // leg's CLI_ALLOWED_COMMANDS.
            deps.cli_execute_command({ command: command });
        },
        writeFile: function(path, content) {
            deps.gitOps.writeInputFile(path, content, 'pool specialist prompt');
            return path;
        },
        readFile: function(path) {
            var file = deps.outputFiles.readOutputFileDetailed(path, {
                ticketKey: ctx.ticketKey,
                workingDir: ctx.config && ctx.config.workingDir
            });
            return file && file.content ? file.content : null;
        },
        nowIso: function() { return new Date().toISOString(); }
    };
}

/** The in-job round outcome log — completed/unavailable lists, fail-open noted. */
function logInJobRoundOutcome(round) {
    if (round.completed.length === 0 && round.unavailable.length === 0) return;
    console.log('✅ Reviewer pool in-job round: completed [' + round.completed.join(', ') + ']' +
        (round.unavailable.length > 0 ? ', unavailable [' + round.unavailable.join(', ') + '] (fail-open)' : ''));
}

/** The round context: head sha + the hunks flags (the diff-of-diff paths). */
function firstCliCommandOf(ctx) {
    return runAgentPath.firstCommandString(runAgentPath.cliCommandsOf(ctx)) || undefined;
}

function roundContextOf(deps, ctx, prDetails, comments) {
    var hunks = roundHunksOf(deps, ctx, prDetails, comments);
    return {
        ticketKey: ctx.ticketKey,
        headSha: prDetails.head && prDetails.head.sha,
        runAgentScript: firstCliCommandOf(ctx),
        hasNewHunks: hunks.hasNewHunks,
        newHunkPaths: hunks.newHunkPaths,
        // The diff file the specialist prompt points at MUST exist on every
        // round (the review finding: the prompt rendered the hunks path
        // unconditionally, but pr_new_hunks.txt is materialized only on
        // re-reviews — a first round (no verdict record) never writes it,
        // leaving the specialist a file that is not there). First rounds
        // review the standard full PR diff instead.
        diffFile: hunks.hasNewHunks
            ? 'input/' + (ctx.ticketKey || '') + '/pr_new_hunks.txt'
            : 'input/' + (ctx.ticketKey || '') + '/pr_diff.txt'
    };
}

/** The comment list for the hunks step: the shared already-fetched list
 * wins; a direct call (the unit tests' shape) fetches its own. */
function roundCommentsOf(deps, ctx, prDetails, prComments) {
    return prComments === undefined
        ? deps.prCommentsForContextSteps(ctx.scm, prDetails.number) : prComments;
}

/** The pool for this run, or null (no pool config / an empty reviewer list —
 * the round is skipped and the plain single-reviewer floor applies). */
function resolvePoolOrNull(deps, ctx) {
    var jp = ctx.jp || ctx.params.jobParams || {};
    var pool = reviewPoolModule.resolvePool(poolResolveIoOf(deps, jp, ctx.params), ctx.config, jp, {});
    if (!pool || pool.reviewers.length === 0) return null;
    return pool;
}

/**
 * The dispatcher's gh-1471 step: resolve the pool, materialize the round
 * context (head, hunks) and execute the specialists IN-JOB. Returns
 * { round, roundCtx } or null (dry runs, no pool, operational failure —
 * the single-reviewer round is the fail-open floor). A pool CONFIG error
 * (the ReviewSkillValidationError family: unknown tuning names, unresolved
 * required gates, malformed skill files) is RE-THROWN — gh-1507 AC6: the
 * misconfiguration fails the leg at start, never a silent skip.
 */
function reviewerPoolRoundSetup(deps, ctx, prDetails, prComments) {
    if (ctx.dryRun || branchSetup.isDryRunParams(ctx.params)) return null;
    try {
        var pool = resolvePoolOrNull(deps, ctx);
        if (!pool) return null;
        var comments = roundCommentsOf(deps, ctx, prDetails, prComments);
        var roundCtx = roundContextOf(deps, ctx, prDetails, comments);
        var round = reviewPoolInJob.runSpecialists(inJobIoOf(deps, ctx), pool, roundCtx);
        logInJobRoundOutcome(round);
        return { round: round, roundCtx: roundCtx };
    } catch (e) {
        // gh-1507 (AC6): a pool CONFIG error is never a silent skip — the
        // misconfiguration must fail the leg at start (the reviewPool
        // doctrine "fail loud at config load"; the gh-1351 failure model
        // posts the message on the ticket). Operational failures (spawn /
        // transport / round context) stay fail-open: the single-reviewer
        // round remains the floor.
        if (reviewPoolModule.isReviewSkillError(e)) throw e;
        console.warn('reviewer pool round setup failed (non-fatal, single-reviewer round):', e.message || e);
        return null;
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        reviewerPoolRoundSetup: reviewerPoolRoundSetup,
        poolResolveIoOf: poolResolveIoOf,
        roundHunksOf: roundHunksOf,
        inJobIoOf: inJobIoOf,
        roundContextOf: roundContextOf,
        logInJobRoundOutcome: logInJobRoundOutcome
    };
}
