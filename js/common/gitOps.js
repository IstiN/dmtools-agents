/**
 * SCM-agnostic git operations for PR setup actions (GitHub & GitLab).
 */
const { GIT_CONFIG } = require('../config.js');
const prHelper = require('./pullRequest.js');
var gitStaging = require('./gitStaging.js');
var branchSetup = require('./branchSetup.js');
var prContextFiles = require('./prContextFiles.js');

function dirScopedCmd(workingDir) {
    var cmdOpts = workingDir ? { workingDirectory: workingDir } : {};
    return function(command, extraOpts) { return cli_execute_command(Object.assign({}, cmdOpts, extraOpts || {}, { command: command })); };
}

// Canonical copy (gh-823/gh-912): the warning:/note: line filter lives in
// common/pullRequest.js once — this delegate keeps every local call site.
function cleanCommandOutput(output) {
    return prHelper.cleanCommandOutput(output);
}

/** Best-effort upstream tracking setup (`origin/<branchName>`, gh-1523). */
function _ensureBranchUpstream(branchName, cmd) {
    branchSetup.ensureBranchUpstream(branchName, cmd);
}
// ignore:nesting — pre-existing deep nesting, grandfathered when the nesting gate was enabled; split instead of extending.
function _switchToBranch(branchName, cmd) {
    var localBranchExists = function() {
        return cleanCommandOutput(cmd('git branch --list "' + branchName + '"') || '').trim() !== '';
    };

    var targetedFetch = prHelper.buildTargetedOriginFetchCommand([branchName]);
    if (targetedFetch) cmd(targetedFetch);
    if (localBranchExists()) {
        cmd('git checkout ' + branchName);
        cmd('git reset --hard origin/' + branchName);
        _ensureBranchUpstream(branchName, cmd);
    } else {
        var remoteBranchExists = prHelper.remoteBranchExists(cmd, null, branchName);
        if (remoteBranchExists) {
            try {
                cmd(prHelper.buildOriginFetchCommand(branchName + ':' + branchName));
            } catch (e) {
                cmd(prHelper.buildOriginFetchCommand(branchName));
            }

            if (localBranchExists()) {
                cmd('git checkout ' + branchName);
            } else {
                try {
                    cmd('git checkout -b ' + branchName + ' origin/' + branchName);
                } catch (e) {
                    if (!localBranchExists()) {
                        throw e;
                    }
                    cmd('git checkout ' + branchName);
                }
            }
            _ensureBranchUpstream(branchName, cmd);
        } else {
            throw new Error('Branch not found locally or remotely: ' + branchName);
        }
    }
}

function _checkoutPullRef(branchName, cmd, pullRef) {
    console.log('Fork PR head: checking out ' + pullRef + ' as ' + branchName);
    cmd(prHelper.buildOriginFetchCommand(pullRef));
    cmd('git checkout -B ' + branchName + ' FETCH_HEAD');
}

function _switchOrPullRef(branchName, cmd, pullRef) {
    return pullRef ? _checkoutPullRef(branchName, cmd, pullRef) : _switchToBranch(branchName, cmd);
}

function nonFactoryKitDirtyLines(porcelain) {
    return cleanCommandOutput(porcelain || '')
        .split('\n')
        .filter(function (line) { return line.trim() && !/^(\?\?|A )\s+factory-kit(\/|$)/.test(line); })
        .join('\n').trim();
}

// Restore preflight stash on checkout error so edits are never stranded (gh-1413).
function _restorePreflightStashOnSwitchError(cmd, branchName, switchErr) {
    try {
        cmd('git stash pop');
    } catch (restoreErr) {
        var restoreMsg = restoreErr && restoreErr.message ? restoreErr.message : String(restoreErr);
        console.error('❌ Failed to restore preflight stash (preflight-checkout-' + branchName + ') after checkout failure:', restoreMsg);
        var switchMsg = switchErr && switchErr.message ? switchErr.message : String(switchErr);
        throw new Error(switchMsg + ' (also failed to restore preflight stash preflight-checkout-' + branchName + ': ' + restoreMsg + ')');
    }
    throw switchErr;
}

function _switchPRBranchOrRestoreStash(branchName, cmd, pullRef, stashed) {
    try {
        _switchOrPullRef(branchName, cmd, pullRef);
    } catch (switchErr) {
        if (stashed) _restorePreflightStashOnSwitchError(cmd, branchName, switchErr);
        throw switchErr;
    }
}

function _reapplyPreflightStash(cmd, branchName, stashed) {
    if (!stashed) return false;
    try {
        cmd('git stash pop');
        return false;
    } catch (popErr) {
        console.warn('⚠️ Reapplying local snapshot onto ' + branchName + ' produced conflicts — leaving conflict markers in place:', popErr);
        return true;
    }
}

function _configurePRCheckoutAuthor(cmd, gitConfig) {
    var author = branchSetup.resolveGitAuthor(gitConfig, GIT_CONFIG);
    cmd('git config user.name "' + author.authorName + '"');
    cmd('git config user.email "' + author.authorEmail + '"');
}

function checkoutPRBranch(branchName, workingDir, baseBranch, pullRef, gitConfig) {
    console.log('Checking out PR branch:', branchName);
    var cmd = dirScopedCmd(workingDir);
    _configurePRCheckoutAuthor(cmd, gitConfig);
    var dirty = nonFactoryKitDirtyLines(cmd('git status --porcelain'));
    var stashed = false;
    if (dirty) {
        console.log('Working tree has local changes — stashing before branch switch');
        cmd('git add -A -- ' + gitStaging.buildExclusionPathspecs(['factory-kit'], function (args) {
            return cmd(args.command, args);
        }));
        try {
            cmd('git stash push -u -m "preflight-checkout-' + branchName + '"');
            stashed = true;
        } catch (e) {
            console.warn('git stash push failed, proceeding without a safety snapshot:', e);
        }
    }
    _switchPRBranchOrRestoreStash(branchName, cmd, pullRef, stashed);
    var hadConflict = _reapplyPreflightStash(cmd, branchName, stashed);
    if (baseBranch) {
        prHelper.ensureRemoteBranchRef(cmd, workingDir, baseBranch);
        var current = cleanCommandOutput(cmd('git rev-parse --abbrev-ref HEAD') || '').trim();
        if (current === baseBranch) {
            console.warn('⚠️ Still on base branch "' + baseBranch + '" after checkout — recreating ' + branchName + ' from origin/' + baseBranch);
            cmd('git checkout -B ' + branchName + ' origin/' + baseBranch);
        }
    }

    console.log('✅ Checked out branch:', branchName, hadConflict ? '(with unresolved conflicts from local snapshot)' : '');
    return { branch: branchName, hadConflict: hadConflict };
}

function stripOriginPrefix(branchName) {
    return branchName.indexOf('origin/') === 0 ? branchName.slice('origin/'.length) : branchName;
}

function withOriginPrefix(branchName) {
    return branchName.indexOf('origin/') === 0 ? branchName : 'origin/' + branchName;
}

// Deepen only the base + head refs when shallow and no merge-base is local yet
// (never blanket `git fetch --unshallow`, which pulls all tags + LFS for 30m).
function _unshallowForMergeBase(cmd, workingDir, baseName, headBranch) {
    try {
        var isShallow = cleanCommandOutput(cmd('git rev-parse --is-shallow-repository') || 'false');
        if (isShallow.trim() !== 'true') {
            console.log('Repository is already complete (not shallow), skipping unshallow');
            return;
        }
        var run = function(c, wd) { return cmd(c, wd ? { workingDirectory: wd } : undefined); };
        if (!prHelper.branchHasMergeBase(run, workingDir, baseName, headBranch)) {
            prHelper.fetchAdditionalHistoryForMergeBase(run, workingDir, baseName, stripOriginPrefix(headBranch), headBranch);
            console.log('Deepened shallow repository for merge base detection');
        }
    } catch (e) {
        // ignore — already complete or deepen not supported
    }
}

// Returns cleaned capture + raw length for getPRDiff strategies.
function _runDiffCommand(cmd, command) {
    try {
        var raw = cmd(command) || '';
        return { ok: true, raw: raw, diff: cleanCommandOutput(raw) };
    } catch (e) {
        if (!e) throw e;
        return { ok: false, error: e.message || e };
    }
}

// First strategy: three-dot diff (shows only changes on headBranch since
// divergence). Returns the diff, or null (after the original warn) on failure.
function _tryThreeDotDiff(cmd, baseBranch, headBranch) {
    var result = _runDiffCommand(cmd, 'git diff ' + baseBranch + '...' + headBranch);
    if (result.ok) {
        console.log('Diff size:', result.raw.length, 'chars');
        return result.diff;
    }
    console.warn('Three-dot diff failed (likely no merge base), trying with origin/ prefix:', result.error);
    return null;
}

// Fallback: three-dot diff with an explicit origin/ prefix on the base branch.
function _tryOriginFallbackDiff(cmd, baseBranch, headBranch) {
    var result = _runDiffCommand(cmd, 'git diff ' + withOriginPrefix(baseBranch) + '...' + headBranch);
    if (result.ok) {
        console.log('Diff size (origin fallback):', result.raw.length, 'chars');
        return result.diff;
    }
    console.warn('Origin-prefix diff also failed, trying merge-base approach:', result.error);
    return null;
}

// Last resort: find the explicit merge-base commit and diff from there. An
// EMPTY merge-base silently falls through to the all-failed log (original
// behaviour — only command failures warn).
function _tryMergeBaseDiff(cmd, baseBranch, headBranch) {
    var probe = _runDiffCommand(cmd, 'git merge-base ' + withOriginPrefix(baseBranch) + ' ' + headBranch);
    if (!probe.ok) {
        console.warn('Merge-base diff also failed:', probe.error);
        return null;
    }
    var mergeBase = probe.diff;
    if (mergeBase && mergeBase.trim().length > 0) {
        var result = _runDiffCommand(cmd, 'git diff ' + mergeBase.trim() + '...' + headBranch);
        if (result.ok) {
            console.log('Diff size (merge-base fallback):', result.raw.length, 'chars');
            return result.diff;
        }
        console.warn('Merge-base diff also failed:', result.error);
    }
    return null;
}

function getPRDiff(baseBranch, headBranch, workingDir) {
    var cmd = dirScopedCmd(workingDir);
    try {
        console.log('Generating diff between', baseBranch, 'and', headBranch, workingDir ? '(in ' + workingDir + ')' : '');
        prHelper.ensureRemoteBranchRef(cmd, workingDir, stripOriginPrefix(baseBranch));
        _unshallowForMergeBase(cmd, workingDir, stripOriginPrefix(baseBranch), headBranch);
        var diff = _tryThreeDotDiff(cmd, baseBranch, headBranch);
        if (diff !== null) return diff;
        diff = _tryOriginFallbackDiff(cmd, baseBranch, headBranch);
        if (diff !== null) return diff;
        diff = _tryMergeBaseDiff(cmd, baseBranch, headBranch);
        if (diff !== null) return diff;
        console.error('All diff strategies failed for', baseBranch, '...', headBranch);
        return '';
    } catch (e) {
        console.error('Failed to get PR diff:', e);
        return '';
    }
}

// Hex SHA validation before diff-of-diff CLI invocation (gh-1404).
var DIFF_SHA_RE = /^[0-9a-fA-F]{7,40}$/;

function isDiffSha(value) {
    return DIFF_SHA_RE.test(String(value));
}
function getDiffBetweenCommits(fromSha, toSha, workingDir) {
    var cmd = dirScopedCmd(workingDir);
    try {
        if (!isDiffSha(fromSha) || !isDiffSha(toSha)) {
            console.warn('Diff-of-diff skipped — non-sha head value in verdict record:',
                JSON.stringify(String(fromSha)), '→', JSON.stringify(String(toSha)));
            return '';
        }
        console.log('Generating diff between commits', fromSha, 'and', toSha,
            workingDir ? '(in ' + workingDir + ')' : '');
        var result = _runDiffCommand(cmd, 'git diff ' + fromSha + ' ' + toSha);
        if (result.ok) {
            console.log('Diff-of-diff size:', result.raw.length, 'chars');
            return result.diff;
        }
        console.warn('Diff-of-diff failed (last reviewed head may be missing locally):', result.error);
        return '';
    } catch (e) {
        console.warn('Failed to get diff between commits:', e);
        return '';
    }
}

/** Detects merge conflicts between current branch and `origin/{baseBranch}`. */
function _commandExitCode(error) {
    var msg = error && error.message ? error.message : String(error);
    var m = String(msg).match(/COMMAND_EXIT_CODE=(\d+)/);
    return m ? parseInt(m[1], 10) : null;
}

// Deepen targeted base/head refs when shallow and merge-base is absent.
function _unshallowIfNeeded(cmd, workingDir, baseBranch) {
    try {
        var isShallow = cleanCommandOutput(cmd('git rev-parse --is-shallow-repository') || 'false');
        if (isShallow.trim() === 'true') {
            var run = function(c, wd) { return cmd(c, wd ? { workingDirectory: wd } : undefined); };
            var headBranch = cleanCommandOutput(cmd('git rev-parse --abbrev-ref HEAD') || '').trim();
            if (!prHelper.branchHasMergeBase(run, workingDir, baseBranch, 'HEAD')) {
                prHelper.fetchAdditionalHistoryForMergeBase(run, workingDir, baseBranch, headBranch, 'HEAD');
                console.log('Deepened shallow repository for merge base detection');
            }
        }
    } catch (e) {
        // ignore — already complete or deepen not supported
    }
}

// gh-802 AC3a: true only when the --no-commit merge staged base changes.
function _mergeStagedChanges(cmd) {
    try {
        cmd('git diff --cached --quiet HEAD', { expectNonZeroExit: true }); // exit 0 → nothing staged
        return false;
    } catch (eQuiet) {
        var quietExitCode = _commandExitCode(eQuiet);
        if (quietExitCode !== 1) {
            console.warn('git diff --cached --quiet failed (assuming staged):',
                eQuiet && eQuiet.message ? eQuiet.message : String(eQuiet));
        }
        return true;
    }
}

// Lines prefixed UU, AA, DD, AU, UA, DU, UD are conflict markers — map them
// to their file names, trimmed.
function _extractConflictFiles(statusRaw) {
    return String(statusRaw || '').split('\n').filter(function(line) {
        return /^(UU|AA|DD|AU|UA|DU|UD) /.test(line.trim());
    }).map(function(l) {
        return l.trim().substring(3).trim();
    });
}

function _buildMergeConflictsMarkdown(baseBranch, conflictFiles) {
    var md = '# ⚠️ Merge Conflicts — Resolve Before Rework\n\n';
    md += 'This branch has conflicts with `' + baseBranch + '`. ';
    md += conflictFiles.length + ' file(s) contain conflict markers:\n\n';
    conflictFiles.forEach(function(f) { md += '- `' + f + '`\n'; });
    md += '\n## Resolution Steps\n\n';
    md += '1. Open each conflicting file and resolve the `<<<<<<<` / `=======` / `>>>>>>>` markers — **preserve BOTH sides\' intentional additions** (especially newly added test entries in `run_all.json`, exports, hooks, and config entries that landed on `origin/' + baseBranch + '`)\n';
    md += '2. Stage each resolved file (`git add <file>`), run `git diff --check`, and inspect `git diff -U0 origin/' + baseBranch + '...HEAD -- <file>` to confirm zero upstream lines from `' + baseBranch + '` were accidentally deleted\n';
    md += '3. Once all conflicts are resolved and upstream additions preserved, proceed with fixes from `pr_discussions.md`\n\n';
    md += '**Do NOT run `git commit` or `git merge --abort`** — the commit and push are handled automatically.\n';
    return md;
}

function _writeMergeConflictsFile(inputFolder, baseBranch, conflictFiles) {
    file_write({ path: inputFolder + '/merge_conflicts.md', content: _buildMergeConflictsMarkdown(baseBranch, conflictFiles) });
    console.log('✅ Wrote merge_conflicts.md');
}

// Inspect short status for conflict markers; write merge_conflicts.md on real conflicts.
function _handleMergeError(cmd, inputFolder, baseBranch, mergeError) {
    try {
        var statusRaw = cleanCommandOutput(cmd('git status --short') || '');
        var conflictFiles = _extractConflictFiles(statusRaw);

        if (conflictFiles.length === 0) {
            // Not a conflict error — abort and move on
            try { cmd('git merge --abort'); } catch (e) {}
            console.warn('Merge failed (non-conflict reason):', mergeError.message || mergeError);
            return [];
        }

        console.warn('⚠️ Merge conflicts in ' + conflictFiles.length + ' file(s):', conflictFiles.join(', '));
        _writeMergeConflictsFile(inputFolder, baseBranch, conflictFiles);
        return conflictFiles;
    } catch (statusError) {
        console.warn('Could not determine merge state after conflict:', statusError);
        try { cmd('git merge --abort'); } catch (e) {}
        return [];
    }
}

// Conclude clean --no-commit base merge so MERGE_HEAD never stays open (gh-1424).
function _concludeCleanMergeIfStaged(cmd, stagedChanges) {
    if (!stagedChanges) return;
    try {
        cmd('git commit --no-edit');
    } catch (commitErr) {
        console.warn('Could not conclude clean base-branch merge:', commitErr.message || commitErr);
    }
}

function detectMergeConflicts(baseBranch, inputFolder, workingDir) {
    var cmd = dirScopedCmd(workingDir);
    try {
        console.log('Checking for merge conflicts with origin/' + baseBranch + (workingDir ? ' in ' + workingDir : '') + '...');
        prHelper.ensureRemoteBranchRef(cmd, workingDir, baseBranch);
        _unshallowIfNeeded(cmd, workingDir, baseBranch);
        cmd('git merge origin/' + baseBranch + ' --no-commit --no-ff');
        var stagedChanges = _mergeStagedChanges(cmd);
        console.log(stagedChanges
            ? 'No merge conflicts — base branch changes staged'
            : 'No merge conflicts — branch already up to date with origin/' + baseBranch);
        _concludeCleanMergeIfStaged(cmd, stagedChanges);
        return [];

    } catch (mergeError) {
        // git merge exits non-zero when there are unresolved conflicts
        return _handleMergeError(cmd, inputFolder, baseBranch, mergeError);
    }
}

module.exports = {
    cleanCommandOutput: cleanCommandOutput,
    checkoutPRBranch: checkoutPRBranch,
    _ensureBranchUpstream: _ensureBranchUpstream,
    getPRDiff: getPRDiff,
    getDiffBetweenCommits: getDiffBetweenCommits,
    detectMergeConflicts: detectMergeConflicts,
    trimLargeTextForInput: prContextFiles.trimLargeTextForInput,
    writeInputFile: prContextFiles.writeInputFile,
    writeDiscussionsRawJson: prContextFiles.writeDiscussionsRawJson,
    writePRContext: prContextFiles.writePRContext
};
