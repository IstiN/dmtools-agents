/**
 * Unit tests for js/timerAutoCommitAndSave.js
 *
 * Tests the timer action that auto-commits and saves session artefacts.
 * Mocks releaseArtefacts.js (uploadRawFile) and configLoader.js
 * (loadProjectConfig, for scm.provider resolution) so no real MCP tools
 * or filesystem config discovery are needed.
 *
 * Uses: loadModule(), makeRequire(), assert, test(), suite()
 */

var gitStagingModule = loadModule('js/common/gitStaging.js');

// ── gh-1230 CRAP: releaseArtefacts/config mock helpers (characterized at EOF) ─

// gh-1230 rework: the tag/name/repository rules are shared with
// test_restoreFromReleases.js via one fixture module — the verbatim
// duplicates lived in both files and had to be edited in lockstep.
// Only the upload-specific recording helper stays file-local.
var releaseArtefactFixtures = loadModule('js/unit-tests/_fixtures/releaseArtefactsMock.js', makeRequire({}, {}), {});
var artefactBuildTag = releaseArtefactFixtures.artefactBuildTag;
var artefactBuildReleaseName = releaseArtefactFixtures.artefactBuildReleaseName;
var artefactResolveRepository = releaseArtefactFixtures.artefactResolveRepository;

function recordingUploadRawFile(uploadRawFileCalls, opts) {
    return function(owner, repo, ticketKey, releaseConfig, filePath, assetName, providerName) {
        uploadRawFileCalls.push({
            owner: owner, repo: repo, ticketKey: ticketKey, releaseConfig: releaseConfig,
            filePath: filePath, assetName: assetName, providerName: providerName
        });
        if (opts.uploadRawFileImpl) return opts.uploadRawFileImpl(arguments);
        return { success: true, releaseUrl: 'https://example.com/releases/1', assetUrl: 'https://example.com/asset', error: null };
    };
}

function timerConfigLoader(opts) {
    return {
        loadProjectConfig: function(params) {
            var cfg = { scm: { provider: opts.scmProvider || 'github' } };
            if (opts.formats) cfg.formats = opts.formats;
            if (opts.git) cfg.git = opts.git;
            if (opts.configThrows) throw new Error('config unreadable');
            return cfg;
        },
        // the real implementation (the template is resolved through it)
        formatTemplate: function(t, v) { return configLoaderModule.formatTemplate(t, v); }
    };
}

/**
 * Default `file_read`/`file_exists` mocks for the gh-1619 dynamic-repo marker:
 * by default the marker is ABSENT (null) so tests stay hermetic — the real repo
 * root carries a live `.dmtools-target-workingdir` left by the leg's own
 * pre-CLI setup, and reading it here would couple unit tests to the runner's
 * workspace state.
 * `opts.marker` opts a test into a marker file with that content;
 * `opts.markerUnreadable` makes the marker PRESENT but unreadable (file_exists
 * true, file_read throws) — the review-rework fail-safe case.
 */
function markerFileReadMock(opts) {
    return function (args) {
        var p = String((args && args.path) || '');
        if (p === '.dmtools-target-workingdir') {
            if (opts.markerUnreadable) throw new Error('EACCES: permission denied, open');
            return opts.marker || null;
        }
        return null;
    };
}

function markerFileExistsMock(opts) {
    return function (args) {
        var p = String((args && args.path) || '');
        if (p === '.dmtools-target-workingdir') {
            return !!(opts.marker !== undefined || opts.markerUnreadable);
        }
        return false;
    };
}

function loadTimer(mocks, opts) {
    opts = opts || {};
    mocks = mocks || {};
    if (!mocks.file_read) mocks.file_read = markerFileReadMock(opts);
    if (!mocks.file_exists) mocks.file_exists = markerFileExistsMock(opts);
    var uploadRawFileCalls = [];
    var releaseArtefactsMock = {
        buildTag: artefactBuildTag,
        buildReleaseName: artefactBuildReleaseName,
        resolveArtefactRepository: artefactResolveRepository,
        uploadRawFile: recordingUploadRawFile(uploadRawFileCalls, opts)
    };

    var configLoaderMock = timerConfigLoader(opts);

    var requireFn = makeRequire({
        './common/releaseArtefacts.js': releaseArtefactsMock,
        './common/gitStaging.js': gitStagingModule,
        './common/mergeState.js': loadModule('js/common/mergeState.js'),
        // Real PR helper (gh-912): timerAutoCommitAndSave delegates
        // cleanCommandOutput to it — canonical implementation required.
        './common/pullRequest.js': loadModule('js/common/pullRequest.js',
            makeRequire({ './mergeState.js': loadModule('js/common/mergeState.js') })),
        './configLoader.js': configLoaderMock
    });

    var mod = loadModule(
        'js/timerAutoCommitAndSave.js',
        requireFn,
        mocks || {}
    );
    mod._uploadRawFileCalls = uploadRawFileCalls;
    return mod;
}

// ── autoCommitAndPush ────────────────────────────────────────────────────────

suite('timerAutoCommitAndSave — autoCommitAndPush', function() {

    test('falls back to the job directory when targetRepository.workingDir is missing', function() {
        var cliCalls = [];
        var m = loadTimer({
            cli_execute_command: function(args) {
                cliCalls.push(args.command);
                if (args.command.indexOf('git status') !== -1) return ''; // clean tree
                return '';
            }
        });
        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: { customParams: {}, metadata: { contextId: 'sf_story_development' } },
            currentCliOutput: ''
        });
        // The timer must NOT silently no-op: it probes the job directory
        // (crash-safety contract — a missing config used to disable the
        // timer and kill-timeout runs lost the workspace).
        assert.ok(cliCalls.some(function(c) { return c.indexOf('git status') !== -1; }),
            'must probe the fallback job directory for changes');
    });

    test('does not commit when git status is clean', function() {
        var cliCalls = [];
        var m = loadTimer({
            cli_execute_command: function(args) {
                cliCalls.push(args.command);
                // gh-761 probe: no MERGE_HEAD — cli_execute_command throws on
                // the non-zero exit, simulated below by the probe branch.
                if (args.command.indexOf('git rev-parse --quiet --verify MERGE_HEAD') !== -1) {
                    throw new Error('Command execution failed (exit code 1)');
                }
                if (args.command.indexOf('git status') !== -1) return '';
                return '';
            }
        });
        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: {
                customParams: {
                    targetRepository: { workingDir: '/some/dir' }
                },
                metadata: { contextId: 'sf_story_development' }
            },
            currentCliOutput: ''
        });
        // MERGE_HEAD probe first, then the dirty-tree probe — nothing else.
        assert.equal(cliCalls.length, 2);
        assert.contains(cliCalls[0], 'git rev-parse --quiet --verify MERGE_HEAD');
        assert.contains(cliCalls[1], 'git status');
    });

    test('gh-761: skips the auto-commit while MERGE_HEAD exists — a mid-merge add/commit would finalize the conflicted merge', function() {
        // Live sequence (fa PR #1311, branch ai/gh-1308): WIP auto-saves every
        // 5 minutes while a conflicted merge of the base branch sits
        // unconcluded in the tree (MERGE_HEAD present). A blind
        // `git add -A && git commit` stages the unmerged paths — conflict
        // markers and all — and finalizes the merge as a 'WIP auto-save'
        // commit pushed to origin: silent branch corruption. The tick must
        // probe MERGE_HEAD BEFORE the dirty-tree probe (a mid-merge status is
        // always dirty) and refuse to touch the tree.
        var cliCalls = [];
        var m = loadTimer({
            cli_execute_command: function(args) {
                cliCalls.push(args.command);
                if (args.command.indexOf('git rev-parse --quiet --verify MERGE_HEAD') !== -1) {
                    return '9a7e2aecommitsha\n'; // merge in progress
                }
                if (args.command.indexOf('git status') !== -1) return 'UU lib/app.dart\nAA lib/other.dart\n';
                return '';
            }
        });
        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: {
                customParams: {
                    targetRepository: { workingDir: '/some/dir' }
                },
                metadata: { contextId: 'sf_story_development' }
            },
            currentCliOutput: ''
        });

        assert.ok(cliCalls.some(function(c) {
            return c.indexOf('git rev-parse --quiet --verify MERGE_HEAD') !== -1;
        }), 'must probe MERGE_HEAD every tick');
        assert.equal(cliCalls.filter(function(c) { return c.indexOf('git add') === 0; }).length, 0,
            'must never stage anything during a merge — add would resolve the unmerged paths');
        assert.equal(cliCalls.filter(function(c) { return c.indexOf('git commit') === 0; }).length, 0,
            'must never commit during a merge — commit would finalize it');
        assert.equal(cliCalls.filter(function(c) { return c.indexOf('git push') === 0; }).length, 0,
            'must never push during a merge');
        assert.equal(cliCalls.filter(function(c) { return c.indexOf('git ls-files -- ') === 0; }).length, 0,
            'untrack cleanup must not run either');
        var probeAt = cliCalls.map(function(c) { return c.indexOf('git rev-parse --quiet --verify MERGE_HEAD') !== -1; }).indexOf(true);
        var statusAt = cliCalls.map(function(c) { return c.indexOf('git status') !== -1; }).indexOf(true);
        assert.ok(statusAt === -1 || probeAt < statusAt,
            'MERGE_HEAD probe must come BEFORE the dirty-tree probe (mid-merge status is always dirty)');
    });

    test('gh-761: resumes normal auto-saving once the merge concludes (MERGE_HEAD gone)', function() {
        var cliCalls = [];
        var m = loadTimer({
            cli_execute_command: function(args) {
                cliCalls.push(args.command);
                if (args.command.indexOf('git rev-parse --quiet --verify MERGE_HEAD') !== -1) {
                    throw new Error('Command execution failed (exit code 1)'); // no MERGE_HEAD
                }
                if (args.command.indexOf('git check-ignore') === 0) {
                    throw new Error('Command execution failed (exit code 1)');
                }
                if (args.command.indexOf('git status') !== -1) return 'M fixed.js\n';
                return '';
            }
        });
        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: {
                customParams: {
                    targetRepository: { workingDir: '/some/dir' }
                },
                metadata: { contextId: 'sf_story_development' }
            },
            currentCliOutput: ''
        });
        assert.ok(cliCalls.filter(function(c) { return c.indexOf('git commit') === 0; }).length >= 1,
            'after the merge concludes the WIP save must flow again');
        assert.ok(cliCalls.some(function(c) { return c.indexOf('git push') === 0; }), 'push resumes too');
    });

    test('gh-1424: MERGE_HEAD present without unmerged paths (clean unconcluded merge) allows auto-save to run', function() {
        var cliCalls = [];
        var m = loadTimer({
            cli_execute_command: function(args) {
                cliCalls.push(args.command);
                if (args.command.indexOf('git rev-parse --quiet --verify MERGE_HEAD') !== -1) {
                    return '9a7e2aecommitsha\n'; // MERGE_HEAD present
                }
                if (args.command.indexOf('git diff --name-only --diff-filter=U') !== -1) {
                    return ''; // no unmerged paths
                }
                if (args.command.indexOf('git check-ignore') === 0) {
                    throw new Error('Command execution failed (exit code 1)');
                }
                if (args.command.indexOf('git status') !== -1) return 'M edited_by_agent.js\n';
                return '';
            }
        });
        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: {
                customParams: {
                    targetRepository: { workingDir: '/some/dir' }
                },
                metadata: { contextId: 'sf_story_development' }
            },
            currentCliOutput: ''
        });
        assert.ok(cliCalls.some(function(c) { return c.indexOf('git diff --name-only --diff-filter=U') !== -1; }),
            'must check for unmerged paths when MERGE_HEAD exists');
        assert.ok(cliCalls.some(function(c) { return c.indexOf('git commit') === 0; }),
            'a clean merge without unmerged paths must not block timer auto-save');
        assert.ok(cliCalls.some(function(c) { return c.indexOf('git push') === 0; }),
            'timer push must proceed after committing');
    });

    test('gh-761: a skipped auto-commit still uploads the session artefact — crash-safety is git-independent', function() {
        var fileWriteCalls = [];
        var m = loadTimer({
            cli_execute_command: function(args) {
                if (args.command.indexOf('git rev-parse --quiet --verify MERGE_HEAD') !== -1) {
                    return '9a7e2aecommitsha\n'; // merge in progress
                }
                if (args.command.indexOf('git status') !== -1) return 'UU lib/app.dart\n';
                return '';
            },
            file_write: function(args) { fileWriteCalls.push(args); },
            file_delete: function() {}
        });
        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: {
                customParams: {
                    targetRepository: { workingDir: '/some/dir' },
                    artefactRepository: { owner: 'Org', repo: 'repo' }
                },
                metadata: { contextId: 'sf_story_development' }
            },
            currentCliOutput: 'partial agent output while resolving conflicts'
        });
        assert.equal(m._uploadRawFileCalls.length, 1,
            'session log snapshot must still upload while the merge is unconcluded');
        assert.ok(fileWriteCalls.length >= 1, 'snapshot file written before upload');
    });

    test('commits and pushes when there are changes', function() {
        var cliCalls = [];
        var m = loadTimer({
            cli_execute_command: function(args) {
                cliCalls.push(args.command);
                // gh-683 probe: simulate a repo that does NOT ignore the
                // runtime paths — check-ignore exits 1 → exclusion kept.
                if (args.command.indexOf('git check-ignore') === 0) {
                    throw new Error('Command execution failed (exit code 1)');
                }
                if (args.command.indexOf('git status') !== -1) return 'M file.txt\n';
                return '';
            }
        });
        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: {
                customParams: {
                    targetRepository: { workingDir: '/some/dir' }
                },
                metadata: { contextId: 'sf_story_development' }
            },
            currentCliOutput: ''
        });
        assert.ok(cliCalls.length >= 4, 'should call status, add, commit, push');
        var untrack = cliCalls.filter(function(c) { return c.indexOf('git ls-files -- ') === 0; })[0];
        assert.ok(untrack, 'untrack-cleanup command present');
        assert.contains(untrack, '.dmtools/copilot-sessions');
        var addCall = cliCalls.filter(function(c) { return c.indexOf('git add -A') === 0; })[0];
        assert.ok(addCall, 'staging command present');
        var commitCall = cliCalls.filter(function(c) { return c.indexOf('git commit') === 0; })[0];
        assert.ok(commitCall, 'commit command present');
        assert.contains(commitCall, 'PROJ-123');
        assert.ok(cliCalls.some(function(c) { return c.indexOf('git push') === 0; }), 'push command present');
    });

    test('gh-1501: amends in-place and force-with-lease pushes when HEAD is already a WIP auto-save commit', function() {
        var cliCalls = [];
        var m = loadTimer({
            cli_execute_command: function(args) {
                cliCalls.push(args.command);
                if (args.command.indexOf('git check-ignore') === 0) {
                    throw new Error('Command execution failed (exit code 1)');
                }
                if (args.command.indexOf('git status') !== -1) return 'M file.txt\n';
                if (args.command === 'git log -1 --no-merges --format=%s HEAD') {
                    return 'PROJ-123 WIP auto-save 2026-11-15T15-55-00\n';
                }
                return '';
            }
        });
        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: {
                customParams: {
                    targetRepository: { workingDir: '/some/dir' }
                },
                metadata: { contextId: 'sf_story_development' }
            },
            currentCliOutput: ''
        });
        var commitCall = cliCalls.filter(function(c) { return c.indexOf('git commit') === 0; })[0];
        assert.ok(commitCall && commitCall.indexOf('git commit --amend -m ') === 0,
            'must amend existing WIP auto-save commit instead of stacking a new one: ' + commitCall);
        assert.ok(cliCalls.indexOf('git push --force-with-lease origin HEAD') !== -1,
            'amended WIP auto-save must push with --force-with-lease origin HEAD');
    });

    test('gh-1523: does NOT amend HEAD WIP auto-save commit when it is already on remote (creates a new commit and pushes normally)', function() {
        var cliCalls = [];
        var m = loadTimer({
            cli_execute_command: function(args) {
                cliCalls.push(args.command);
                if (args.command.indexOf('git check-ignore') === 0) {
                    throw new Error('Command execution failed (exit code 1)');
                }
                if (args.command.indexOf('git status') !== -1) return 'M file.txt\n';
                if (args.command === 'git log -1 --no-merges --format=%s HEAD') {
                    return 'PROJ-123 WIP auto-save 2026-11-18T19-52-18\n';
                }
                if (args.command === 'git branch -r --contains HEAD') {
                    return '  origin/bugfix/2069918\n';
                }
                return '';
            }
        });
        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: {
                customParams: {
                    targetRepository: { workingDir: '/some/dir' }
                },
                metadata: { contextId: 'sf_bug_rework' }
            },
            currentCliOutput: ''
        });
        var commitCall = cliCalls.filter(function(c) { return c.indexOf('git commit') === 0; })[0];
        assert.ok(commitCall && commitCall.indexOf('git commit -m ') === 0,
            'must create a new commit instead of amending an already-pushed WIP commit: ' + commitCall);
        assert.ok(cliCalls.indexOf('git push origin HEAD') !== -1,
            'new WIP auto-save commit must push normally with git push origin HEAD');
        assert.equal(cliCalls.some(function(c) { return c.indexOf('--force-with-lease') !== -1; }), false,
            'must not force-push when HEAD was not amended');
    });

    test('never stages machine-local .dmtools runtime logs — credential-helper.log leaked onto ai/gh-628 (gh-628)', function() {
        // Live 2026-10-03 (ai/gh-628 dev legs): the machine's runtime files
        // live INSIDE the committed .dmtools/ directory (config.js,
        // runners/), so the directory itself cannot be ignored — and the
        // timer's `git add -A` swept .dmtools/credential-helper.log (the
        // credential-helper's serving trace) into three WIP commits. The
        // add pathspec must exclude the runtime logs the same way it
        // excludes copilot-sessions, and the rm cleanup must untrack
        // already-poisoned branches.
        var cliCalls = [];
        var m = loadTimer({
            cli_execute_command: function(args) {
                cliCalls.push(args.command);
                // gh-683 probe: not-ignored repo — check-ignore exits 1 →
                // the exclusion pathspecs below must all be present.
                if (args.command.indexOf('git check-ignore') === 0) {
                    throw new Error('Command execution failed (exit code 1)');
                }
                if (args.command.indexOf('git status') !== -1) return 'M file.txt\n';
                return '';
            }
        });
        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: {
                customParams: {
                    targetRepository: { workingDir: '/some/dir' }
                },
                metadata: { contextId: 'sf_story_development' }
            },
            currentCliOutput: ''
        });
        var rmCalls = cliCalls.filter(function(c) { return c.indexOf('git ls-files -- ') === 0; });
        assert.equal(rmCalls.length, 1, 'exactly one untrack-cleanup command');
        assert.contains(rmCalls[0], '.dmtools/credential-helper.log',
            'already-tracked credential-helper.log is untracked (poisoned-branch self-heal)');
        assert.contains(rmCalls[0], '.dmtools/fa-sessions',
            'session store untracked too — untrack list must not drift from staging exclusions (gh-628)');
        assert.contains(rmCalls[0], '.dmtools/fa-trace.log', 'fa runtime trace untracked');
        var addCall = cliCalls.filter(function(c) { return c.indexOf('git add -A') === 0; })[0];
        assert.ok(addCall, 'staging command present');
        assert.contains(addCall, ':!.dmtools/credential-helper.log',
            'credential-serving trace never staged');
        assert.contains(addCall, ':!.dmtools/fa-trace.log', 'fa trace log never staged');
        assert.contains(addCall, ':!.dmtools/run-output.txt', 'fa run output never staged');
        assert.contains(addCall, ':!.dmtools/stall-capture.log', 'stall capture never staged');
        assert.contains(addCall, ':!.dmtools/fa-sessions', 'session store never staged');
        assert.contains(addCall, ':!.dmtools-session-output.log',
            'the timer\'s own CLI-stdout snapshot (crash-leftover) never staged');
    });

    test('gh-683: a repo that IGNORES the runtime paths gets no runtime pathspec — git add guard cannot fire', function() {
        // Live fa run 37153405587 (fa gh-1206, 2026-10-03): the timer's
        // `git add -A` died with exit 1 — "The following paths are ignored
        // by one of your .gitignore files: .dmtools/credential-helper.log
        // .dmtools/fa-sessions .dmtools/fa-trace.log .dmtools/run-output.txt
        // .dmtools/stall-capture.log — hint: Use -f if you really want to
        // add them". git add runs its ignored-pathspec guard on `:!`
        // EXCLUSION pathspecs too: naming an existing ignored-untracked
        // path fails the whole add. In such a repo the probe
        // (check-ignore exit 0, no throw) drops every runtime exclusion —
        // gitignore alone keeps the artifacts out — and only the
        // factory-kit specs (never ignored) remain.
        var cliCalls = [];
        var m = loadTimer({
            cli_execute_command: function(args) {
                cliCalls.push(args.command);
                if (args.command.indexOf('git status') !== -1) return 'M file.txt\n';
                if (args.command.indexOf('git check-ignore') === 0) {
                    if (args.command.indexOf('factory-kit') !== -1) {
                        // the nested machine-infra repo is NOT gitignored
                        throw new Error('Command execution failed (exit code 1)');
                    }
                    return ''; // runtime artifacts ignored → exclusions dropped
                }
                return '';
            }
        });
        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: {
                customParams: {
                    targetRepository: { workingDir: '/some/dir' }
                },
                metadata: { contextId: 'sf_story_development' }
            },
            currentCliOutput: ''
        });
        var addCall = cliCalls.filter(function(c) { return c.indexOf('git add -A') === 0; })[0];
        assert.ok(addCall, 'staging command present');
        assert.contains(addCall, ':!factory-kit', 'factory-kit exclusion stays (never ignored)');
        ['credential-helper.log', 'fa-trace.log', 'run-output.txt', 'stall-capture.log',
         'fa-sessions', 'copilot-sessions', '.dmtools-session-output.log'].forEach(function (p) {
            assert.notContains(addCall, ':!.' + (p.indexOf('.dmtools-session') === 0 ? p : 'dmtools/' + p),
                'ignored path ' + p + ' must not be named in the pathspec (guard)');
        });
    });

    test('gh-1164: factory-kit ignored+materialized — the add names NOTHING ignored, the WIP commit lands (red→green repro)', function() {
        // Live fa gh-1164 (runs 37153882406 + 37220167230, 2026-10-03/04): a
        // dev agent did real work live while this timer's `git add -A`
        // FAILED every 5 minutes for 40+ minutes — exit 1, "The following
        // paths are ignored by one of your .gitignore files" — the work was
        // never committed and died with the runner. Scratch-repo repro (git
        // 2.50.1) pinned the trip wire: the STATIC
        // `":!factory-kit" ":!factory-kit/**"` appended after the
        // probe-filtered specs — the guard fires on any literal pathspec
        // (exclusions included) naming an existing gitignored-untracked
        // path, and the runner workspace has exactly that when factory-kit
        // is materialized AND gitignored. This mock re-enacts the guard
        // faithfully: the add throws whenever its command line names a path
        // check-ignore reported as ignored.
        var cliCalls = [];
        var ignoredPaths = ['.dmtools/copilot-sessions', '.dmtools/credential-helper.log',
            '.dmtools/fa-trace.log', '.dmtools/run-output.txt', '.dmtools/stall-capture.log',
            '.dmtools/fa-sessions', '.dmtools-session-output.log', 'factory-kit'];
        var m = loadTimer({
            cli_execute_command: function(args) {
                cliCalls.push(args.command);
                if (args.command.indexOf('git status') !== -1) return 'M feature.js\n';
                if (args.command.indexOf('git check-ignore') === 0) {
                    return ''; // every candidate (incl. factory-kit) is gitignored here
                }
                if (args.command.indexOf('git add -A') === 0) {
                    // git add's ignored-pathspec guard, faithfully:
                    for (var i = 0; i < ignoredPaths.length; i++) {
                        if (args.command.indexOf(':!' + ignoredPaths[i]) !== -1) {
                            throw new Error('Command execution failed (exit code 1): ' +
                                'The following paths are ignored by one of your .gitignore files:\n' +
                                ignoredPaths[i] + '\nhint: Use -f if you really want to add them.');
                        }
                    }
                    return '';
                }
                return '';
            }
        });
        m.action({
            ticket: { key: 'GH-1164' },
            jobParams: {
                customParams: {
                    targetRepository: { workingDir: '/some/dir' }
                },
                metadata: { contextId: 'sf_story_development' }
            },
            currentCliOutput: ''
        });
        var addCall = cliCalls.filter(function(c) { return c.indexOf('git add -A') === 0; })[0];
        assert.ok(addCall, 'staging command present');
        ignoredPaths.forEach(function (p) {
            assert.notContains(addCall, ':!' + p,
                'ignored path ' + p + ' must never be named — the guard trips on it (gh-1164)');
        });
        var commitCall = cliCalls.filter(function(c) { return c.indexOf('git commit') === 0; })[0];
        assert.ok(commitCall, 'the WIP auto-save commit MUST land — the guard can no longer starve it');
        assert.contains(commitCall, 'GH-1164');
        assert.ok(cliCalls.some(function(c) { return c.indexOf('git push') === 0; }),
            'and the push runs — work survives a runner death');
    });

    test('refuses to commit/push when HEAD is on baseBranch', function() {
        var cliCalls = [];
        var m = loadTimer({
            cli_execute_command: function(args) {
                cliCalls.push(args.command);
                if (args.command.indexOf('rev-parse --abbrev-ref HEAD') !== -1) return 'develop\n';
                if (args.command.indexOf('git status') !== -1) return 'M file.txt\n';
                return '';
            }
        });
        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: {
                customParams: {
                    targetRepository: { workingDir: '/some/dir', baseBranch: 'develop' }
                },
                metadata: { contextId: 'pr_rework' }
            },
            currentCliOutput: ''
        });

        assert.equal(cliCalls.length, 1, 'must stop right after checking the current branch');
        assert.contains(cliCalls[0], 'rev-parse --abbrev-ref HEAD');
        assert.equal(cliCalls.filter(function(c) { return c.indexOf('git commit') !== -1; }).length, 0,
            'must never commit while on baseBranch');
        assert.equal(cliCalls.filter(function(c) { return c.indexOf('git push') !== -1; }).length, 0,
            'must never push while on baseBranch');
    });

    test('proceeds normally when HEAD is on the ticket branch (not baseBranch)', function() {
        var cliCalls = [];
        var m = loadTimer({
            cli_execute_command: function(args) {
                cliCalls.push(args.command);
                if (args.command.indexOf('rev-parse --abbrev-ref HEAD') !== -1) return 'bug/PROJ-123\n';
                if (args.command.indexOf('git status') !== -1) return 'M file.txt\n';
                return '';
            }
        });
        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: {
                customParams: {
                    targetRepository: { workingDir: '/some/dir', baseBranch: 'develop' }
                },
                metadata: { contextId: 'pr_rework' }
            },
            currentCliOutput: ''
        });

        assert.ok(cliCalls.filter(function(c) { return c.indexOf('git commit') !== -1; }).length >= 1,
            'should commit as normal when on the ticket branch');
        assert.ok(cliCalls.filter(function(c) { return c.indexOf('git push') !== -1; }).length >= 1,
            'should push as normal when on the ticket branch');
    });

    test('skips the branch check entirely when baseBranch is not configured (back-compat)', function() {
        var cliCalls = [];
        var m = loadTimer({
            cli_execute_command: function(args) {
                cliCalls.push(args.command);
                if (args.command.indexOf('git status') !== -1) return 'M file.txt\n';
                return '';
            }
        });
        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: {
                customParams: {
                    targetRepository: { workingDir: '/some/dir' } // no baseBranch
                },
                metadata: { contextId: 'sf_story_development' }
            },
            currentCliOutput: ''
        });

        assert.equal(cliCalls.filter(function(c) { return c.indexOf('rev-parse --abbrev-ref HEAD') !== -1; }).length, 0,
            'must not attempt the branch check when baseBranch is unknown');
        assert.ok(cliCalls.filter(function(c) { return c.indexOf('git commit') !== -1; }).length >= 1);
    });
});

// ── saveSessionArtefact ──────────────────────────────────────────────────────

suite('timerAutoCommitAndSave — saveSessionArtefact', function() {

    test('skips when artefactRepository is not configured', function() {
        var fileWriteCalls = [];
        var m = loadTimer({
            cli_execute_command: function(args) { return ''; },
            file_write: function(args) { fileWriteCalls.push(args); },
            file_delete: function() {}
        });
        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: { customParams: {}, metadata: { contextId: 'test' } },
            currentCliOutput: 'some output'
        });
        assert.equal(fileWriteCalls.length, 0);
    });

    test('skips when currentCliOutput is empty', function() {
        var fileWriteCalls = [];
        var m = loadTimer({
            cli_execute_command: function(args) { return ''; },
            file_write: function(args) { fileWriteCalls.push(args); },
            file_delete: function() {}
        });
        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: {
                customParams: {
                    artefactRepository: { owner: 'TestOrg', repo: 'test-repo' }
                },
                metadata: { contextId: 'test' }
            },
            currentCliOutput: ''
        });
        assert.equal(fileWriteCalls.length, 0);
    });

    test('uploads .log via releaseArtefacts.uploadRawFile (no CLI commands, no zip)', function() {
        var fileWriteCalls = [];
        var deleteCalls = [];
        var cliCalls = [];

        var m = loadTimer({
            cli_execute_command: function(args) {
                cliCalls.push(args.command);
                if (args.command.indexOf('git status') !== -1) return '';
                return '';
            },
            file_write: function(args) { fileWriteCalls.push(args); },
            file_delete: function(args) { deleteCalls.push(args); }
        });

        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: {
                customParams: {
                    artefactRepository: { owner: 'ExampleOrg', repo: 'example-app' },
                    targetRepository: { workingDir: '/some/dir' }
                },
                metadata: { contextId: 'sf_story_development' }
            },
            currentCliOutput: 'Hello CLI output\nline 2'
        });

        // file_write should write the CLI output wrapped in a snapshot
        assert.equal(fileWriteCalls.length, 1);
        assert.equal(fileWriteCalls[0].path, '.dmtools-session-output.log');
        assert.contains(fileWriteCalls[0].content, 'Hello CLI output\nline 2', 'raw CLI output preserved');
        assert.contains(fileWriteCalls[0].content, 'TIMER SESSION SNAPSHOT START', 'snapshot header present');
        assert.contains(fileWriteCalls[0].content, 'TIMER SESSION SNAPSHOT END', 'snapshot footer present');

        // Should delegate to releaseArtefacts.uploadRawFile with the 'github' provider (default)
        assert.equal(m._uploadRawFileCalls.length, 1);
        assert.equal(m._uploadRawFileCalls[0].owner, 'ExampleOrg');
        assert.equal(m._uploadRawFileCalls[0].repo, 'example-app');
        assert.equal(m._uploadRawFileCalls[0].ticketKey, 'PROJ-123');
        assert.equal(m._uploadRawFileCalls[0].filePath, '.dmtools-session-output.log');
        assert.equal(m._uploadRawFileCalls[0].assetName, 'sf_story_development-session.log');
        assert.equal(m._uploadRawFileCalls[0].providerName, 'github');

        // Should NOT call zip or any other CLI command for session save
        var zipCalls = cliCalls.filter(function(c) { return c.indexOf('zip') !== -1; });
        assert.equal(zipCalls.length, 0, 'should not use zip CLI command');

        // Should cleanup
        assert.ok(deleteCalls.length >= 1, 'should cleanup temp file');
    });

    test('resolves the gitlab provider from configLoader and passes it through', function() {
        var m = loadTimer({
            cli_execute_command: function() { return ''; },
            file_write: function() {},
            file_delete: function() {}
        }, { scmProvider: 'gitlab' });

        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: {
                customParams: {
                    artefactRepository: { owner: 'mygroup', repo: 'myrepo' }
                },
                metadata: { contextId: 'sf_story_development' }
            },
            currentCliOutput: 'some output'
        });

        assert.equal(m._uploadRawFileCalls.length, 1);
        assert.equal(m._uploadRawFileCalls[0].providerName, 'gitlab');
    });

    test('handles upload failure gracefully', function() {
        var m = loadTimer({
            cli_execute_command: function(args) { return ''; },
            file_write: function(args) {},
            file_delete: function(args) {}
        }, {
            uploadRawFileImpl: function() {
                return { success: false, releaseUrl: null, assetUrl: null, error: 'HTTP 401 Unauthorized' };
            }
        });

        // Should not throw — errors are caught
        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: {
                customParams: {
                    artefactRepository: { owner: 'Org', repo: 'repo' }
                },
                metadata: { contextId: 'test' }
            },
            currentCliOutput: 'some output'
        });
        // If we get here, the error was handled gracefully
        assert.ok(true);
    });

    test('no ticketKey — skips entirely', function() {
        var fileWriteCalls = [];
        var m = loadTimer({
            cli_execute_command: function() { return ''; },
            file_write: function(args) { fileWriteCalls.push(args); },
            file_delete: function() {}
        });
        m.action({
            jobParams: {
                customParams: {
                    artefactRepository: { owner: 'Org', repo: 'repo' }
                },
                metadata: { contextId: 'test' }
            },
            currentCliOutput: 'output'
        });
        assert.equal(fileWriteCalls.length, 0);
    });
});

// ── gh-798: non-fast-forward push self-heal (AC3) ────────────────────────────
// Live fa PR #1420 (gh-1415 rework leg, run 37828431528, 2026-10-08): the SM's
// silent-update merged main into the branch mid-run; the leg's timer push
// `git push origin HEAD` was rejected non-fast-forward and "⏱️ timer: git push
// failed" surfaced to the running agent. The agent's manual recovery (merge
// origin → push) is exactly what the wrapper encodes: ONE fetch+merge+retry,
// then the honest failure.

suite('timerAutoCommitAndSave — gh-798 push self-heal wrapper', function() {

    var NON_FF_ERROR = 'remote: error: GH003: Sorry, ref-lock protection\n' +
        'To https://github.com/acme/repo.git\n' +
        '! [rejected]        HEAD -> ai/gh-1415 (non-fast-forward)\n' +
        'hint: Updates were rejected because the tip of your current branch is behind';

    function makeCmd(script) {
        var calls = [];
        var cmd = function(command) {
            calls.push(command);
            return script(command);
        };
        cmd.calls = calls;
        return cmd;
    }

    test('push succeeds first try — no healing commands, no extra probes', function() {
        var m = loadTimer({});
        var cmd = makeCmd(function() { return ''; });
        var result = m.pushBranchWithSelfHeal(cmd, function() { return 'ai/gh-1'; });
        assert.ok(result && result.pushed, 'pushed');
        assert.equal(result.healed, false, 'no healing needed');
        assert.equal(cmd.calls.length, 1, 'exactly the bare push');
        assert.equal(cmd.calls[0], 'git push origin HEAD');
    });

    test('non-FF rejection → fetch + merge + ONE retry lands the commit', function() {
        var m = loadTimer({});
        var pushes = 0;
        var cmd = makeCmd(function(command) {
            if (command.indexOf('git push') === 0) {
                pushes++;
                if (pushes === 1) throw new Error(NON_FF_ERROR);
                return ''; // retry lands
            }
            return '';
        });
        var result = m.pushBranchWithSelfHeal(cmd, function() { return 'ai/gh-1415'; });
        assert.ok(result && result.pushed && result.healed, 'pushed after the self-heal');
        assert.equal(pushes, 2, 'exactly one retry');
        var fetchAt = -1, mergeAt = -1, retryAt = -1;
        cmd.calls.forEach(function(c, i) {
            if (c.indexOf('git -c fetch.recurseSubmodules=no fetch origin ai/gh-1415') === 0) fetchAt = i;
            if (c.indexOf('git merge --no-edit origin/ai/gh-1415') === 0) mergeAt = i;
            if (c.indexOf('git push') === 0 && i > 0) retryAt = i;
        });
        assert.ok(fetchAt !== -1, 'fetches the branch refspec (pushReworkChanges shape)');
        assert.ok(mergeAt !== -1, 'merge-style sync — matches the SM merge refreshes, no rebase of WIP commits');
        assert.ok(fetchAt < mergeAt && mergeAt < retryAt,
            'order: fetch → merge → retry push');
        assert.equal(cmd.calls[retryAt], 'git push origin HEAD', 'retry is the same bare push');
    });

    test('branch resolver consulted ONLY on the healing path', function() {
        var m = loadTimer({});
        var resolves = 0;
        var cmd = makeCmd(function() { return ''; });
        m.pushBranchWithSelfHeal(cmd, function() { resolves++; return 'ai/gh-2'; });
        assert.equal(resolves, 0, 'a clean push must not pay a branch probe');
    });

    test('retry also rejected → honest failure, exactly one retry (no force-push)', function() {
        var m = loadTimer({});
        var pushes = 0;
        var cmd = makeCmd(function(command) {
            if (command.indexOf('git push') === 0) {
                pushes++;
                throw new Error(NON_FF_ERROR);
            }
            return '';
        });
        var threw = null;
        try { m.pushBranchWithSelfHeal(cmd, function() { return 'ai/gh-3'; }); }
        catch (e) { threw = e; }
        assert.ok(threw, 'the failure surfaces after the self-heal');
        assert.ok(String(threw.message).indexOf('non-fast-forward') !== -1, 'the original rejection class');
        assert.equal(pushes, 2, 'first attempt + ONE retry — never more, never a force-push');
    });

    test('merge conflict during the heal → merge aborted, failure surfaces (no MERGE_HEAD left behind)', function() {
        // A MERGE_HEAD left in the tree would make every later timer tick
        // skip (gh-761) and strand conflict markers in the agent's working
        // state mid-run — abort restores the pre-merge tree, the push
        // failure surfaces honestly.
        var m = loadTimer({});
        var aborted = false;
        var cmd = makeCmd(function(command) {
            if (command.indexOf('git push') === 0) throw new Error(NON_FF_ERROR);
            if (command.indexOf('git merge --no-edit') === 0) {
                throw new Error('CONFLICT (content): Merge conflict in app.js\n' +
                    'Automatic merge failed; fix conflicts and then commit the result.');
            }
            if (command === 'git merge --abort') { aborted = true; return ''; }
            return '';
        });
        var threw = null;
        try { m.pushBranchWithSelfHeal(cmd, function() { return 'ai/gh-4'; }); }
        catch (e) { threw = e; }
        assert.ok(threw, 'the conflict surfaces — never swallowed');
        assert.ok(String(threw.message).indexOf('CONFLICT') !== -1, 'the merge error, not the push error');
        assert.ok(aborted, 'git merge --abort ran — the tree is back to the pre-merge state');
    });

    test('non-fast-forward ONLY: other push failures surface immediately, no healing', function() {
        var m = loadTimer({});
        var cmd = makeCmd(function(command) {
            if (command.indexOf('git push') === 0) {
                throw new Error('fatal: could not read Username for https://example.com: No such device');
            }
            return '';
        });
        var threw = null;
        try { m.pushBranchWithSelfHeal(cmd, function() { return 'ai/gh-5'; }); }
        catch (e) { threw = e; }
        assert.ok(threw, 'auth/network failures are not for this wrapper to fix');
        assert.equal(cmd.calls.length, 1, 'no fetch/merge/retry for a non-FF failure');
    });

    test('unresolvable branch name on a rejected push → surfaces the original failure', function() {
        var m = loadTimer({});
        var cmd = makeCmd(function(command) {
            if (command.indexOf('git push') === 0) throw new Error(NON_FF_ERROR);
            return '';
        });
        var threw = null;
        try { m.pushBranchWithSelfHeal(cmd, function() { return ''; }); }
        catch (e) { threw = e; }
        assert.ok(threw, 'no refspec to fetch — the original rejection surfaces');
        assert.equal(cmd.calls.length, 1, 'no half-applied healing');
    });

    test('isNonFastForwardError recognizes the rejection shapes', function() {
        var m = loadTimer({});
        assert.equal(m.isNonFastForwardError(new Error(NON_FF_ERROR)), true, '[rejected] + non-fast-forward');
        assert.equal(m.isNonFastForwardError(new Error(
            'error: failed to push some refs\nhint: Updates were rejected because the tip of your current branch is behind\nhint: Integrate the remote changes (e.g. git pull)')),
            true, 'behind-hint shape (older git)');
        assert.equal(m.isNonFastForwardError(new Error('fatal: could not read Username')), false);
        assert.equal(m.isNonFastForwardError(null), false);
    });

    test('isNonFastForwardError anchors the behind hint by SHAPE, not the bare word (gh-798 review)', function() {
        // "behind" is a common English word: a pre-receive hook, a proxy
        // error or a path segment that merely contains it must not be
        // misread as a healable non-fast-forward rejection — that wastes a
        // merge attempt in the agent's working tree mid-run and muddies the
        // failure class in the logs. Git's actual hint shape is
        // "the tip of your current branch is behind its remote counterpart".
        var m = loadTimer({});
        assert.equal(m.isNonFastForwardError(new Error(
            'remote: error: GH010: hook declined — this mirror runs behind its master')),
            false, 'pre-receive hook mentioning "behind" — not healable');
        assert.equal(m.isNonFastForwardError(new Error(
            'error: RPC failed; the proxy replica is behind by 2 events (internal error)')),
            false, 'proxy/infra error mentioning "behind" — not healable');
        assert.equal(m.isNonFastForwardError(new Error(
            "error: pathspec '.behind-the-scenes' did not match any file(s) known to git")),
            false, 'a path segment containing "behind" — not healable');
        assert.equal(m.isNonFastForwardError(new Error(
            'error: failed to push some refs\nhint: Updates were rejected because the tip of your current branch is behind its remote counterpart')),
            true, 'the real git hint shape still heals');
    });

    test('end-to-end: a timer tick whose push is rejected self-heals inside the same tick', function() {
        var cliCalls = [];
        var pushes = 0;
        var m = loadTimer({
            cli_execute_command: function(args) {
                cliCalls.push(args.command);
                if (args.command.indexOf('git rev-parse --quiet --verify MERGE_HEAD') !== -1) {
                    throw new Error('Command execution failed (exit code 1)'); // no merge in progress
                }
                if (args.command.indexOf('git check-ignore') === 0) {
                    throw new Error('Command execution failed (exit code 1)');
                }
                if (args.command.indexOf('git rev-parse --abbrev-ref HEAD') !== -1) return 'ai/gh-1415\n';
                if (args.command.indexOf('git status') !== -1) return 'M fixed.js\n';
                if (args.command.indexOf('git push') === 0) {
                    pushes++;
                    if (pushes === 1) throw new Error(NON_FF_ERROR);
                    return '';
                }
                return '';
            }
        });
        m.action({
            ticket: { key: 'GH-1415' },
            jobParams: {
                customParams: { targetRepository: { workingDir: '/some/dir' } },
                metadata: { contextId: 'pr_rework' }
            },
            currentCliOutput: ''
        });
        assert.equal(pushes, 2, 'first push rejected, retry landed');
        assert.ok(cliCalls.some(function(c) { return c.indexOf('git merge --no-edit origin/ai/gh-1415') === 0; }),
            'the merge ran in the target working dir');
        assert.ok(cliCalls.some(function(c) { return c.indexOf('WIP auto-save') !== -1; }) ||
                  cliCalls.filter(function(c) { return c.indexOf('git commit') === 0; }).length >= 1,
            'the WIP commit still landed on the remote');
    });
});

suite('timerAutoCommitAndSave — auto-save commit message is a template (agents#883)', function() {

    function commitFor(opts, customParams) {
        var cliCalls = [];
        var m = loadTimer({
            cli_execute_command: function(args) {
                cliCalls.push(args.command);
                if (args.command.indexOf('git rev-parse --quiet --verify MERGE_HEAD') !== -1) throw new Error('exit 1');
                if (args.command.indexOf('git status --porcelain') !== -1) return ' M src/a.js\n';
                if (args.command.indexOf('git branch --show-current') !== -1) return 'ai/gh-9\n';
                return '';
            }
        }, { formats: opts.formats, configThrows: opts.configThrows });
        m.action({
            ticket: { key: opts.key || '2039670' },
            jobParams: { customParams: Object.assign({ targetRepository: { workingDir: '/w', baseBranch: 'main' } }, customParams || {}),
                metadata: { contextId: 'sf_story_development' } },
            currentCliOutput: ''
        });
        return cliCalls.filter(function(c) { return c.indexOf('git commit') === 0; })[0];
    }

    test('default: exactly the previous message "<key> WIP auto-save <timestamp>"', function() {
        var c = commitFor({});
        assert.ok(/^git commit -m "2039670 WIP auto-save \d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}"/.test(c), c);
    });

    test('config.formats.commitMessage.autoSave is used, with {ticketKey} and {timestamp}', function() {
        var c = commitFor({ formats: { commitMessage: { autoSave: 'AB#{ticketKey} WIP auto-save {timestamp}' } } });
        assert.ok(/^git commit -m "AB#2039670 WIP auto-save \d{4}-/.test(c), c);
    });

    test('customParams.autoSaveCommitMessage overrides the project config', function() {
        var c = commitFor({ formats: { commitMessage: { autoSave: 'from config' } } }, { autoSaveCommitMessage: 'US{ticketKey} auto' });
        assert.contains(c, 'git commit -m "US2039670 auto"');
    });

    test('double quotes and newlines in a template can never break the shell command', function() {
        var c = commitFor({ formats: { commitMessage: { autoSave: 'x "quoted"\nsecond {ticketKey}' } } });
        assert.contains(c, "git commit -m \"x 'quoted' second 2039670\"");
    });

    test('an unreadable project config falls back to the default message (the auto-save must never stop)', function() {
        var c = commitFor({ configThrows: true });
        assert.ok(/^git commit -m "2039670 WIP auto-save /.test(c), c);
    });

    test('autoSaveMessage is exported and never returns an empty message', function() {
        var m = loadTimer({}, {});
        assert.equal(m.autoSaveMessage('K-1', 'T', '   ', null), 'K-1 WIP auto-save T', 'blank template -> default');
        assert.equal(m.autoSaveMessage('K-1', 'T', '{ticketKey} {timestamp}', null), 'K-1 T');
    });

    test('the shipped default template equals the old hardcoded text', function() {
        assert.equal(configModule.DEFAULT_FORMATS ? configModule.DEFAULT_FORMATS.commitMessage.autoSave : '{ticketKey} WIP auto-save {timestamp}',
            '{ticketKey} WIP auto-save {timestamp}');
    });
});


// ─── gh-119 CRAP: failure branches + extracted pure helpers ──────────────────

suite('timerAutoCommitAndSave — autoCommitAndPush failure branches (gh-119)', function() {

    function failingTimer(failWhen) {
        var cliCalls = [];
        var m = loadTimer({
            cli_execute_command: function(args) {
                cliCalls.push(args.command);
                if (failWhen(args.command)) throw new Error('Command execution failed');
                if (args.command.indexOf('git check-ignore') === 0) throw new Error('exit 1 (not ignored)');
                if (args.command.indexOf('git status') !== -1) return 'M file.txt\n';
                return '';
            }
        });
        m._cliCalls = cliCalls;
        return m;
    }

    function tick(m) {
        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: {
                customParams: { targetRepository: { workingDir: '/repo', baseBranch: 'main' } },
                metadata: { contextId: 'sf_story_development' }
            },
            currentCliOutput: ''
        });
    }

    function hasCommand(calls, prefix) {
        return calls.some(function(c) { return c.indexOf(prefix) === 0; });
    }

    test('git status failure: no add/commit/push, branch probe still ran', function() {
        var m = failingTimer(function(c) { return c.indexOf('git status') === 0; });
        tick(m);
        assert.ok(hasCommand(m._cliCalls, 'git rev-parse'), 'branch guard probe ran first');
        assert.equal(hasCommand(m._cliCalls, 'git add'), false, 'no staging after status failure');
        assert.equal(hasCommand(m._cliCalls, 'git commit'), false);
        assert.equal(hasCommand(m._cliCalls, 'git push'), false);
    });

    test('git add failure: no commit, no push', function() {
        var m = failingTimer(function(c) { return c.indexOf('git add') === 0; });
        tick(m);
        assert.ok(hasCommand(m._cliCalls, 'git add'));
        assert.equal(hasCommand(m._cliCalls, 'git commit'), false, 'no commit after add failure');
        assert.equal(hasCommand(m._cliCalls, 'git push'), false);
    });

    test('git commit failure ("nothing to commit"): no push', function() {
        var m = failingTimer(function(c) { return c.indexOf('git commit') === 0; });
        tick(m);
        assert.ok(hasCommand(m._cliCalls, 'git commit'));
        assert.equal(hasCommand(m._cliCalls, 'git push'), false, 'no push after commit failure');
    });

    test('git push failure: exactly one attempt, honest failure (no healing for other errors)', function() {
        var m = failingTimer(function(c) { return c.indexOf('git push') === 0; });
        tick(m);
        var pushes = m._cliCalls.filter(function(c) { return c.indexOf('git push') === 0; });
        assert.equal(pushes.length, 1, 'exactly one push attempt');
        assert.ok(hasCommand(m._cliCalls, 'git commit'), 'the commit itself landed');
    });

    test('untrack-cleanup failure is non-fatal: add/commit/push still run', function() {
        var m = failingTimer(function(c) { return c.indexOf('git ls-files -- ') === 0; });
        tick(m);
        assert.ok(hasCommand(m._cliCalls, 'git ls-files'));
        assert.ok(hasCommand(m._cliCalls, 'git add'), 'staging still happens');
        assert.ok(hasCommand(m._cliCalls, 'git commit'), 'commit still happens');
        assert.ok(hasCommand(m._cliCalls, 'git push'), 'push still happens');
    });
});

suite('timerAutoCommitAndSave — pure helpers (gh-119)', function() {
    var mod = loadTimer({});

    test('resolveTimerWorkingDir: explicit workingDir vs job-directory fallback', function() {
        var explicit = mod.resolveTimerWorkingDir({ targetRepository: { workingDir: '/repo' } });
        assert.equal(explicit.workingDir, '/repo');
        assert.equal(explicit.warned, false);

        var fallback = mod.resolveTimerWorkingDir({});
        assert.equal(fallback.workingDir, '.');
        assert.equal(fallback.warned, true);
        assert.deepEqual(fallback.targetRepo, {});
    });

    test('baseBranchGuardSkips: false without baseBranch, true on probe failure, true on the base branch', function() {
        // No baseBranch configured → never skips (back-compat).
        assert.equal(mod.baseBranchGuardSkips({}, '/repo'), false);

        // Probe failure → skip.
        var probeBroke = loadTimer({
            cli_execute_command: function() { throw new Error('git missing'); }
        });
        assert.equal(probeBroke.baseBranchGuardSkips({ baseBranch: 'main' }, '/repo'), true);

        // On the base branch → skip.
        var onMain = loadTimer({
            cli_execute_command: function() { return 'main\n'; }
        });
        assert.equal(onMain.baseBranchGuardSkips({ baseBranch: 'main' }, '/repo'), true);

        // On the ticket branch → no skip.
        var onTicket = loadTimer({
            cli_execute_command: function() { return 'ai/gh-1199\n'; }
        });
        assert.equal(onTicket.baseBranchGuardSkips({ baseBranch: 'main' }, '/repo'), false);
    });

    test('mergeInProgressSkips mirrors mergeState.isMergeInProgress + hasUnmergedPaths', function() {
        var merging = loadTimer({
            cli_execute_command: function(args) {
                if (args.command.indexOf('MERGE_HEAD') !== -1) return 'MERGE_HEAD';
                if (args.command.indexOf('git diff --name-only --diff-filter=U') !== -1) return 'src/conflict.js\n';
                return '';
            }
        });
        assert.equal(merging.mergeInProgressSkips('/repo'), true);

        var cleanMerge = loadTimer({
            cli_execute_command: function(args) {
                if (args.command.indexOf('MERGE_HEAD') !== -1) return 'MERGE_HEAD';
                return '';
            }
        });
        assert.equal(cleanMerge.mergeInProgressSkips('/repo'), false);

        var clean = loadTimer({
            cli_execute_command: function() { throw new Error('no MERGE_HEAD'); }
        });
        assert.equal(clean.mergeInProgressSkips('/repo'), false);
    });

    test('hasDirtyChanges: true on porcelain output, false on clean/failed status', function() {
        var dirty = loadTimer({ cli_execute_command: function() { return 'M f\n'; } });
        assert.equal(dirty.hasDirtyChanges('/repo'), true);

        var clean = loadTimer({ cli_execute_command: function() { return ''; } });
        assert.equal(clean.hasDirtyChanges('/repo'), false);

        var whitespace = loadTimer({ cli_execute_command: function() { return '   \n'; } });
        assert.equal(whitespace.hasDirtyChanges('/repo'), false);

        var broke = loadTimer({ cli_execute_command: function() { throw new Error('status failed'); } });
        assert.equal(broke.hasDirtyChanges('/repo'), false);
    });

    test('autoSaveCommitMessageOverride: customParams value or null', function() {
        assert.equal(mod.autoSaveCommitMessageOverride({ autoSaveCommitMessage: 'X {ticketKey}' }), 'X {ticketKey}');
        assert.equal(mod.autoSaveCommitMessageOverride({}), null);
        assert.equal(mod.autoSaveCommitMessageOverride({ autoSaveCommitMessage: '' }), null);
    });
});

// ── gh-1230 CRAP characterization: timer releaseArtefacts/config mock helpers ─

suite('timerAutoCommitAndSave — mock helper contracts (gh-1230 characterization)', function() {

    test('artefactBuildTag: default and custom templates normalize to a release tag', function() {
        assert.equal(artefactBuildTag('GH-1'), 'ai-gh-1');
        assert.equal(artefactBuildTag('GH 12', 'rel-{ticketKey}'), 'rel-gh-12');
        assert.equal(artefactBuildTag('A/B', 'ai-{ticketKey}'), 'ai-a/b');
    });

    test('artefactBuildReleaseName: default and custom templates', function() {
        assert.equal(artefactBuildReleaseName('GH-1'), '[AI] [GH-1] Artefacts');
        assert.equal(artefactBuildReleaseName('GH-2', 'Pack {ticketKey}'), 'Pack GH-2');
    });

    test('artefactResolveRepository: precedence artefact > ai > target, incomplete repos rejected', function() {
        assert.equal(artefactResolveRepository(undefined), null);
        assert.deepEqual(
            artefactResolveRepository({
                targetRepository: { owner: 't', repo: 'tr' },
                aiRepository: { owner: 'a', repo: 'ar' },
                artefactRepository: { owner: 'f', repo: 'fr' }
            }),
            { owner: 'f', repo: 'fr' });
        assert.deepEqual(artefactResolveRepository({ aiRepository: { owner: 'a', repo: 'ar' } }), { owner: 'a', repo: 'ar' });
        assert.deepEqual(artefactResolveRepository({ targetRepository: { owner: 't', repo: 'tr' } }), { owner: 't', repo: 'tr' });
        assert.equal(artefactResolveRepository({ artefactRepository: { owner: 'f' } }), null);
        assert.equal(artefactResolveRepository({ artefactRepository: { repo: 'r' } }), null);
    });

    test('recordingUploadRawFile: default success payload and impl delegation (2+ calls)', function() {
        var calls = [];
        var up = recordingUploadRawFile(calls, {});
        var args = ['o', 'r', 'K', {}, '/f.txt', 'a.txt', 'github'];
        assert.deepEqual(up.apply(null, args),
            { success: true, releaseUrl: 'https://example.com/releases/1', assetUrl: 'https://example.com/asset', error: null });
        assert.deepEqual(calls[0], {
            owner: 'o', repo: 'r', ticketKey: 'K', releaseConfig: {},
            filePath: '/f.txt', assetName: 'a.txt', providerName: 'github'
        });
        var implResult = { success: false, error: 'quota' };
        var up2 = recordingUploadRawFile(calls, { uploadRawFileImpl: function() { return implResult; } });
        assert.equal(up2('o', 'r', 'K', {}, '/g.txt', 'b.txt', 'github'), implResult);
        assert.equal(calls.length, 2, 'both uploads recorded');
    });

    test('timerConfigLoader: provider default/override, formats opt-in, throw opt-in', function() {
        assert.deepEqual(timerConfigLoader({}).loadProjectConfig({}), { scm: { provider: 'github' } });
        assert.deepEqual(timerConfigLoader({ scmProvider: 'ado' }).loadProjectConfig({}), { scm: { provider: 'ado' } });
        var withFormats = timerConfigLoader({ formats: ['md'] }).loadProjectConfig({});
        assert.deepEqual(withFormats, { scm: { provider: 'github' }, formats: ['md'] });
        // gh-1230 rework: assert.throws(fn, msg) treats arg 2 as a fail-message, never a
        // matcher — pin the error-message contract with try/catch + assert.contains.
        var threw = null;
        try { timerConfigLoader({ configThrows: true }).loadProjectConfig({}); } catch (e) { threw = e; }
        assert.ok(threw, 'configThrows must fail the config load');
        assert.contains(threw.message, 'config unreadable');
    });
});
// ── gh-1229 characterization: saveSessionArtefact edge branches pinned before
//    helper extraction (direct calls with the shared loadTimer mocks). ──
suite('timerAutoCommitAndSave — saveSessionArtefact edges (gh-1229)', function() {

    function artefactParams(output, extra) {
        return {
            ticket: { key: 'PROJ-9' },
            jobParams: {
                customParams: Object.assign({
                    artefactRepository: { owner: 'Org', repo: 'repo' },
                    cacheToReleases: { releaseTagTemplate: 'ai-{ticketKey}-snap', releaseNameTemplate: 'Snap {ticketKey}' }
                }, extra || {}),
                metadata: { contextId: 'ctx' }
            },
            currentCliOutput: output
        };
    }

    test('whitespace-only CLI output is skipped like an empty one', function() {
        var writes = [];
        var m = loadTimer({
            cli_execute_command: function() { return ''; },
            file_write: function(a) { writes.push(a); },
            file_delete: function() {}
        });
        m.saveSessionArtefact(artefactParams('   \n\t  '), artefactParams('   \n\t  ').jobParams.customParams, 'PROJ-9', 'ctx', '   \n\t  ');
        assert.equal(writes.length, 0, 'no snapshot file written for blank output');
        assert.equal(m._uploadRawFileCalls.length, 0, 'nothing uploaded for blank output');
    });

    test('a failed snapshot write skips the upload and the cleanup entirely', function() {
        var deletes = [];
        var m = loadTimer({
            cli_execute_command: function() { return ''; },
            file_write: function() { throw new Error('disk full'); },
            file_delete: function(a) { deletes.push(a); }
        }, {
            uploadRawFileImpl: function() {
                throw new Error('upload must not run after a failed write');
            }
        });
        var p = artefactParams('some output');
        m.saveSessionArtefact(p, p.jobParams.customParams, 'PROJ-9', 'ctx', 'some output');
        assert.equal(deletes.length, 0, 'no cleanup when nothing was written');
        assert.equal(m._uploadRawFileCalls.length, 0);
    });

    test('a failed upload still cleans the temp snapshot file up', function() {
        var deletes = [];
        var m = loadTimer({
            cli_execute_command: function() { return ''; },
            file_write: function() {},
            file_delete: function(a) { deletes.push(a); }
        }, {
            uploadRawFileImpl: function() {
                return { success: false, error: 'HTTP 401 Unauthorized' };
            }
        });
        var p = artefactParams('some output');
        m.saveSessionArtefact(p, p.jobParams.customParams, 'PROJ-9', 'ctx', 'some output');
        assert.equal(deletes.length, 1, 'temp file removed even after a failed upload');
    });

    test('cacheToReleases templates flow into buildTag and the upload releaseConfig', function() {
        var m = loadTimer({
            cli_execute_command: function() { return ''; },
            file_write: function() {},
            file_delete: function() {}
        });
        var p = artefactParams('out');
        m.saveSessionArtefact(p, p.jobParams.customParams, 'PROJ-9', 'ctx', 'out');
        assert.equal(m._uploadRawFileCalls.length, 1);
        var call = m._uploadRawFileCalls[0];
        assert.equal(call.assetName, 'ctx-session.log');
        assert.deepEqual(call.releaseConfig, {
            tagTemplate: 'ai-{ticketKey}-snap',
            nameTemplate: 'Snap {ticketKey}'
        });
    });

    test('releaseTemplatesOf defaults to undefined templates without cacheToReleases', function() {
        var m = loadTimer({});
        assert.deepEqual(m.releaseTemplatesOf({}), { tagTemplate: undefined, nameTemplate: undefined });
        assert.deepEqual(
            m.releaseTemplatesOf({ cacheToReleases: { releaseTagTemplate: 't', releaseNameTemplate: 'n' } }),
            { tagTemplate: 't', nameTemplate: 'n' }
        );
    });
});

// ── gh-1318: the timer never stages the tracker-regenerated leg context ──────
// The ask-mode WIP snapshot that stranded gh-1318 existed because the
// timer's `git add -A` had no input//outputs exclusion: the ticket's own
// input/ folder rode every auto-save commit onto ai/<ticket>, and a re-run
// leg then collided with (or was overwritten by) that stale branch-tracked
// copy. input/ and outputs/ are ephemeral leg context, never branch content.

suite('timerAutoCommitAndSave — leg-context staging exclusions (gh-1318)', function() {

    function collectAddCall(checkIgnoreThrows) {
        var cliCalls = [];
        var m = loadTimer({
            cli_execute_command: function(args) {
                cliCalls.push(args.command);
                if (args.command.indexOf('git check-ignore') === 0) {
                    if (checkIgnoreThrows) throw new Error('Command execution failed (exit code 1)');
                    return '';
                }
                if (args.command.indexOf('git status') !== -1) return 'M file.txt\n';
                return '';
            }
        });
        m.action({
            ticket: { key: 'PROJ-123' },
            jobParams: {
                customParams: { targetRepository: { workingDir: '/some/dir' } },
                metadata: { contextId: 'sf_story_development' }
            },
            currentCliOutput: ''
        });
        return cliCalls.filter(function(c) { return c.indexOf('git add -A') === 0; })[0];
    }

    test('a repo that does NOT ignore input//outputs gets exclusion pathspecs (seeding failed → defense holds)', function() {
        var addCall = collectAddCall(true);
        assert.ok(addCall, 'staging command present');
        assert.contains(addCall, ':!input"', 'input/ never staged');
        assert.contains(addCall, ':!input/**"');
        assert.contains(addCall, ':!outputs"', 'outputs/ never staged');
        assert.contains(addCall, ':!outputs/**"');
    });

    test('a repo that DOES ignore them (post-seed) gets no pathspec — the guard cannot fire, gitignore owns it', function() {
        var addCall = collectAddCall(false);
        assert.ok(addCall, 'staging command present');
        assert.equal(addCall.indexOf(':!input'), -1,
            'ignored paths must not appear in ANY pathspec (gh-683 ignored-pathspec guard)');
        assert.equal(addCall.indexOf(':!outputs'), -1,
            'ignored paths must not appear in ANY pathspec (gh-683 ignored-pathspec guard)');
    });

    test('configures git user.name and user.email in workingDir before commit when config.git is present', function() {
        var cliCalls = [];
        var m = loadTimer({
            cli_execute_command: function(args) {
                cliCalls.push(args);
                if (args.command.indexOf('git status') !== -1) return 'M file.txt\n';
                return '';
            }
        }, {
            git: { authorName: 'PostNL-AI', authorEmail: 'ai.teammate@postnl.nl' }
        });
        m.action({
            ticket: { key: 'BICE-4618' },
            jobParams: {
                customParams: { targetRepository: { workingDir: 'dependencies/PostNL-commercial' } },
                metadata: { contextId: 'bice_story_development' }
            },
            currentCliOutput: ''
        });
        var nameCall = cliCalls.filter(function(c) { return c.command === 'git config user.name "PostNL-AI"'; })[0];
        var emailCall = cliCalls.filter(function(c) { return c.command === 'git config user.email "ai.teammate@postnl.nl"'; })[0];
        assert.ok(nameCall, 'user.name configured before timer commit');
        assert.equal(nameCall.workingDirectory, 'dependencies/PostNL-commercial');
        assert.ok(emailCall, 'user.email configured before timer commit');
        assert.equal(emailCall.workingDirectory, 'dependencies/PostNL-commercial');
    });

    test('configureTimerGitAuthor logs and continues when configLoader throws', function() {
        var m = loadTimer({
            cli_execute_command: function() { return ''; }
        }, {
            configThrows: true
        });
        assert.doesNotThrow(function() {
            m.configureTimerGitAuthor('dependencies/PostNL-commercial', {});
        });
    });

});

// ── gh-1619: dynamic-repo checkpoint target (working-dir marker) ────────────

/**
 * Dir-keyed cli_execute_command mock for gh-1619 tests: records every call
 * as { command, workingDirectory } into `calls` and routes each command to
 * the handler registered for its working directory ('.' = the job/orchestration
 * checkout, the marker path = the dynamic target checkout). An unregistered
 * directory fails loudly — a tick that probes an unexpected checkout is a bug.
 */
function dirKeyedCliMock(calls, handlers) {
    return function (args) {
        var dir = (args && args.workingDirectory) || '.';
        calls.push({ command: args.command, workingDirectory: dir });
        var handler = handlers[dir];
        if (!handler) {
            throw new Error('unexpected timer git call in dir "' + dir + '": ' + args.command);
        }
        return handler(args.command, args);
    };
}

/** True when a recorded call is a Git-mutating command (add/commit/push/rm). */
function isMutatingGitCall(call) {
    var c = call.command;
    return c.indexOf('git add ') !== -1 ||
        c.indexOf('git commit') !== -1 ||
        c.indexOf('git push') !== -1 ||
        c.indexOf('git rm ') !== -1;
}

/** Full dirty-checkout git flow: probes + dirty status + add/commit/push accepted.
 *  Used for a target checkout that WOULD be checkpointed if the guard let it. */
function dirtyCheckoutHandlers(dir, toplevel) {
    return function (command) {
        if (command === 'git rev-parse --show-toplevel') return toplevel;
        if (command === 'git rev-parse --show-prefix') return '';
        if (command.indexOf('MERGE_HEAD') !== -1) throw new Error('exit 1 (no MERGE_HEAD)');
        if (command === 'git status --porcelain') return ' M src/app.js\n';
        if (command.indexOf('git ls-files') !== -1) return '';
        if (command.indexOf('git check-ignore') !== -1) throw new Error('exit 1 (not ignored)');
        if (command.indexOf('git log -1 --no-merges') !== -1) return 'feat: ticket work';
        return '';
    };
}

/** Handlers for a VALID dynamic target checkout that carries dirty changes.
 *  `.` answers the gh-1619-rework containment guard's job-root probe (and a
 *  dirty status that must never be touched). */
function validDirtyTargetHandlers(targetDir, toplevelOverride) {
    var handlers = {};
    handlers['.'] = function (command) {
        if (command === 'git rev-parse --show-toplevel') return '/job';
        if (command === 'git status --porcelain') return ' M orchestration-file.txt\n';
        throw new Error('unexpected job-dir command: ' + command);
    };
    handlers[targetDir] = dirtyCheckoutHandlers(targetDir, toplevelOverride || ('/job/' + targetDir));
    return handlers;
}

suite('timerAutoCommitAndSave — gh-1619 dynamic-repo checkpoint target', function() {

    var MARKER_DIR = 'dependencies/payments-api';

    test('resolved dynamic target: checkpoint runs in the marker checkout — never in the job directory', function() {
        var calls = [];
        var m = loadTimer({
            cli_execute_command: dirKeyedCliMock(calls, validDirtyTargetHandlers(MARKER_DIR))
        }, { marker: MARKER_DIR });

        var committed = m.autoCommitAndPush({}, 'PROJ-1619', {
            jobParams: { customParams: {}, metadata: { contextId: 'bug_development_dynamic_repo' } }
        });
        assert.equal(committed, true, 'the resolved target checkout must be checkpointed');

        var mutating = calls.filter(function (call) { return isMutatingGitCall(call); });
        assert.ok(mutating.length > 0, 'add/commit/push must have run');
        for (var i = 0; i < mutating.length; i++) {
            assert.equal(mutating[i].workingDirectory, MARKER_DIR,
                'mutating git call must run in the dynamic target: ' + mutating[i].command);
        }
        var jobDirCalls = calls.filter(function (call) { return call.workingDirectory === '.'; });
        for (var j = 0; j < jobDirCalls.length; j++) {
            assert.equal(jobDirCalls[j].command, 'git rev-parse --show-toplevel',
                'the job dir may only be probed read-only for containment (got: ' + jobDirCalls[j].command + ')');
        }
        assert.ok(mutating.length > 0, 'the target checkpoint itself must have run');
    });

    test('missing target checkout with a dirty orchestration worktree: NO git add/commit/push anywhere', function() {
        var calls = [];
        var missingDir = 'dependencies/missing-repo';
        var handlers = {};
        // The orchestration worktree IS dirty — if the tick ever touches it, it must fail the test.
        handlers['.'] = function (command) {
            if (command === 'git status --porcelain') return ' M orchestration-file.txt\n';
            return '';
        };
        // A missing working directory: EVERY command executed inside it fails.
        handlers[missingDir] = function (command) {
            throw new Error('chdir ' + missingDir + ': No such file or directory');
        };
        var m = loadTimer({
            cli_execute_command: dirKeyedCliMock(calls, handlers)
        }, { marker: missingDir });

        var committed = m.autoCommitAndPush({}, 'PROJ-1619', {
            jobParams: { customParams: {}, metadata: { contextId: 'bug_development_dynamic_repo' } }
        });

        assert.equal(committed, false, 'an unverifiable dynamic target must skip the checkpoint');
        var mutating = calls.filter(function (call) { return isMutatingGitCall(call); });
        assert.equal(mutating.length, 0,
            'no add/commit/push may run in ANY checkout when the target cannot be verified');
        var jobDirCalls = calls.filter(function (call) { return call.workingDirectory === '.'; });
        assert.equal(jobDirCalls.length, 0,
            'the orchestration checkout must not even be probed for changes');
    });

    test('non-repo target dir inside the orchestration checkout (git would discover the parent .git): no add/commit/push', function() {
        var calls = [];
        var notARepo = 'dependencies/not-a-repo';
        var handlers = {};
        handlers['.'] = function (command) {
            if (command === 'git status --porcelain') return ' M orchestration-file.txt\n';
            return '';
        };
        handlers[notARepo] = function (command) {
            // The dir exists but git walks UP to the orchestration .git:
            // show-toplevel succeeds and points at the PARENT checkout,
            // show-prefix is non-empty (the dir is a subdirectory of it).
            if (command === 'git rev-parse --show-toplevel') return '/job';
            if (command === 'git rev-parse --show-prefix') return 'dependencies/not-a-repo/';
            throw new Error('unexpected command in ' + notARepo + ': ' + command);
        };
        var m = loadTimer({
            cli_execute_command: dirKeyedCliMock(calls, handlers)
        }, { marker: notARepo });

        var committed = m.autoCommitAndPush({}, 'PROJ-1619', {
            jobParams: { customParams: {}, metadata: { contextId: 'bug_development_dynamic_repo' } }
        });

        assert.equal(committed, false, 'a target dir that resolves into the parent checkout must be skipped');
        var mutating = calls.filter(function (call) { return isMutatingGitCall(call); });
        assert.equal(mutating.length, 0,
            'the orchestration repository must not receive a WIP commit or push');
        var jobDirCalls = calls.filter(function (call) { return call.workingDirectory === '.'; });
        assert.equal(jobDirCalls.length, 0, 'the orchestration checkout must not be probed');
    });

    test('invalid dynamic target: the session artefact upload still runs (crash-safety is git-independent)', function() {
        var calls = [];
        var handlers = {};
        handlers['dependencies/gone-repo'] = function () {
            throw new Error('chdir: No such file or directory');
        };
        var m = loadTimer({
            cli_execute_command: dirKeyedCliMock(calls, handlers),
            file_write: function() {},
            file_delete: function() {}
        }, { marker: 'dependencies/gone-repo' });

        m.action({
            ticket: { key: 'PROJ-1619' },
            jobParams: {
                customParams: { artefactRepository: { owner: 'Org', repo: 'repo' } },
                metadata: { contextId: 'bug_development_dynamic_repo' }
            },
            currentCliOutput: 'partial CLI output worth saving'
        });
        assert.equal(m._uploadRawFileCalls.length, 1,
            'the git checkpoint skip must not disable the session artefact save');
    });

    test('non-dynamic run without a marker: the job-directory fallback still checkpoints (back-compat)', function() {
        var calls = [];
        var handlers = {
            '.': function (command) {
                if (command.indexOf('MERGE_HEAD') !== -1) throw new Error('exit 1');
                if (command === 'git status --porcelain') return ' M agents/own-work.txt\n';
                if (command.indexOf('git ls-files') !== -1) return '';
                if (command.indexOf('git check-ignore') !== -1) throw new Error('exit 1');
                if (command.indexOf('git log -1 --no-merges') !== -1) return 'chore: orchestration work';
                return '';
            }
        };
        var m = loadTimer({
            cli_execute_command: dirKeyedCliMock(calls, handlers)
        }); // no opts.marker — the marker file is absent

        var committed = m.autoCommitAndPush({}, 'PROJ-999', {
            jobParams: { customParams: {}, metadata: { contextId: 'bug_development' } }
        });
        assert.equal(committed, true, 'non-dynamic agents still checkpoint the job directory');
        var mutating = calls.filter(function (call) { return isMutatingGitCall(call); });
        assert.ok(mutating.length > 0, 'add/commit/push must have run in the job directory');
        for (var i = 0; i < mutating.length; i++) {
            assert.equal(mutating[i].workingDirectory, '.', 'mutating call stays in the job dir: ' + mutating[i].command);
        }
    });

    test('explicit targetRepository.workingDir wins over the marker (static configs unchanged)', function() {
        var calls = [];
        var m = loadTimer({
            cli_execute_command: dirKeyedCliMock(calls, {
                '/repo': function (command) {
                    if (command.indexOf('MERGE_HEAD') !== -1) throw new Error('exit 1');
                    if (command === 'git status --porcelain') return ' M f.txt\n';
                    if (command.indexOf('git ls-files') !== -1) return '';
                    if (command.indexOf('git check-ignore') !== -1) throw new Error('exit 1');
                    if (command.indexOf('git log -1 --no-merges') !== -1) return 'work';
                    return '';
                }
            })
        }, { marker: MARKER_DIR });

        var committed = m.autoCommitAndPush(
            { targetRepository: { workingDir: '/repo', baseBranch: 'main' } },
            'PROJ-1',
            { jobParams: { customParams: {}, metadata: { contextId: 'static_agent' } } }
        );
        assert.equal(committed, true);
        var probes = calls.filter(function (call) { return call.command === 'git rev-parse --show-toplevel'; });
        assert.equal(probes.length, 0, 'an explicit workingDir needs no marker verification');
        var statusCalls = calls.filter(function (call) { return call.command === 'git status --porcelain'; });
        assert.equal(statusCalls.length, 1);
        assert.equal(statusCalls[0].workingDirectory, '/repo');
    });

    test('gh-1619 rework: PRESENT but UNREADABLE marker skips the checkpoint — never the job-dir fallback', function() {
        var calls = [];
        var handlers = {
            '.': function (command) {
                if (command === 'git status --porcelain') return ' M orchestration-file.txt\n';
                return '';
            }
        };
        var m = loadTimer({
            cli_execute_command: dirKeyedCliMock(calls, handlers)
        }, { markerUnreadable: true }); // exists, but file_read throws (EACCES / transient FS)

        var committed = m.autoCommitAndPush({}, 'PROJ-1619', {
            jobParams: { customParams: {}, metadata: { contextId: 'bug_development_dynamic_repo' } }
        });
        assert.equal(committed, false, 'an unreadable marker must skip, not fall back to the job dir');
        var mutating = calls.filter(function (call) { return isMutatingGitCall(call); });
        assert.equal(mutating.length, 0, 'the orchestration checkout must not be committed or pushed');
        var jobDirCalls = calls.filter(function (call) { return call.workingDirectory === '.'; });
        assert.equal(jobDirCalls.length, 0, 'the orchestration checkout must not even be probed');
    });

    test('gh-1619 rework: a marker pointing AT the orchestration checkout (".") is refused', function() {
        var calls = [];
        // The orchestration checkout itself: a repo root whose full flow answers
        // everything — WITHOUT the fix the tick really commits and pushes here.
        var m = loadTimer({
            cli_execute_command: dirKeyedCliMock(calls, {
                '.': dirtyCheckoutHandlers('.', '/job')
            })
        }, { marker: '.' });

        var committed = m.autoCommitAndPush({}, 'PROJ-1619', {
            jobParams: { customParams: {}, metadata: { contextId: 'bug_development_dynamic_repo' } }
        });
        assert.equal(committed, false, 'the marker must never re-enable checkpointing the orchestration checkout');
        var mutating = calls.filter(function (call) { return isMutatingGitCall(call); });
        assert.equal(mutating.length, 0, 'no WIP add/commit/push in the orchestration checkout');
    });

    test('gh-1619 rework: a marker escaping the job root (..) is refused', function() {
        var calls = [];
        // Canonical toplevel OUTSIDE the job root; the full flow would commit
        // and push there if containment were not enforced.
        var m = loadTimer({
            cli_execute_command: dirKeyedCliMock(calls,
                validDirtyTargetHandlers('../sibling-checkout', '/srv/sibling-checkout'))
        }, { marker: '../sibling-checkout' });

        var committed = m.autoCommitAndPush({}, 'PROJ-1619', {
            jobParams: { customParams: {}, metadata: { contextId: 'bug_development_dynamic_repo' } }
        });
        assert.equal(committed, false, 'a ..-escaping marker must not be checkpointed');
        var mutating = calls.filter(function (call) { return isMutatingGitCall(call); });
        assert.equal(mutating.length, 0, 'no add/commit/push outside the job checkout');
    });

    test('gh-1619 rework: an absolute marker outside the job root is refused', function() {
        var calls = [];
        var m = loadTimer({
            cli_execute_command: dirKeyedCliMock(calls,
                validDirtyTargetHandlers('/opt/other-checkout', '/opt/other-checkout'))
        }, { marker: '/opt/other-checkout' });

        var committed = m.autoCommitAndPush({}, 'PROJ-1619', {
            jobParams: { customParams: {}, metadata: { contextId: 'bug_development_dynamic_repo' } }
        });
        assert.equal(committed, false, 'an unrelated local checkout must not receive the WIP push');
        var mutating = calls.filter(function (call) { return isMutatingGitCall(call); });
        assert.equal(mutating.length, 0, 'no credential-bearing push to an arbitrary checkout');
    });

    test('gh-1619 rework: no job-root git repo — containment unprovable, skip (fail safe)', function() {
        var calls = [];
        var handlers = validDirtyTargetHandlers('dependencies/tgt', '/workspace/dependencies/tgt');
        handlers['.'] = function (command) {
            if (command === 'git rev-parse --show-toplevel') throw new Error('not a git repository');
            if (command === 'git status --porcelain') return ' M orchestration-file.txt\n';
            throw new Error('unexpected job-dir command: ' + command);
        };
        var m = loadTimer({
            cli_execute_command: dirKeyedCliMock(calls, handlers)
        }, { marker: 'dependencies/tgt' });

        var committed = m.autoCommitAndPush({}, 'PROJ-1619', {
            jobParams: { customParams: {}, metadata: { contextId: 'bug_development_dynamic_repo' } }
        });
        assert.equal(committed, false, 'containment cannot be proven against a repo-less job root');
        var mutating = calls.filter(function (call) { return isMutatingGitCall(call); });
        assert.equal(mutating.length, 0, 'no checkpoint without a provable containment anchor');
    });
});

suite('timerAutoCommitAndSave — gh-1619 pure helpers (marker + verification)', function() {

    test('resolveTimerWorkingDir: dynamic marker → marker dir; invalid marker → null workingDir; no marker → job-dir fallback', function() {
        var valid = loadTimer({
            cli_execute_command: function (args) {
                if (args.command === 'git rev-parse --show-toplevel') {
                    // gh-1619 rework: the target answers inside the job root,
                    // the job root answers for the containment guard.
                    return args.workingDirectory === '.' ? '/job' : '/job/dependencies/tgt';
                }
                if (args.command === 'git rev-parse --show-prefix') return '';
                throw new Error('unexpected: ' + args.command);
            }
        }, { marker: 'dependencies/tgt' });
        var dyn = valid.resolveTimerWorkingDir({});
        assert.equal(dyn.workingDir, 'dependencies/tgt');
        assert.equal(dyn.warned, false);
        assert.equal(dyn.skipReason, null);

        var invalid = loadTimer({
            cli_execute_command: function () { throw new Error('chdir: No such file or directory'); }
        }, { marker: 'dependencies/gone' });
        var bad = invalid.resolveTimerWorkingDir({});
        assert.equal(bad.workingDir, null, 'an unverifiable marker must not fall back to the job directory');
        assert.equal(bad.warned, true);
        assert.ok(bad.skipReason, 'the skip reason is surfaced for the log');

        var noMarker = loadTimer({});
        var fallback = noMarker.resolveTimerWorkingDir({});
        assert.equal(fallback.workingDir, '.');
        assert.equal(fallback.warned, true);
        assert.equal(fallback.skipReason, null);
    });

    test('resolveTimerWorkingDir: an unreadable-but-present marker takes the skip path (gh-1619 rework)', function() {
        var unreadable = loadTimer({}, { markerUnreadable: true });
        var res = unreadable.resolveTimerWorkingDir({});
        assert.equal(res.workingDir, null, 'unreadable marker must not fall back to the job directory');
        assert.equal(res.warned, true);
        assert.ok(res.skipReason, 'the skip reason names the unreadable marker');
        assert.ok(res.skipReason.indexOf('cannot be read') !== -1 || res.skipReason.indexOf('unreadable') !== -1,
            'skip reason should say the marker was unreadable: ' + res.skipReason);
    });

    test('readTargetWorkingDirMarker: ok / absent (missing or blank) / unreadable states', function() {
        var present = loadTimer({}, { marker: '  dependencies/x  \n' });
        var ok = present.readTargetWorkingDirMarker();
        assert.equal(ok.state, 'ok');
        assert.equal(ok.dir, 'dependencies/x');

        var blank = loadTimer({}, { marker: '   \n' });
        assert.equal(blank.readTargetWorkingDirMarker().state, 'absent');

        var absent = loadTimer({});
        assert.equal(absent.readTargetWorkingDirMarker().state, 'absent');

        var unreadable = loadTimer({}, { markerUnreadable: true });
        var bad = unreadable.readTargetWorkingDirMarker();
        assert.equal(bad.state, 'unreadable');
        assert.ok(bad.error, 'the read error is carried for the skip reason');

        // A failing file_exists probe must not read as "absent": treat as
        // present and let the read decide (fail-safe, gh-1619 rework).
        var existsBroken = loadTimer({
            file_exists: function () { throw new Error('fs hiccup'); }
        }, { marker: 'dependencies/y' });
        assert.equal(existsBroken.readTargetWorkingDirMarker().state, 'ok',
            'file_exists failure falls through to the read, which succeeds here');
    });

    test('orchestrationCheckoutGuardSkips: inside passes; equal and outside refuse; unanchored fails safe', function() {
        var anchored = loadTimer({
            cli_execute_command: function (args) {
                if (args.workingDirectory === '.' && args.command === 'git rev-parse --show-toplevel') return '/job';
                throw new Error('unexpected: ' + args.command);
            }
        });
        assert.equal(anchored.orchestrationCheckoutGuardSkips('/job/dependencies/tgt'), null);
        assert.ok(anchored.orchestrationCheckoutGuardSkips('/job'), 'equal to the orchestration checkout is refused');
        assert.ok(anchored.orchestrationCheckoutGuardSkips('/srv/elsewhere'), 'outside the job checkout is refused');
        assert.ok(anchored.orchestrationCheckoutGuardSkips('/job/../elsewhere'),
            'a textual prefix game must not pass containment');

        var unanchored = loadTimer({
            cli_execute_command: function () { throw new Error('not a git repository'); }
        });
        assert.ok(unanchored.orchestrationCheckoutGuardSkips('/workspace/dependencies/tgt'),
            'no job-root repo → containment unprovable → refuse');
    });

    test('verifyTargetWorkingDir: repo root passes; failed probe fails; non-empty show-prefix fails', function() {
        var root = loadTimer({
            cli_execute_command: function (args) {
                if (args.command === 'git rev-parse --show-toplevel') return '/srv/target';
                if (args.command === 'git rev-parse --show-prefix') return '';
                throw new Error('unexpected: ' + args.command);
            }
        });
        var ok = root.verifyTargetWorkingDir('dependencies/target');
        assert.equal(ok.ok, true);

        var broken = loadTimer({
            cli_execute_command: function () { throw new Error('dir missing'); }
        });
        var failed = broken.verifyTargetWorkingDir('dependencies/gone');
        assert.equal(failed.ok, false);
        assert.ok(failed.reason);

        var nested = loadTimer({
            cli_execute_command: function (args) {
                if (args.command === 'git rev-parse --show-toplevel') return '/job';
                if (args.command === 'git rev-parse --show-prefix') return 'dependencies/plain-dir/';
                throw new Error('unexpected: ' + args.command);
            }
        });
        var parentDiscovered = nested.verifyTargetWorkingDir('dependencies/plain-dir');
        assert.equal(parentDiscovered.ok, false, 'git walking up to a parent .git must fail verification');
        assert.ok(parentDiscovered.reason);
    });
});
