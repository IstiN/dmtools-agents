/**
 * Dynamic-Repository setup chaining (gh-823-safe shared helper)
 *
 * Each dmtools JS hook is a separate GraalJS invocation, so a
 * targetRepository resolved in preJSAction does NOT survive to
 * preCliJSAction.  The dynamic-repo agents therefore resolve the repo and run
 * the setup action inside ONE hook; this helper is that single call so the
 * development and story-test-automation wrappers do not duplicate it.
 *
 * Steps:
 *   1. resolveRepoFromTicket.action(params)  → params.customParams.targetRepository
 *   2. write the resolved workingDir to .dmtools-target-workingdir so CLI
 *      shell scripts (e.g. create_test_commit.sh) can find the dependency
 *      dir without re-implementing the [repo] parsing; skipped in dryRun,
 *      non-fatal on failure.
 *   3. run the supplied setup action with the resolved targetRepository.
 *
 * Returns false when the resolver aborts, otherwise the setup result.
 *
 * Strict mode (customParams.requireTargetRepo, see targetRepoMissing): the
 * resolver is fail-open — a ticket whose summary carries no [repo] tag
 * resolves nothing and the project DEFAULT repository is used. For an agent
 * whose whole purpose is to act on the ticket-named repository that fallback
 * silently targets the wrong repo, so action() returns { aborted:
 * 'noTargetRepo' } instead of running the setup. The wrapper decides what a
 * "stopped" leg looks like for its job type (see common/dynamicRepoNotify.js
 * to post the ticket comment).
 */

var resolveRepo = require('../resolveRepoFromTicket.js');
var branchSetup = require('./branchSetup.js');

function workingDirFromDynamicParams(params) {
    var customParams = (params.jobParams && params.jobParams.customParams) || params.customParams || {};
    var targetRepo = customParams.targetRepository || {};
    return targetRepo.workingDir || '';
}

function writeResolvedWorkingDirFile(params, caller) {
    if (branchSetup.isDryRunParams(params)) return;
    var workingDir = workingDirFromDynamicParams(params);
    if (!workingDir) return;
    try {
        file_write({ path: '.dmtools-target-workingdir', content: workingDir });
        console.log(caller + ': wrote workingDir to .dmtools-target-workingdir:', workingDir);
    } catch (e) {
        console.warn(caller + ': could not write .dmtools-target-workingdir (non-fatal):', e);
    }
}

/**
 * PR-anchored runs are keyed off the input folder `pr-<n>` (or jobParams
 * prNumber / pr) and carry no ticket to resolve a repository from; they are
 * bound to the repository the job runs in by design, so strict mode exempts them.
 */
function isPrAnchored(params) {
    var jp = (params && params.jobParams) || {};
    var folder = String((params && params.inputFolderPath) || '');
    var key = folder.split('/').pop();
    return /^pr-\d+$/.test(key) || !!(parseInt(jp.prNumber || jp.pr, 10));
}

/**
 * Strict-mode gate: true when requireTargetRepo is on and the resolver
 * published no target repo (no [repo] tag). Never trips for PR-anchored runs.
 */
function targetRepoMissing(params) {
    var customParams = (params.jobParams && params.jobParams.customParams) || params.customParams || {};
    if (!customParams.requireTargetRepo) return false;
    if (isPrAnchored(params)) return false;
    var targetRepo = customParams.targetRepository || {};
    return !targetRepo.repo;
}

function action(params, setupAction, caller) {
    var label = caller || 'dynamicRepoSetup';
    var resolved = resolveRepo.action(params);
    if (resolved === false) {
        console.warn(label + ': resolveRepoFromTicket returned false — aborting');
        return false;
    }
    if (targetRepoMissing(params)) {
        console.warn(label + ': requireTargetRepo is on and no target repository was resolved — aborting');
        return { aborted: 'noTargetRepo' };
    }
    writeResolvedWorkingDirFile(params, label);
    return setupAction(params);
}

if (typeof module !== 'undefined') {
    module.exports = {
        action: action,
        isPrAnchored: isPrAnchored,
        targetRepoMissing: targetRepoMissing
    };
}
