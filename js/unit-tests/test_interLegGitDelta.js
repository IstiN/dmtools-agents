/**
 * Unit & integration tests for js/common/interLegGitDelta.js and its wiring
 * across preCliReworkSetup, pushReworkChanges, developTicketAndCreatePR, and
 * sessionDelta / fa.sh.
 */

var sessionDeltaMod = loadModule('js/common/sessionDelta.js');
var wipSquashMod = loadModule('js/common/wipSquash.js');
var interLegGitDelta = loadModule(
    'js/common/interLegGitDelta.js',
    makeRequire({
        './sessionDelta.js': sessionDeltaMod,
        './wipSquash.js': wipSquashMod
    })
);

function makeMemoryEnv(initialFiles, gitHandler) {
    var files = Object.assign({}, initialFiles || {});
    var commands = [];
    return {
        files: files,
        commands: commands,
        readFile: function (p) {
            return Object.prototype.hasOwnProperty.call(files, p) ? files[p] : null;
        },
        writeFile: function (p, c) {
            files[p] = String(c);
            return true;
        },
        listFiles: function (dir) {
            var prefix = String(dir || '').replace(/\/+$/, '') + '/';
            return Object.keys(files).filter(function (k) {
                return k.indexOf(prefix) === 0 && k.substring(prefix.length).indexOf('/') === -1;
            });
        },
        runCommand: function (cmd) {
            commands.push(cmd);
            return gitHandler ? gitHandler(cmd) : '';
        }
    };
}

suite('interLegGitDelta — recordFinalizedHead & readLastFinalizedHead', function () {
    var SHA_A = '1111111111111111111111111111111111111111';
    var SHA_B = '2222222222222222222222222222222222222222';

    test('records explicit headSha in sessionStateDir and reads it back cleanly', function () {
        var mem = makeMemoryEnv();
        var ctx = {
            sessionStateDir: '/sess/dev-write',
            headSha: SHA_A,
            readFile: mem.readFile,
            writeFile: mem.writeFile
        };
        var rec = interLegGitDelta.recordFinalizedHead(ctx);
        assert.equal(rec.recorded, true);
        assert.equal(rec.headSha, SHA_A);
        assert.equal(rec.path, '/sess/dev-write/.last-finalized-head.txt');
        assert.equal(interLegGitDelta.readLastFinalizedHead(ctx), SHA_A);
    });

    test('probes git rev-parse HEAD when headSha is omitted, stripping CLI noise', function () {
        var mem = makeMemoryEnv({}, function (cmd) {
            if (cmd === 'git rev-parse HEAD') {
                return 'Script started\nwarning: redirecting\n' + SHA_B + '\nScript done\n';
            }
            return '';
        });
        var ctx = {
            sessionStateDir: '/sess/dev-write/',
            readFile: mem.readFile,
            writeFile: mem.writeFile,
            runCommand: mem.runCommand
        };
        var rec = interLegGitDelta.recordFinalizedHead(ctx);
        assert.equal(rec.recorded, true);
        assert.equal(rec.headSha, SHA_B);
        assert.equal(interLegGitDelta.readLastFinalizedHead(ctx), SHA_B);
    });

    test('returns recorded=false when HEAD probe fails or returns non-SHA', function () {
        var mem = makeMemoryEnv({}, function () {
            throw new Error('not a git repo');
        });
        var rec = interLegGitDelta.recordFinalizedHead({
            sessionStateDir: '/sess/dev-write',
            readFile: mem.readFile,
            writeFile: mem.writeFile,
            runCommand: mem.runCommand
        });
        assert.equal(rec.recorded, false);
        assert.equal(rec.headSha, null);
        assert.equal(interLegGitDelta.readLastFinalizedHead({
            sessionStateDir: '/sess/dev-write',
            readFile: function () { return 'not-a-sha'; }
        }), null);
    });
});

suite('interLegGitDelta — prepareInterLegBranchChanges & sessionDelta integration', function () {
    var SHA_1 = 'aaaaaaa111111111111111111111111111111111';
    var SHA_2 = 'bbbbbbb222222222222222222222222222222222';
    var SHA_3 = 'ccccccc333333333333333333333333333333333';

    test('no-ops when inputFolder missing, no prior marker, or HEAD unchanged since post-action', function () {
        assert.equal(interLegGitDelta.prepareInterLegBranchChanges({}).reason, 'missing-input-folder');

        var memNoPrior = makeMemoryEnv();
        var r1 = interLegGitDelta.prepareInterLegBranchChanges({
            inputFolder: 'input/pr-42',
            sessionStateDir: '/sess',
            headSha: SHA_1,
            readFile: memNoPrior.readFile,
            writeFile: memNoPrior.writeFile
        });
        assert.equal(r1.changed, false);
        assert.equal(r1.reason, 'no-prior-finalized-head');
        assert.equal(memNoPrior.files['input/pr-42/branch_changes_since_last_leg.md'], undefined);

        var memSame = makeMemoryEnv({ '/sess/.last-finalized-head.txt': SHA_1 + '\n' });
        var r2 = interLegGitDelta.prepareInterLegBranchChanges({
            inputFolder: 'input/pr-42',
            sessionStateDir: '/sess',
            headSha: SHA_1,
            readFile: memSame.readFile,
            writeFile: memSame.writeFile
        });
        assert.equal(r2.changed, false);
        assert.equal(r2.reason, 'unchanged');
        assert.equal(memSame.files['input/pr-42/branch_changes_since_last_leg.md'], undefined);

        var memNoHead = makeMemoryEnv({ '/sess/.last-finalized-head.txt': SHA_1 + '\n' }, function () {
            return '';
        });
        var r3 = interLegGitDelta.prepareInterLegBranchChanges({
            inputFolder: 'input/pr-42',
            sessionStateDir: '/sess',
            readFile: memNoHead.readFile,
            writeFile: memNoHead.writeFile,
            runCommand: memNoHead.runCommand
        });
        assert.equal(r3.changed, false);
        assert.equal(r3.reason, 'missing-current-head');
    });

    test('writes branch_changes_since_last_leg.md when commits landed after last post-action and surfaces in session_delta.md', function () {
        var mem = makeMemoryEnv({
            '/sess/run.jsonl': '{"id":1}\n',
            '/sess/.last-finalized-head.txt': SHA_1 + '\n',
            '/sess/.session-input-manifest.json': JSON.stringify({
                schemaVersion: 1,
                headSha: SHA_1,
                files: {
                    'pr_info.md': { hash: sessionDeltaMod.hashContent('info'), size: 4 }
                },
                comments: [],
                labels: []
            }),
            'input/pr-42/pr_info.md': 'info'
        }, function (cmd) {
            if (cmd.indexOf('git merge-base --is-ancestor') === 0) return '';
            if (cmd.indexOf('git log --oneline') === 0) {
                return 'bbbbbbb2 Merge branch \'main\' into ai/gh-42\nwarning: legit subject starting with warning:\n';
            }
            if (cmd.indexOf('git diff --stat') === 0) {
                return ' lib/foo.dart | 4 ++--\n 1 file changed, 2 insertions(+), 2 deletions(-)';
            }
            return '';
        });

        var ctx = {
            inputFolder: 'input/pr-42',
            sessionStateDir: '/sess',
            headSha: SHA_2,
            readFile: mem.readFile,
            writeFile: mem.writeFile,
            listFiles: mem.listFiles,
            runCommand: mem.runCommand
        };

        var res = interLegGitDelta.prepareInterLegBranchChanges(ctx);
        assert.equal(res.changed, true);
        assert.equal(res.fromSha, SHA_1);
        assert.equal(res.toSha, SHA_2);
        assert.equal(res.commits.length, 2);

        var writtenMd = mem.files['input/pr-42/branch_changes_since_last_leg.md'];
        assert.ok(writtenMd.indexOf('warning: legit subject starting with warning:') !== -1);
        assert.ok(writtenMd.indexOf('lib/foo.dart | 4 ++--') !== -1);
        assert.ok(writtenMd.indexOf('Do NOT run `git log`') !== -1);

        // sessionDelta picks up branch_changes_since_last_leg.md as NEW and ignores .last-finalized-head.txt
        assert.equal(sessionDeltaMod.hasActiveSessionOnDisk({
            sessionStateDir: '/only-marker',
            listFiles: function () { return ['/only-marker/.last-finalized-head.txt']; },
            readFile: function () { return null; }
        }), false, '.last-finalized-head.txt alone must not count as an active transcript');

        var deltaRes = sessionDeltaMod.prepareLegSessionDelta(ctx);
        assert.equal(deltaRes.mode, 'DELTA');
        assert.ok(deltaRes.delta.files.added.indexOf('branch_changes_since_last_leg.md') !== -1,
            'session_delta.md must list branch_changes_since_last_leg.md under NEW files');
    });

    test('handles force-pushed / non-linear history gracefully and truncates huge diff stats', function () {
        var hugeStat = new Array(4500).join('x');
        var memNonLinear = makeMemoryEnv({
            '/sess/.last-finalized-head.txt': SHA_2 + '\n'
        }, function (cmd) {
            if (cmd.indexOf('git merge-base --is-ancestor') === 0) {
                throw new Error('non-zero exit');
            }
            if (cmd.indexOf('...') !== -1) return '';
            if (cmd.indexOf('-n 5') !== -1) return 'ccccccc3 force-updated commit';
            return '';
        });

        var nonLinearRes = interLegGitDelta.prepareInterLegBranchChanges({
            inputFolder: 'input/pr-42',
            sessionStateDir: '/sess',
            headSha: SHA_3,
            readFile: memNonLinear.readFile,
            writeFile: memNonLinear.writeFile,
            runCommand: memNonLinear.runCommand
        });
        assert.equal(nonLinearRes.changed, true);
        assert.ok(nonLinearRes.markdown.indexOf('force-updated') !== -1);
        assert.ok(nonLinearRes.markdown.indexOf('ccccccc3 force-updated commit') !== -1);

        var statOut = interLegGitDelta.collectRangeDiffStat(SHA_1, SHA_2, {
            runCommand: function () { return hugeStat; }
        });
        assert.ok(statOut.indexOf('... (truncated)') !== -1);
        assert.equal(interLegGitDelta.renderBranchChangesMd(null), '');
        assert.equal(interLegGitDelta.inspectInterLegChanges('bad', SHA_2, {}), null);
    });

    test('global dmtools bridge fallback paths (file_read, file_write, cli_execute_command) work when callbacks omitted', function () {
        var store = { '.dmtools/fa-sessions/acme-app/gh-7/dev-write/.last-finalized-head.txt': SHA_1 + '\n' };
        var bridgedMocks = {
            file_read: function (args) {
                if (args.path === 'throw-read') throw new Error('read err');
                return store[args.path] || null;
            },
            file_write: function (args) {
                if (args.path.indexOf('throw-write') !== -1) throw new Error('write err');
                store[args.path] = args.content;
            },
            cli_execute_command: function (args) {
                if (args.command === 'git rev-parse HEAD') return SHA_2;
                if (args.command.indexOf('git merge-base') === 0) return '';
                if (args.command.indexOf('git log') === 0) throw new Error('log err');
                if (args.command.indexOf('git diff') === 0) throw new Error('diff err');
                return '';
            }
        };
        var bridgedSessionDelta = loadModule('js/common/sessionDelta.js', null, bridgedMocks);
        var bridged = loadModule(
            'js/common/interLegGitDelta.js',
            makeRequire({
                './sessionDelta.js': bridgedSessionDelta,
                './wipSquash.js': wipSquashMod
            }),
            bridgedMocks
        );

        var prepared = bridged.prepareInterLegBranchChanges({
            inputFolder: 'input/gh-7',
            ticketKey: 'gh-7',
            repo: 'acme/app',
            workingDir: '/repo',
            env: {
                FA_SESSION_ROOT: '',
                COPILOT_HOME: '',
                KIMI_CODE_HOME: '',
                CURSOR_SESSION_CACHE_PATH: '',
                GITHUB_WORKSPACE: ''
            }
        });
        assert.equal(prepared.changed, true);
        assert.ok(store['input/gh-7/branch_changes_since_last_leg.md']);

        var failWrite = bridged.recordFinalizedHead({
            sessionStateDir: 'throw-write',
            headSha: SHA_2
        });
        assert.equal(failWrite.recorded, false);
        assert.equal(bridged.readLastFinalizedHead({ sessionStateDir: 'missing-dir' }), null);
    });

    test('prepareReworkSessionAndGitDelta resolves local HEAD, isolates sub-step errors, and no-ops on null ctx', function () {
        assert.doesNotThrow(function () {
            interLegGitDelta.prepareReworkSessionAndGitDelta(null);
        });

        var capturedCtx = null;
        var mem = makeMemoryEnv({
            '/sess/.last-finalized-head.txt': SHA_1 + '\n'
        }, function (cmd) {
            if (cmd === 'git rev-parse HEAD') return SHA_2;
            if (cmd.indexOf('git merge-base') === 0) return '';
            if (cmd.indexOf('git log') === 0) return 'bbbbbbb2 Merge main';
            return '';
        });
        interLegGitDelta.prepareReworkSessionAndGitDelta({
            inputFolder: 'input/pr-9',
            sessionStateDir: '/sess',
            headSha: SHA_1,
            readFile: mem.readFile,
            writeFile: mem.writeFile,
            runCommand: mem.runCommand
        }, {
            prepareLegSessionDelta: function (c) {
                capturedCtx = c;
                throw new Error('delta boom');
            }
        });
        assert.ok(capturedCtx);
        assert.equal(capturedCtx.headSha, SHA_2);
        assert.ok(mem.files['input/pr-9/branch_changes_since_last_leg.md']);

        // Throw inside prepareInterLegBranchChanges (e.g. readFile throws) is swallowed too
        assert.doesNotThrow(function () {
            interLegGitDelta.prepareReworkSessionAndGitDelta({
                inputFolder: 'input/pr-9',
                sessionStateDir: '/sess',
                headSha: SHA_2,
                readFile: function () { throw new Error('read boom'); }
            }, {});
        });
    });

    test('resolveRepoFromCtx derives owner/repo from prUrl and targetRepository, and failed write logs warning', function () {
        assert.equal(interLegGitDelta.resolveRepoFromCtx(null), '');
        assert.equal(interLegGitDelta.resolveRepoFromCtx({ repo: 'a/b' }), 'a/b');
        assert.equal(
            interLegGitDelta.resolveRepoFromCtx({ prUrl: 'https://github.com/IstiN/dmtools-agents/pull/1578' }),
            'IstiN/dmtools-agents'
        );
        assert.equal(
            interLegGitDelta.resolveRepoFromCtx({ customParams: { targetRepository: { owner: 'org', repo: 'svc' } } }),
            'org/svc'
        );
        assert.equal(interLegGitDelta.resolveRepoFromCtx({ customParams: {} }), '');

        var markerPath = interLegGitDelta.resolveMarkerPath({
            ticketKey: 'gh-10',
            prUrl: 'https://github.com/IstiN/dmtools-agents/pull/1578',
            env: {
                FA_SESSION_ROOT: '',
                COPILOT_HOME: '',
                KIMI_CODE_HOME: '',
                CURSOR_SESSION_CACHE_PATH: '',
                GITHUB_WORKSPACE: ''
            }
        });
        assert.equal(markerPath, '.dmtools/fa-sessions/istin-dmtools-agents/gh-10/dev-write/.last-finalized-head.txt');

        var resWarn = interLegGitDelta.prepareInterLegBranchChanges({
            inputFolder: 'input/pr-42',
            sessionStateDir: '/sess',
            headSha: SHA_2,
            readFile: function () { return SHA_1 + '\n'; },
            writeFile: function () { return false; },
            runCommand: function () { return ''; }
        });
        assert.equal(resWarn.changed, true);
    });
});
