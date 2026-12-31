/**
 * Unit + bash integration tests for unified `flutter_agent_memory` sync:
 *   - `js/common/agentMemorySync.js` (rolling `ai/memory-sync` overlay + tag hint extraction + appendix generation)
 *   - `js/conditions/isAgentMemoryAvailable.js` (non-`fa` vs `fa` conditional prompt gate)
 *   - `js/sm/memoryBranchSync.js` (piggyback-after-merge + empty-queue landing, strict `.fah/memory/**` allowlist)
 *   - `js/preCliKnowledgeUpdateSetup.js` + `js/pushKnowledgeUpdate.js` (`#348` `knowledgeRepoDir` + rolling branch retry)
 *   - `js/preCliMemoryRevisitSetup.js` (scheduled `MemoryRevisitPass` pre-pass + task generation)
 *   - `scripts/persist-fa-memory.sh` (real git bare-remote test verifying rolling `ai/memory-sync` push & clean working tree)
 */

var memoryNoteScanner = loadModule('js/common/memoryNoteScanner.js');
var agentMemorySync = loadModule('js/common/agentMemorySync.js', makeRequire({ './memoryNoteScanner.js': memoryNoteScanner }));
var memoryBranchSync = loadModule('js/sm/memoryBranchSync.js');

suite('agentMemorySync — config, overlay, and tag-matched appendix', function() {

    test('resolveMemoryConfig defaults to .fah/memory and ai/memory-sync with piggyback mode', function() {
        var cfg = agentMemorySync.resolveMemoryConfig({}, {});
        assert.equal(cfg.enabled, true);
        assert.equal(cfg.memoryDir, '.fah/memory');
        assert.equal(cfg.agentMemoryPath, '.fah/memory');
        assert.equal(cfg.syncBranch, 'ai/memory-sync');
        assert.equal(cfg.syncMode, 'piggyback');
    });

    test('resolveMemoryConfig honors customParams.knowledgeRepoDir (#348) and sanitizes unsafe characters', function() {
        var cfg = agentMemorySync.resolveMemoryConfig({}, {
            knowledgeRepoDir: 'dependencies/shared-memory',
            knowledgeDir: '.fah/memory'
        });
        assert.equal(cfg.knowledgeRepoDir, 'dependencies/shared-memory');
        assert.equal(cfg.agentMemoryPath, 'dependencies/shared-memory/.fah/memory');

        var unsafe = agentMemorySync.resolveMemoryConfig({}, {
            knowledgeDir: '../outside;rm -rf /',
            memorySyncBranch: 'bad"branch'
        });
        assert.equal(unsafe.memoryDir, '.fah/memory');
        assert.equal(unsafe.syncBranch, 'ai/memory-sync');
    });

    test('overlayFromSyncBranch fetches ai/memory-sync, checks out .fah/memory, and unstages it', function() {
        var commands = [];
        var res = agentMemorySync.overlayFromSyncBranch(function(args) {
            commands.push(args.command);
            if (args.command.indexOf('git ls-tree') === 0) return '.fah/memory/MEMORY.md\n';
            return '';
        }, null, agentMemorySync.resolveMemoryConfig({}, {}));

        assert.equal(res.overlaid, true);
        assert.equal(commands.length, 4);
        assert.contains(commands[0], '+refs/heads/ai/memory-sync:refs/remotes/origin/ai/memory-sync');
        assert.contains(commands[1], 'git ls-tree --name-only');
        assert.contains(commands[2], 'git checkout "refs/remotes/origin/ai/memory-sync" -- ".fah/memory"');
        assert.contains(commands[3], 'git restore --staged -- ".fah/memory"');
    });

    test('overlayFromSyncBranch degrades cleanly when remote sync branch does not exist yet', function() {
        var res = agentMemorySync.overlayFromSyncBranch(function(args) {
            if (args.command.indexOf('git fetch') === 0) throw new Error('couldn\'t find remote ref');
            return '';
        }, null, agentMemorySync.resolveMemoryConfig({}, {}));
        assert.equal(res.overlaid, false);
        assert.equal(res.reason, 'no-remote-sync-branch');
    });

    test('overlayMemoryBranchAndPrepare materializes role-filtered hints and MEMORY.md overview', function() {
        var written = {};
        var res = agentMemorySync.overlayMemoryBranchAndPrepare({
            leg: 'dev',
            config: {},
            customParams: {},
            inputFolder: 'input/GH-100',
            contextHintText: 'headless timer jitter in agent_cli_lifecycle',
            exec: function(args) {
                if (args.command.indexOf('git fetch') === 0) throw new Error('no remote branch yet');
                if (args.command.indexOf('command -v agent_memory') === 0) return '/usr/local/bin/agent_memory\n';
                if (args.command.indexOf('agent_memory search-tags') === 0) {
                    return JSON.stringify([
                        { note: { text: 'Test sub-millisecond early timer wakes before due.', tags: ['test-gap', 'timers'] } },
                        { note: { text: 'Unrelated note without role tag.', tags: ['timers'] } }
                    ]);
                }
                return 'yes\n';
            },
            fileExists: function() { return true; },
            fileRead: function(opts) {
                if (opts.path.indexOf('MEMORY.md') !== -1) return '# Consolidated Skills\n- Always mock external HTTP.';
                return '';
            },
            fileWrite: function(opts) { written[opts.path] = opts.content; },
            fileDelete: function() {}
        });

        assert.equal(res.active, true);
        assert.equal(res.hasRoleHints, true);
        assert.ok(written['.dmtools/agent-memory-appendix.md'], 'should write runtime appendix');
        assert.contains(written['.dmtools/agent-memory-appendix.md'], 'test-gap, timers');
        assert.notContains(written['.dmtools/agent-memory-appendix.md'], 'Unrelated note without role tag');
        assert.contains(written['.dmtools/agent-memory-appendix.md'], 'Always mock external HTTP');
        assert.ok(written['input/GH-100/memory_hints.md'], 'should also write input folder hint');
    });

    test('overlayMemoryBranchAndPrepare handles disabled config, missing store, shell fallback, and ambient globals', function() {
        var deleted = [];
        var dis = agentMemorySync.overlayMemoryBranchAndPrepare({
            config: { memory: { enabled: false } },
            fileDelete: function(o) { deleted.push(o.path); },
            exec: function() { return ''; }
        });
        assert.equal(dis.active, false);
        assert.equal(deleted.length, 1);

        var noStore = agentMemorySync.overlayMemoryBranchAndPrepare({
            leg: 'review',
            workingDir: '/w',
            exec: function(a) {
                if (a.command.indexOf('git fetch') === 0) return '';
                if (a.command.indexOf('git ls-tree') === 0) return '';
                return '';
            },
            fileExists: function() { return false; },
            fileDelete: function(o) { deleted.push(o.path); }
        });
        assert.equal(noStore.active, false);
        assert.equal(noStore.reason, 'no-memory-store');

        // Fallback reset HEAD + shell store check + prepareLegFromAmbientGlobals
        var unstageFallback = agentMemorySync.overlayFromSyncBranch(function(a) {
            if (a.command.indexOf('git ls-tree') === 0) return '.fah/memory/MEMORY.md';
            if (a.command.indexOf('git restore') === 0) throw new Error('old git');
            return '';
        }, '/w', agentMemorySync.resolveMemoryConfig({}, {}));
        assert.equal(unstageFallback.overlaid, true);

        assert.equal(agentMemorySync.prepareLegFromAmbientGlobals('dev', { memory: { enabled: false } }, {}, null, null, '').active, false);
        var modScoped = loadModule('js/common/agentMemorySync.js', makeRequire({ './memoryNoteScanner.js': memoryNoteScanner }), {
            file_exists: function() { return true; },
            file_read: function() { return '# Mem'; },
            file_write: function() {},
            file_delete: function() {}
        });
        var amb = modScoped.prepareLegFromAmbientGlobals('review', {}, {}, null, null, 'diff timers 123 the', function(a) {
            if (a.command.indexOf('command -v') === 0) throw new Error('no bin');
            return 'yes\n';
        });
        assert.equal(amb.active, true);
    });
});

suite('isAgentMemoryAvailable condition — provider gating', function() {

    test('returns true for BOTH fa and non-fa providers when appendix file is materialized', function() {
        var cond = loadModule('js/conditions/isAgentMemoryAvailable.js', null, {
            file_read: function() { return '## Project Self-Learning Memory\n'; },
            file_exists: function() { return false; },
            cli_execute_command: function() { return 'fa'; }
        });
        assert.equal(cond.action({}), true);
        assert.equal(cond.action({ envVariables: { AI_AGENT_PROVIDER: 'fa' } }), true);
        assert.equal(cond.resolveProviderName({ envVariables: { AI_AGENT_PROVIDER: 'fa' } }), 'fa');
        assert.equal(cond.resolveProviderName({}), 'fa');
    });

    test('direct notes/*.md frontmatter scan extracts & ranks role/subsystem tags when agent_memory CLI is absent (fa runner)', function() {
        var written = {};
        var noteA = [
            '---',
            'rev: 1',
            'id: "n_1041_3ef6"',
            'tags: ["#note", "#source_agent", "review-watch", "ci", "workflow-classifier"]',
            '---',
            '',
            '# Note: n_1041_3ef6',
            '',
            'Always union body+comment markers unconditionally.',
            '',
            '**By:** [[agent]]'
        ].join('\n');
        var noteB = [
            '---',
            'rev: 1',
            'id: "n_1042_0001"',
            'tags: ["#note", "review-watch", "timers"]',
            '---',
            '',
            'Timer general review note.'
        ].join('\n');
        var noteSensitive = [
            '---',
            'id: "n_9999"',
            'sensitive: true',
            'tags: ["review-watch", "ci"]',
            '---',
            '',
            'Private contact note must never enter appendix.'
        ].join('\n');
        var res = agentMemorySync.overlayMemoryBranchAndPrepare({
            leg: 'review',
            config: {},
            customParams: {},
            inputFolder: 'input/GH-2872',
            contextHintText: 'scripts/ci_red_scopes.sh .github/workflows/ci.yml workflow-classifier',
            exec: function(args) {
                if (args.command.indexOf('command -v agent_memory') === 0) throw new Error('not installed on fa runner');
                if (args.command.indexOf('ls -1t ".fah/memory/notes"') === 0) {
                    return 'n_1042_0001.md\nn_1041_3ef6.md\nn_9999.md\nREADME.txt\n';
                }
                return 'yes\n';
            },
            fileExists: function() { return true; },
            fileRead: function(opts) {
                if (opts.path.indexOf('n_1041_3ef6.md') !== -1) return noteA;
                if (opts.path.indexOf('n_1042_0001.md') !== -1) return noteB;
                if (opts.path.indexOf('n_9999.md') !== -1) return noteSensitive;
                return '';
            },
            fileWrite: function(opts) { written[opts.path] = opts.content; },
            fileDelete: function() {}
        });
        assert.equal(res.active, true);
        assert.equal(res.hasRoleHints, true);
        var md = written['.dmtools/agent-memory-appendix.md'];
        assert.contains(md, 'id=n_1041_3ef6');
        assert.contains(md, 'Always union body+comment markers unconditionally.');
        assert.notContains(md, 'Private contact note');
        assert.ok(md.indexOf('n_1041_3ef6') < md.indexOf('n_1042_0001'),
            'subsystem-matched note (ci / workflow-classifier) must rank ahead of generic role-only note');
    });

    test('rejects YAML boolean variants of sensitive flag on both markdown scan and CLI JSON paths', function() {
        var variants = ['sensitive: True', 'sensitive: TRUE', 'sensitive: "true"', 'sensitive: \'yes\'', 'sensitive: on', 'private: true'];
        for (var i = 0; i < variants.length; i++) {
            var raw = ['---', 'id: "n_s"', variants[i], 'tags: ["review-watch"]', '---', '', 'Secret'].join('\n');
            assert.equal(agentMemorySync.parseMarkdownNoteContent(raw), null, 'must reject ' + variants[i]);
        }
        var cliJson = JSON.stringify([
            { note: { id: 'n_1', text: 'Leak via boolean', sensitive: true, tags: ['review-watch'] } },
            { note: { id: 'n_2', text: 'Leak via tag', tags: ['review-watch', '#sensitive'] } },
            { note: { id: 'n_3', text: 'Public rule', sensitive: false, tags: ['review-watch'] } }
        ]);
        var out = memoryNoteScanner.parseSearchTagsOutput(cliJson, ['review-watch'], []);
        assert.notContains(out, 'Leak');
        assert.contains(out, 'Public rule');
    });

    test('returns true for claude-code / copilot when appendix file is non-empty, false when absent', function() {
        var presentCond = loadModule('js/conditions/isAgentMemoryAvailable.js', null, {
            file_read: function() { return '## Project Self-Learning Memory\n'; },
            file_exists: function() { return false; },
            cli_execute_command: function() { return 'claude-code'; }
        });
        assert.equal(presentCond.action({}), true);

        var absentCond = loadModule('js/conditions/isAgentMemoryAvailable.js', null, {
            file_read: function() { throw new Error('ENOENT'); },
            file_exists: function() { return false; },
            cli_execute_command: function() { return 'copilot'; }
        });
        assert.equal(absentCond.action({}), false);
    });

    test('resolves workingDir from .dmtools-target-workingdir marker or params.workingDirectory', function() {
        var markerCond = loadModule('js/conditions/isAgentMemoryAvailable.js', null, {
            file_exists: function() { return true; },
            file_read: function(o) {
                if (o.path === '.dmtools-target-workingdir') return ' /custom/ws \n';
                if (o.path === '/custom/ws/.dmtools/agent-memory-appendix.md') return 'ok';
                return '';
            },
            cli_execute_command: function() { throw new Error('no cli'); }
        });
        assert.equal(markerCond.action({}), true);

        var paramCond = loadModule('js/conditions/isAgentMemoryAvailable.js', null, {
            file_exists: function() { return false; },
            file_read: function(o) { return o.path === '/p/.dmtools/agent-memory-appendix.md' ? 'ok' : ''; },
            cli_execute_command: function() { return ''; }
        });
        assert.equal(paramCond.action({ workingDirectory: '/p' }), true);
    });
});

suite('memoryBranchSync — piggyback & empty-queue landing without PRs', function() {

    test('shouldAttemptLanding defers when open product PRs exist and none merged this tick', function() {
        var policy = memoryBranchSync.resolveSyncPolicy({}, {});
        var hold = memoryBranchSync.shouldAttemptLanding(policy, 3, false);
        assert.equal(hold.allow, false);
        assert.equal(hold.reason, 'waiting-for-merge-or-empty-queue');
    });

    test('shouldAttemptLanding allows piggyback immediately after a product PR merge even when other PRs remain open', function() {
        var policy = memoryBranchSync.resolveSyncPolicy({}, {});
        var piggy = memoryBranchSync.shouldAttemptLanding(policy, 4, true);
        assert.equal(piggy.allow, true);
        assert.equal(piggy.trigger, 'piggyback-after-merge');
    });

    test('shouldAttemptLanding allows landing when 0 product PRs are open', function() {
        var policy = memoryBranchSync.resolveSyncPolicy({}, {});
        var empty = memoryBranchSync.shouldAttemptLanding(policy, 0, false);
        assert.equal(empty.allow, true);
        assert.equal(empty.trigger, 'empty-pr-queue');
    });

    test('allFilesWithinMemoryDir refuses any file outside .fah/memory/ (anti-smuggling security gate)', function() {
        var clean = memoryBranchSync.allFilesWithinMemoryDir([
            { filename: '.fah/memory/MEMORY.md' },
            { filename: '.fah/memory/notes/n_0001_ab12cd34.md' },
            { filename: '.fah/memory/deleted/n_0002_ff00aa11.md' }
        ], '.fah/memory');
        assert.equal(clean.ok, true);

        var poisoned = memoryBranchSync.allFilesWithinMemoryDir([
            { filename: '.fah/memory/MEMORY.md' },
            { filename: '.github/workflows/ci.yml' }
        ], '.fah/memory');
        assert.equal(poisoned.ok, false);
        assert.equal(poisoned.reason, 'forbidden-paths');
        assert.deepEqual(poisoned.offending, ['.github/workflows/ci.yml']);

        var traversal = memoryBranchSync.allFilesWithinMemoryDir([
            { filename: '.fah/memory/../../js/smAgent.js' }
        ], '.fah/memory');
        assert.equal(traversal.ok, false);
    });

    test('syncMemoryBranchIfEligible merges ai/memory-sync into main and deletes sync ref on piggyback', function() {
        var apiCalls = [];
        var res = memoryBranchSync.syncMemoryBranchIfEligible({
            dry: false,
            jobParams: {},
            exec: function(opts) {
                apiCalls.push(opts.command);
                if (opts.command.indexOf('/compare/') !== -1) {
                    return JSON.stringify({
                        status: 'ahead',
                        ahead_by: 2,
                        behind_by: 0,
                        head_sha: 'abc1234567890def',
                        total_commits: 2,
                        files: [{ filename: '.fah/memory/notes/n_1.md' }]
                    });
                }
                if (opts.command.indexOf('/merges') !== -1) {
                    return JSON.stringify({ sha: 'deadbeef1234567' });
                }
                return '';
            },
            listOpenPrs: function() { throw new Error('must not list PRs when justMergedPr=true'); },
            log: function() {},
            warn: function() {}
        }, { owner: 'IstiN', repo: 'dmtools-agents' }, {}, { justMergedPr: true });

        assert.equal(res.synced, true);
        assert.equal(res.trigger, 'piggyback-after-merge');
        assert.equal(apiCalls.length, 3);
        assert.contains(apiCalls[0], 'repos/IstiN/dmtools-agents/compare/main...ai%2Fmemory-sync');
        assert.contains(apiCalls[1], "head='abc1234567890def'");
        assert.contains(apiCalls[2], 'DELETE \'repos/IstiN/dmtools-agents/git/refs/heads/ai/memory-sync\'');
    });

    test('syncMemoryBranchIfEligible refuses merge when ai/memory-sync touches non-memory files', function() {
        var apiCalls = [];
        var warnings = [];
        var res = memoryBranchSync.syncMemoryBranchIfEligible({
            dry: false,
            jobParams: {},
            exec: function(opts) {
                apiCalls.push(opts.command);
                return JSON.stringify({
                    status: 'ahead',
                    ahead_by: 1,
                    total_commits: 1,
                    files: [{ filename: '.fah/memory/MEMORY.md' }, { filename: 'src/evil.js' }]
                });
            },
            listOpenPrs: function() { return '[]'; },
            log: function() {},
            warn: function(m) { warnings.push(m); }
        }, { owner: 'IstiN', repo: 'dmtools-agents' }, {}, { justMergedPr: false });

        assert.equal(res.synced, false);
        assert.equal(res.reason, 'forbidden-paths');
        assert.equal(apiCalls.length, 1, 'must NOT call /merges when forbidden paths exist');
        assert.ok(warnings.length === 1 && warnings[0].indexOf('REFUSED') !== -1);
    });

    test('syncMemoryBranchIfEligible refreshes diverged sync branch, re-verifies allowlist, and stamps required checks before base merge (live fah 409 fix)', function() {
        var apiCalls = [];
        var stamped = [];
        var compareCount = 0;
        var res = memoryBranchSync.syncMemoryBranchIfEligible({
            dry: false,
            jobParams: {},
            stampValidationChecks: function(ri, sha, status, conclusion) {
                stamped.push({ sha: sha, status: status, conclusion: conclusion });
            },
            exec: function(opts) {
                apiCalls.push(opts.command);
                if (opts.command.indexOf('/compare/') !== -1) {
                    compareCount++;
                    return JSON.stringify({
                        status: compareCount === 1 ? 'diverged' : 'ahead',
                        ahead_by: 5,
                        behind_by: compareCount === 1 ? 4 : 0,
                        head_sha: compareCount === 1 ? 'f9337e3f1836f48b' : 'aa11bb22cc33dd44',
                        total_commits: 5,
                        files: [{ filename: '.fah/memory/notes/n_1043.md' }]
                    });
                }
                if (opts.command.indexOf('base=\'ai/memory-sync\'') !== -1) {
                    return JSON.stringify({ sha: 'aa11bb22cc33dd44' });
                }
                if (opts.command.indexOf('base=\'main\'') !== -1) {
                    return JSON.stringify({ sha: '9988776655443322' });
                }
                return '';
            },
            listOpenPrs: function() { return '[]'; },
            log: function() {},
            warn: function() {}
        }, { owner: 'IstiN', repo: 'flutter_agent_harness' }, {}, { justMergedPr: true });

        assert.equal(res.synced, true);
        assert.equal(stamped.length, 1);
        assert.equal(stamped[0].sha, 'aa11bb22cc33dd44');
        assert.equal(stamped[0].status, 'completed');
        assert.equal(stamped[0].conclusion, 'success');
        assert.contains(apiCalls[1], "base='ai/memory-sync'");
        assert.contains(apiCalls[3], "head='aa11bb22cc33dd44'");
    });

    test('syncMemoryBranchIfEligible aborts after refresh if concurrent push introduced forbidden path on syncBranch', function() {
        var compareCount = 0;
        var stamped = [];
        var res = memoryBranchSync.syncMemoryBranchIfEligible({
            dry: false,
            jobParams: {},
            stampValidationChecks: function(ri, sha) { stamped.push(sha); },
            exec: function(opts) {
                if (opts.command.indexOf('/compare/') !== -1) {
                    compareCount++;
                    return JSON.stringify({
                        status: 'diverged',
                        ahead_by: 2,
                        behind_by: compareCount === 1 ? 1 : 0,
                        head_sha: 'bad12345',
                        files: compareCount === 1
                            ? [{ filename: '.fah/memory/MEMORY.md' }]
                            : [{ filename: '.fah/memory/MEMORY.md' }, { filename: 'lib/sneaky.dart' }]
                    });
                }
                return JSON.stringify({ sha: 'bad12345' });
            },
            listOpenPrs: function() { return '[]'; },
            log: function() {},
            warn: function() {}
        }, { owner: 'IstiN', repo: 'flutter_agent_harness' }, {}, { justMergedPr: true });

        assert.equal(res.synced, false);
        assert.equal(res.reason, 'forbidden-paths');
        assert.equal(stamped.length, 0, 'must never stamp checks when post-refresh allowlist fails');
    });

    test('syncMemoryBranchIfEligible handles merge API failure and non-fatal stamp error cleanly', function() {
        var warnings = [];
        var res = memoryBranchSync.syncMemoryBranchIfEligible({
            dry: false,
            jobParams: {},
            stampValidationChecks: function() { throw new Error('stamp 403'); },
            exec: function(opts) {
                if (opts.command.indexOf('/compare/') !== -1) {
                    return JSON.stringify({
                        status: 'ahead',
                        ahead_by: 1,
                        behind_by: 0,
                        head_sha: '1122334455',
                        files: [{ filename: '.fah/memory/MEMORY.md' }]
                    });
                }
                if (opts.command.indexOf('/merges') !== -1) {
                    throw new Error('HTTP 409');
                }
                return '{}';
            },
            listOpenPrs: function() { return '[]'; },
            log: function() {},
            warn: function(m) { warnings.push(m); }
        }, { owner: 'IstiN', repo: 'flutter_agent_harness' }, {}, { justMergedPr: true });

        assert.equal(res.synced, false);
        assert.equal(res.reason, 'merge-failed');
        assert.equal(warnings.length, 2);
    });

    test('syncMemoryBranchIfEligible re-verifies allowlist when behind_by is absent in compare payload', function() {
        var compareCount = 0;
        var apiCalls = [];
        var res = memoryBranchSync.syncMemoryBranchIfEligible({
            dry: false,
            jobParams: {},
            exec: function(opts) {
                apiCalls.push(opts.command);
                if (opts.command.indexOf('/compare/') !== -1) {
                    compareCount++;
                    return JSON.stringify({
                        status: 'ahead',
                        ahead_by: 1,
                        head_sha: 'ccddeeff00112233',
                        files: [{ filename: '.fah/memory/MEMORY.md' }]
                    });
                }
                return JSON.stringify({ sha: 'ccddeeff00112233' });
            },
            listOpenPrs: function() { return '[]'; },
            log: function() {},
            warn: function() {}
        }, { owner: 'IstiN', repo: 'flutter_agent_harness' }, {}, { justMergedPr: true });

        assert.equal(res.synced, true);
        assert.equal(compareCount, 2, 'missing behind_by triggers refresh + post-refresh recheck (fail-closed)');
        assert.contains(apiCalls[apiCalls.length - 2], "head='ccddeeff00112233'");
    });
});

suite('preCliKnowledgeUpdateSetup & pushKnowledgeUpdate — #348 knowledgeRepoDir + rolling branch', function() {

    test('preCliKnowledgeUpdateSetup prefixes knowledgeRepoDir for agent target path (#348)', function() {
        var writes = [];
        var mod = loadModule(
            'js/preCliKnowledgeUpdateSetup.js',
            makeRequire({
                './configLoader.js': { loadProjectConfig: function() { return {}; }, createScm: function() { return {}; } },
                './common/githubHelpers.js': { writePRContext: function() {} }
            }),
            { file_write: function(o) { writes.push(o); } }
        );
        var result = mod.action({
            inputFolderPath: 'input/pr_knowledge_update',
            customParams: {
                knowledgeRepoDir: 'dependencies/team-memory',
                knowledgeDir: '.fah/memory',
                diffText: 'diff --git a/a.js b/a.js',
                prNumber: '88'
            }
        });
        assert.equal(result.success, true);
        assert.equal(result.knowledgeRepoDir, 'dependencies/team-memory');
        assert.equal(result.agentKnowledgePath, 'dependencies/team-memory/.fah/memory');
        assert.contains(writes[0].content, '`dependencies/team-memory/.fah/memory`');
    });

    test('pushKnowledgeUpdate pushes .fah/memory in rolling mode with rebase retry on push race', function() {
        var calls = [];
        var pushAttempts = 0;
        var branchSetupReal = loadModule('js/common/branchSetup.js');
        var mod = loadModule(
            'js/pushKnowledgeUpdate.js',
            makeRequire({
                './configLoader.js': { loadProjectConfig: function() { return {}; } },
                './config.js': configModule,
                './common/branchSetup.js': branchSetupReal
            }),
            {
                cli_execute_command: function(opts) {
                    calls.push(opts.command);
                    if (opts.command.indexOf('status --porcelain') !== -1) return ' M .fah/memory/MEMORY.md\n';
                    if (opts.command.indexOf('push origin HEAD:refs/heads/ai/memory-sync') !== -1) {
                        pushAttempts++;
                        if (pushAttempts === 1) throw new Error('non-fast-forward');
                        return 'To origin\n * [new branch] HEAD -> ai/memory-sync';
                    }
                    return '';
                }
            }
        );

        var res = mod.action({
            inputFolderPath: 'input/pr_knowledge_update',
            customParams: { knowledgeDir: '.fah/memory', prNumber: '99' }
        });
        assert.equal(res.success, true);
        assert.equal(res.commitMode, 'rolling');
        assert.equal(res.branchName, 'ai/memory-sync');
        assert.equal(pushAttempts, 2, 'should retry after fetch+rebase');
        assert.ok(calls.some(function(c) { return c.indexOf('rebase "refs/remotes/origin/ai/memory-sync"') !== -1; }));
    });

    test('pushKnowledgeUpdate scopes git -C to knowledgeRepoDir when set (#348)', function() {
        var calls = [];
        var branchSetupReal = loadModule('js/common/branchSetup.js');
        var mod = loadModule(
            'js/pushKnowledgeUpdate.js',
            makeRequire({
                './configLoader.js': { loadProjectConfig: function() { return {}; } },
                './config.js': configModule,
                './common/branchSetup.js': branchSetupReal
            }),
            {
                cli_execute_command: function(opts) {
                    calls.push(opts.command);
                    if (opts.command.indexOf('status --porcelain') !== -1) return ' M .fah/memory/notes/n_1.md\n';
                    return '';
                }
            }
        );

        var res = mod.action({
            inputFolderPath: 'input/pr_knowledge_update',
            customParams: { knowledgeRepoDir: 'deps/mem', knowledgeDir: '.fah/memory', commitMode: 'rolling', prNumber: '12' }
        });
        assert.equal(res.success, true);
        assert.equal(res.knowledgeRepoDir, 'deps/mem');
        assert.ok(calls.every(function(c) { return c.indexOf('git -C "deps/mem" ') === 0; }),
            'every git command must be scoped to knowledgeRepoDir via git -C');
    });
});

suite('preCliMemoryRevisitSetup — weekly revisit pre-pass', function() {

    test('runs agent_memory memory revisit --apply --json when store and CLI exist', function() {
        var calls = [];
        var writes = [];
        var mod = loadModule(
            'js/preCliMemoryRevisitSetup.js',
            makeRequire({
                './configLoader.js': { loadProjectConfig: function() { return {}; } }
            }),
            {
                cli_execute_command: function(opts) {
                    calls.push(opts.command);
                    if (opts.command.indexOf('git fetch') === 0) throw new Error('no sync branch');
                    if (opts.command.indexOf('agent_memory memory revisit') === 0) {
                        return '{"kept":10,"removals":[],"applied":0}';
                    }
                    return 'yes\n';
                },
                file_exists: function() { return true; },
                file_write: function(o) { writes.push(o); }
            }
        );

        var res = mod.action({
            inputFolderPath: 'input/memory_revisit',
            customParams: { staleDays: 45 }
        });
        assert.equal(res.success, true);
        assert.equal(res.deterministicPassRan, true);
        assert.ok(calls.some(function(c) { return c.indexOf('agent_memory memory revisit -o ".fah/memory" --stale-days 45 --apply --json') !== -1; }));
        assert.equal(writes.length, 1);
        assert.contains(writes[0].content, 'executed (`--apply`)');
    });

    test('handles missing store, missing binary, dryRun landing, empty-queue landing, and non-github no-op', function() {
        var writes = [];
        var modNoStore = loadModule(
            'js/preCliMemoryRevisitSetup.js',
            makeRequire({ './configLoader.js': { loadProjectConfig: function() { return {}; } } }),
            {
                cli_execute_command: function() { return ''; },
                file_exists: function() { return false; },
                file_write: function(o) { writes.push(o); }
            }
        );
        var rSkip = modNoStore.action({});
        assert.equal(rSkip.skipped, true);
        assert.contains(writes[0].content, 'nothing to do');

        var modNoBin = loadModule(
            'js/preCliMemoryRevisitSetup.js',
            makeRequire({ './configLoader.js': { loadProjectConfig: function() { return {}; } } }),
            {
                cli_execute_command: function(o) {
                    if (o.command.indexOf('command -v') === 0) throw new Error('missing');
                    return 'yes';
                },
                file_exists: function() { return true; },
                file_write: function(o) { writes.push(o); }
            }
        );
        var rNoBin = modNoBin.action({ jobParams: { customParams: {} } });
        assert.equal(rNoBin.success, true);
        assert.equal(rNoBin.deterministicPassRan, false);

        // memoryBranchSync dryRun, empty-queue countOpenProductPrs, nothing-ahead, and syncEndOfTickForGitHub
        assert.equal(memoryBranchSync.syncEndOfTickForGitHub({ smForge: 'gitlab' }, {}, {}, null).synced, false);
        var dryRes = memoryBranchSync.syncMemoryBranchIfEligible({
            dry: true,
            jobParams: {},
            exec: function() {
                return JSON.stringify({ ahead_by: 1, files: [{ filename: '.fah/memory/MEMORY.md' }] });
            },
            listOpenPrs: function() {
                return JSON.stringify([{ head: { ref: 'ai/memory-sync' } }]);
            },
            log: function() {},
            warn: function() {}
        }, { owner: 'o', repo: 'r' }, {}, {});
        assert.equal(dryRes.synced, true);
        assert.equal(dryRes.dryRun, true);
        assert.equal(dryRes.trigger, 'empty-pr-queue');

        var zeroAhead = memoryBranchSync.syncMemoryBranchIfEligible({
            dry: false,
            jobParams: { memorySyncMode: 'immediate' },
            exec: function() { return JSON.stringify({ ahead_by: 0, files: [] }); },
            log: function() {},
            warn: function() {}
        }, { owner: 'o', repo: 'r' }, {}, {});
        assert.equal(zeroAhead.synced, false);
        assert.equal(zeroAhead.reason, 'nothing-ahead');
    });
});

if (typeof require === 'function') {
    var cp = null;
    try { cp = require('child_process'); } catch (e) { cp = null; }
    if (cp && typeof cp.execFileSync === 'function') {
        suite('persist-fa-memory.sh — real git rolling branch integration', function() {
            test('pushes .fah/memory deltas to origin/ai/memory-sync without touching main or feature branch', function() {
                var out = cp.execFileSync('bash', ['-c', [
                    'set -euo pipefail',
                    'TMP="$(mktemp -d)"',
                    'trap "rm -rf \\"$TMP\\"" EXIT',
                    'git init -q --bare "$TMP/origin.git"',
                    'git init -q -b main "$TMP/ws"',
                    'git -C "$TMP/ws" config user.email t@t',
                    'git -C "$TMP/ws" config user.name t',
                    'echo "hello" > "$TMP/ws/README.md"',
                    'git -C "$TMP/ws" add README.md && git -C "$TMP/ws" commit -qm init',
                    'git -C "$TMP/ws" remote add origin "$TMP/origin.git"',
                    'git -C "$TMP/ws" push -q origin main',
                    'git -C "$TMP/ws" checkout -qb ai/gh-500',
                    'mkdir -p "$TMP/ws/.fah/memory/notes" "$TMP/kit/factory-kit/kit"',
                    'printf "#!/usr/bin/env bash\\nexit 0\\n" > "$TMP/kit/factory-kit/kit/install-source-git-credentials.sh"',
                    'printf "note 1\\n" > "$TMP/ws/.fah/memory/notes/n_0001.md"',
                    '(cd "$TMP/ws" && RUNNER_TEMP="$TMP/kit" FACTORY_ROOT="$PWD" bash -e "' + process.cwd() + '/scripts/persist-fa-memory.sh")',
                    'echo "SYNC_REF=$(git -C "$TMP/origin.git" rev-parse --verify refs/heads/ai/memory-sync)"',
                    'echo "SYNC_FILES=$(git -C "$TMP/origin.git" ls-tree -r --name-only refs/heads/ai/memory-sync | tr "\\n" ",")"',
                    'echo "MAIN_FILES=$(git -C "$TMP/origin.git" ls-tree -r --name-only refs/heads/main | tr "\\n" ",")"',
                    'echo "WS_STATUS=$(git -C "$TMP/ws" status --porcelain)"'
                ].join('\n')], { encoding: 'utf8' });

                assert.contains(out, 'fa project memory synced to ai/memory-sync');
                assert.contains(out, 'SYNC_FILES=.fah/memory/notes/n_0001.md,README.md,');
                assert.contains(out, 'MAIN_FILES=README.md,');
                assert.contains(out, 'WS_STATUS=\n');
            });
        });
    }
}
