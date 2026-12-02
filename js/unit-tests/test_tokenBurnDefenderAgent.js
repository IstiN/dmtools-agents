/**
 * Unit tests for js/tokenBurnDefender.js (JSRunner entry) and
 * js/common/tokenBurnIo.js (the dmtools-globals transport).
 *
 * Pins: the four-layer config resolution (defaults < JSON block <
 * jobParamPatches patch < project section, deepMerge semantics), repo
 * resolution, the action flow (probe → reaction → verdict write), the
 * decorative-token skip, dryRun, and every io adapter payload shape.
 * ALL dmtools/github globals are mocked; .dmtools/config discovery is
 * blocked by stubbing configLoader.loadProjectConfig.
 */
/* global suite, test, assert, loadModule, makeRequire */

// Real pure modules; configLoader is stubbed (config discovery must never
// reach a parent repo), but its REAL deepMerge powers the resolution chain.
var realConfigLoader = loadModule('js/configLoader.js', makeRequire({}), {});
var realStrikeBuild = loadModule('js/common/tokenBurnStrikeBuild.js', makeRequire({}), {});
var realEvalRows = loadModule('js/common/tokenBurnEvalRows.js', makeRequire({}), {});
var realEval = loadModule('js/common/tokenBurnEval.js',
    makeRequire({ './tokenBurnEvalRows.js': realEvalRows }), {});
var realLandingEvidence = loadModule('js/common/tokenBurnLandingEvidence.js',
    makeRequire({ './tokenBurnEval.js': realEval }), {});
var realPredicates = loadModule('js/common/tokenBurnPredicates.js',
    makeRequire({
        './tokenBurnEval.js': realEval,
        './tokenBurnStrikeBuild.js': realStrikeBuild,
        './tokenBurnLandingEvidence.js': realLandingEvidence
    }), {});
var realReaction = loadModule('js/common/tokenBurnReaction.js', makeRequire({}), {});
var realIo = loadModule('js/common/tokenBurnIo.js', makeRequire({ './mcpParse.js':
    loadModule('js/common/mcpParse.js', makeRequire({}), {}) }), {});

var NOW = Date.parse('2026-12-01T12:00:00Z');

function makeEntry(projectConfig, configLoaderOverrides) {
    var written = [];
    var stub = {
        loadProjectConfig: function () { return projectConfig || {}; },
        resolveInstructions: function (agentName, dflt, config) {
            var patches = config && config.jobParamPatches;
            return { jobParamPatch: (patches && patches[agentName]) || null };
        },
        deepMerge: realConfigLoader.deepMerge
    };
    for (var k in (configLoaderOverrides || {})) {
        if (configLoaderOverrides.hasOwnProperty(k)) stub[k] = configLoaderOverrides[k];
    }
    var entry = loadModule('js/tokenBurnDefender.js', makeRequire({
        './configLoader.js': stub,
        './common/tokenBurnEval.js': realEval,
        './common/tokenBurnPredicates.js': realPredicates,
        './common/tokenBurnReaction.js': realReaction,
        './common/tokenBurnIo.js': realIo,
        './common/mergeObjects.js': loadModule('js/common/mergeObjects.js', makeRequire({}), {})
    }), { file_write: function (args) { written.push(args); return null; } });
    return { entry: entry, written: written };
}

function iso(minuteOffsetFromNow) {
    return new Date(NOW + minuteOffsetFromNow * 60000).toISOString();
}

function run(id, key, leg, conclusion, startMin, endMin) {
    return {
        id: id,
        displayTitle: key + ' ' + (leg || 'leg'),
        conclusion: conclusion || 'success',
        status: 'completed',
        createdAt: iso(startMin !== undefined ? startMin : -60),
        updatedAt: iso(endMin !== undefined ? endMin : -50),
        url: 'https://example.com/acme/acme-org/actions/runs/' + id,
        workflowName: 'ai-teammate.yml'
    };
}

function row(leg, atMin, requests, source) {
    return { leg: leg, at: iso(atMin === undefined ? -49 : atMin),
        requests: requests === undefined ? 10 : requests,
        source: source || 'reported', total: 1000, prompt: 800, completion: 200,
        cacheRead: 0, model: 'acme-model' };
}

/** Two green dev legs with a reported row each and NO landing evidence. */
function burningTickData() {
    return {
        runs: [
            run(1, 'gh-123', 'dev', 'success', -120, -110),
            run(2, 'gh-123', 'dev', 'success', -60, -50)
        ],
        rowsMap: { 'issue-123': [row('dev', -109), row('dev', -49)] }
    };
}

function ioOverrides(recorded, overrides) {
    var data = burningTickData();
    var io = {
        listRuns: function (cfg) {
            recorded.listRuns = (recorded.listRuns || 0) + 1;
            return data.runs;
        },
        fetchTokenRows: function (cfg) {
            recorded.tokenFetches = (recorded.tokenFetches || 0) + 1;
            return data.rowsMap;
        },
        gatherEvidence: function (cfg, keyFrames) {
            recorded.evidenceKeys = (keyFrames || []).map(function (k) { return k.key; });
            return { prs: { byNumber: {}, byHead: {} }, labels: {}, reviews: {}, comments: {}, commits: {} };
        },
        searchOpenIssuesByLabel: function (cfg, label) {
            recorded.searches.push(label);
            return [];
        },
        createIssue: function (cfg, args) {
            recorded.creates.push(args);
            return { number: 42, url: 'https://example.com/acme/acme-org/issues/42' };
        },
        labelAnchor: function (cfg, anchorNumber, labels) {
            recorded.anchors.push({ number: anchorNumber, labels: labels });
            return null;
        }
    };
    for (var k in (overrides || {})) {
        if (overrides.hasOwnProperty(k)) io[k] = overrides[k];
    }
    return io;
}

function paramsOf(jobParams) {
    return { jobParams: jobParams };
}

// ── config resolution ───────────────────────────────────────────────────────

suite('tokenBurnDefender — resolveConfig (four layers, deepMerge)', function() {

    test('built-in defaults apply when nothing is configured', function() {
        var e = makeEntry({});
        var cfg = e.entry.resolveConfig(paramsOf({}), {});
        assert.equal(cfg.dryRun, true, 'dryRun defaults true');
        assert.equal(cfg.graceMinutes, 15);
        assert.equal(cfg.strikeThreshold, 2);
        assert.deepEqual(cfg.caps, { dev: 60, review: 40, rework: 50 });
        assert.equal(cfg.volumeShortRunMinutes, 20);
        assert.equal(cfg.evalWindowRuns, 10);
        assert.equal(cfg.observeOnly.P4a, true);
        assert.equal(cfg.observeOnly.P5, true);
        assert.equal(cfg.observeOnly.P6, true);
        assert.equal(cfg.observeOnly.P1, false);
        assert.equal(cfg.workflowFile, 'ai-teammate.yml');
        assert.ok(cfg.excludeWorkflows.join(',').indexOf('ci-chaos.yml') !== -1);
    });

    test('the JSON customParams block overrides defaults', function() {
        var e = makeEntry({});
        var cfg = e.entry.resolveConfig(paramsOf({
            customParams: { tokenBurnDefender: { graceMinutes: 30, dryRun: false } }
        }), {});
        assert.equal(cfg.graceMinutes, 30);
        assert.equal(cfg.dryRun, false);
        assert.equal(cfg.strikeThreshold, 2, 'untouched default survives');
    });

    test('jobParamPatches[token_burn_defender] overrides the JSON block (configLoader route)', function() {
        var projectConfig = {
            jobParamPatches: {
                token_burn_defender: { customParams: { tokenBurnDefender: { graceMinutes: 45 } } }
            }
        };
        var e = makeEntry(projectConfig);
        var cfg = e.entry.resolveConfig(paramsOf({
            customParams: { tokenBurnDefender: { graceMinutes: 30 } }
        }), projectConfig);
        assert.equal(cfg.graceMinutes, 45);
    });

    test('project tokenBurnDefender section wins over every other layer', function() {
        var projectConfig = {
            jobParamPatches: {
                token_burn_defender: { customParams: { tokenBurnDefender: { graceMinutes: 45 } } }
            },
            tokenBurnDefender: { graceMinutes: 60, caps: { dev: 99 }, excludeWorkflows: ['x.yml'] }
        };
        var e = makeEntry(projectConfig);
        var cfg = e.entry.resolveConfig(paramsOf({}), projectConfig);
        assert.equal(cfg.graceMinutes, 60);
        assert.equal(cfg.caps.dev, 99, 'nested knob deep-merged');
        assert.equal(cfg.caps.review, 40, 'sibling cap survives the merge');
        assert.deepEqual(cfg.excludeWorkflows, ['x.yml'], 'arrays replace wholesale');
    });

    test('string dryRun values normalize to booleans', function() {
        var e = makeEntry({});
        assert.equal(e.entry.resolveConfig(paramsOf({
            customParams: { tokenBurnDefender: { dryRun: 'false' } }
        }), {}).dryRun, false);
        assert.equal(e.entry.resolveConfig(paramsOf({
            customParams: { tokenBurnDefender: { dryRun: 'true' } }
        }), {}).dryRun, true);
    });

    test('a throwing loadProjectConfig degrades to defaults (config discovery blocked)', function() {
        var e = makeEntry({}, {
            loadProjectConfig: function () { throw new Error('no .dmtools/config in tests'); }
        });
        var cfg = e.entry.resolveConfig(paramsOf({}), {});
        assert.equal(cfg.graceMinutes, 15);
    });

    test('resolveRepoCfg reads owner/repo from jobParams.repo or projectConfig.repository', function() {
        var e = makeEntry({});
        assert.deepEqual(e.entry.resolveRepoCfg({}, paramsOf({ repo: 'acme/acme-org' })),
            { owner: 'acme', repo: 'acme-org' });
        assert.deepEqual(e.entry.resolveRepoCfg({ repository: { owner: 'acme', repo: 'acme-org' } },
            paramsOf({})), { owner: 'acme', repo: 'acme-org' });
        assert.equal(e.entry.resolveRepoCfg({}, paramsOf({})), null);
    });
});

// ── action flow ─────────────────────────────────────────────────────────────

suite('tokenBurnDefender — action flow', function() {

    test('missing repository is a loud business failure', function() {
        var e = makeEntry({});
        var result = e.entry.action(paramsOf({}));
        assert.equal(result.success, false);
        assert.equal(result.error, 'Missing repository');
    });

    test('token-row fetch miss skips the whole tick (decorative parity)', function() {
        var recorded = {};
        var e = makeEntry({});
        var result = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            ioOverrides: ioOverrides(recorded, { fetchTokenRows: function () { return null; } })
        }));
        assert.equal(result.skipped, 'token rows unavailable');
        assert.equal(result.strikes, undefined, 'no probe ran');
        assert.equal(recorded.evidenceKeys, undefined, 'no evidence gathered');
    });

    test('probe + reaction file the needs-human issue with the contract labels', function() {
        var recorded = { searches: [], creates: [] };
        var e = makeEntry({});
        var result = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: false } },
            ioOverrides: ioOverrides(recorded)
        }));
        assert.equal(result.success, true);
        assert.equal(result.strikes.length, 1);
        assert.equal(result.strikes[0].predicate, 'P1');
        assert.equal(result.filed.length, 1);
        assert.deepEqual(recorded.creates[0].labels,
            ['token-burn', 'needs-human', 'agent:skip', 'tb:gh-123']);
        assert.contains(recorded.creates[0].body, 'unassigned');
        assert.notContains(recorded.creates[0].body, 'Closes');
        assert.equal(recorded.evidenceKeys.join(','), 'gh-123', 'evidence bounded to frame keys');
        assert.ok(e.written.length === 1, 'verdict written');
        assert.equal(e.written[0].path, 'outputs/token_burn_defender_result.json');
        assert.contains(e.written[0].content, '"dryRun": false');
    });

    test('dryRun via customParams — no create, planned recorded', function() {
        var recorded = { searches: [], creates: [] };
        var e = makeEntry({});
        var result = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: true } },
            ioOverrides: ioOverrides(recorded)
        }));
        assert.equal(result.dryRun, true);
        assert.equal(result.filed.length, 0);
        assert.equal(result.planned.length, 1);
        assert.equal(recorded.creates.length, 0);
        assert.equal(recorded.searches.length, 0, 'dryRun skips dedup searches too');
    });

    test('observeOnly strike never reaches createIssue', function() {
        var recorded = { searches: [], creates: [] };
        var e = makeEntry({});
        var result = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { observeOnly: { P1: true } } },
            ioOverrides: ioOverrides(recorded)
        }));
        assert.equal(result.observed.length, 1);
        assert.equal(result.filed.length, 0);
        assert.equal(recorded.creates.length, 0);
    });

    test('landing evidence present → no strike, no io writes', function() {
        var recorded = { searches: [], creates: [] };
        var e = makeEntry({});
        var result = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: false } },
            ioOverrides: ioOverrides(recorded, {
                gatherEvidence: function () {
                    return {
                        prs: { byNumber: { '77': { number: 77, headRefName: 'ai/gh-123', state: 'OPEN' } },
                            byHead: { 'ai/gh-123': [{ number: 77, headRefName: 'ai/gh-123', state: 'OPEN' }] } },
                        labels: {}, reviews: {}, comments: {}, commits: {}
                    };
                }
            })
        }));
        assert.equal(result.strikes.length, 0);
        assert.equal(result.filed.length, 0);
    });

    test('MAJOR-1: an uncovered key gets no landing strike and shows in the verdict', function() {
        var recorded = { searches: [], creates: [] };
        var e = makeEntry({});
        var result = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: false } },
            ioOverrides: ioOverrides(recorded, {
                gatherEvidence: function (cfg, keyFrames) {
                    // Simulates the cap cutting this key off entirely.
                    return { prs: { byNumber: {}, byHead: {} }, labels: {}, reviews: {},
                        comments: {}, commits: {}, coveredKeys: {} };
                }
            })
        }));
        assert.equal(result.strikes.length, 0, 'no strike without probed evidence');
        assert.deepEqual(result.window.keysWithoutEvidence, ['gh-123'],
            'the verdict names the evidence blind spot');
    });

    test('MAJOR-1: a covered key still strikes normally', function() {
        var recorded = { searches: [], creates: [] };
        var e = makeEntry({});
        var result = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: false } },
            ioOverrides: ioOverrides(recorded, {
                gatherEvidence: function () {
                    return { prs: { byNumber: {}, byHead: {} }, labels: {}, reviews: {},
                        comments: {}, commits: {}, coveredKeys: { 'gh-123': true } };
                }
            })
        }));
        assert.equal(result.strikes.length, 1);
        assert.deepEqual(result.window.keysWithoutEvidence, []);
    });

    test('MINOR-3: an empty patched workflowFile keeps the default', function() {
        var e = makeEntry({});
        var cfg = e.entry.resolveConfig(paramsOf({
            customParams: { tokenBurnDefender: { workflowFile: '' } }
        }), {});
        assert.equal(cfg.workflowFile, 'ai-teammate.yml');
    });

    test('labelAnchor defaults true and is opt-out-able (fix round 5)', function() {
        var e = makeEntry({});
        assert.equal(e.entry.resolveConfig(paramsOf({}), {}).labelAnchor, true, 'default on');
        assert.equal(e.entry.resolveConfig(paramsOf({
            customParams: { tokenBurnDefender: { labelAnchor: false } }
        }), {}).labelAnchor, false, 'opt-out honored');
        assert.equal(e.entry.DEFAULT_CONFIG.labelAnchor, true);
    });

    test('action stamps the anchor in the real file path (ioOverrides chain)', function() {
        var recorded = { searches: [], creates: [], anchors: [] };
        var e = makeEntry({});
        var result = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: false } },
            ioOverrides: ioOverrides(recorded)
        }));
        assert.equal(result.filed.length, 1);
        assert.deepEqual(recorded.anchors, [{ number: 123, labels: ['agent:skip'] }]);
        assert.equal(result.filed[0].anchorLabeled, true);
        assert.equal(result.filed[0].anchorNumber, 123);
    });
});

// ── io adapter payload shapes (globals mocked) ──────────────────────────────

suite('tokenBurnIo — bridge payload normalization', function() {

    function ioWith(globals) {
        return loadModule('js/common/tokenBurnIo.js', makeRequire({ './mcpParse.js':
            loadModule('js/common/mcpParse.js', makeRequire({}), {}) }), globals);
    }

    function cfg() {
        return { owner: 'acme', name: 'acme-org', workflowFile: 'ai-teammate.yml', perPage: 100,
            dataBranch: 'factory-data', tokensAsset: 'agents-tokens.json' };
    }

    test('listRuns reads workflow_runs from an object payload', function() {
        var io = ioWith({
            github_list_workflow_runs: function (args) {
                assert.equal(args.workflowId, 'ai-teammate.yml');
                assert.equal(args.workspace, 'acme');
                assert.equal(args.repository, 'acme-org');
                return { workflow_runs: [{ id: 1, display_title: 'gh-123 dev', conclusion: 'success' }] };
            }
        });
        assert.equal(io.listRuns(cfg()).length, 1);
    });

    test('listRuns tolerates JSON-string payloads and bare arrays', function() {
        var ioString = ioWith({
            github_list_workflow_runs: function () {
                return JSON.stringify({ workflowRuns: [{ id: 2, display_title: 'pr-45 x', conclusion: 'success' }] });
            }
        });
        assert.equal(ioString.listRuns(cfg()).length, 1);
        var ioArray = ioWith({
            github_list_workflow_runs: function () {
                return [{ id: 3, display_title: 'gh-9 x', conclusion: 'failure' }];
            }
        });
        assert.equal(ioArray.listRuns(cfg()).length, 1);
        var threw = false;
        try {
            ioWith({}).listRuns(cfg()); // unmocked global → the runner's network guard throws
        } catch (e) {
            threw = true;
        }
        assert.ok(threw, 'unmocked bridge global must never silently pass through');
    });

    test('fetchTokenRows decodes the factory-data contents probe', function() {
        var map = { 'issue-123': [{ leg: 'dev', at: iso(-49), requests: 3 }] };
        var io = ioWith({
            cli_execute_command: function (args) {
                assert.contains(args.command, 'repos/acme/acme-org/contents/data/agents-tokens.json');
                assert.contains(args.command, 'ref=factory-data');
                return { output: JSON.stringify(map) };
            }
        });
        assert.deepEqual(io.fetchTokenRows(cfg()), map);
    });

    test('fetchTokenRows fails open to null on miss / junk / non-map', function() {
        assert.equal(ioWith({ cli_execute_command: function () { return { output: 'Not Found' }; } })
            .fetchTokenRows(cfg()), null);
        assert.equal(ioWith({ cli_execute_command: function () { return { output: '{broken' }; } })
            .fetchTokenRows(cfg()), null);
        assert.equal(ioWith({ cli_execute_command: function () { return { output: '[]' }; } })
            .fetchTokenRows(cfg()), null);
        assert.equal(ioWith({ cli_execute_command: function () { throw new Error('boom'); } })
            .fetchTokenRows(cfg()), null);
    });

    test('fetchPrIndex merges open+merged lists by number and head', function() {
        var io = ioWith({
            github_list_prs: function (args) {
                if (args.state === 'open') {
                    return { items: [{ number: 7, headRefName: 'ai/gh-123', state: 'OPEN' }] };
                }
                return JSON.stringify({ pullRequests: [{ number: 8, head: { ref: 'acme/fix' }, state: 'MERGED' }] });
            }
        });
        var index = io.fetchPrIndex(cfg());
        assert.equal(index.byNumber['7'].number, 7);
        assert.equal(index.byHead['ai/gh-123'].length, 1);
        assert.equal(index.byHead['acme/fix'][0].number, 8);
    });

    test('fetchIssueLabels returns [] on error bodies and junk', function() {
        var io = ioWith({
            github_get_issue: function () { return { message: 'Not Found' }; }
        });
        assert.deepEqual(io.fetchIssueLabels(cfg(), 123), []);
        var ioNames = ioWith({
            github_get_issue: function () { return { labels: [{ name: 'ai_developed' }, 'plain'] }; }
        });
        assert.deepEqual(JSON.stringify(ioNames.fetchIssueLabels(cfg(), 123)),
            JSON.stringify([{ name: 'ai_developed' }, 'plain']));
    });

    test('fetchComments/fetchReviews unwrap the list envelopes', function() {
        var io = ioWith({
            github_get_pr_comments: function () { return { comments: [{ body: 'x', createdAt: iso(-45) }] }; },
            github_list_pr_reviews: function () { return JSON.stringify([{ state: 'APPROVED', submittedAt: iso(-45) }]); }
        });
        assert.equal(io.fetchComments(cfg(), 123).length, 1);
        assert.equal(io.fetchReviews(cfg(), 45).length, 1);
    });

    test('fetchBranchCommits parses the REST commit list', function() {
        var io = ioWith({
            cli_execute_command: function (args) {
                assert.contains(args.command, '/commits?sha=ai%2Fgh-123');
                return { output: JSON.stringify([{ sha: 'abc', commit: { author: { date: iso(-55) }, message: 'm' } }]) };
            }
        });
        var commits = io.fetchBranchCommits(cfg(), 'ai/gh-123');
        assert.equal(commits.length, 1);
        assert.equal(commits[0].sha, 'abc');
    });

    test('searchOpenIssuesByLabel scopes the query to the repository', function() {
        var io = ioWith({
            github_search_issues: function (args) {
                assert.contains(args.query, 'is:open is:issue label:"tb:gh-123"');
                assert.equal(args.workspace, 'acme');
                return { items: [{ number: 5, title: '[token-burn] gh-123 …' }] };
            }
        });
        assert.equal(io.searchOpenIssuesByLabel(cfg(), 'tb:gh-123').length, 1);
    });

    test('searchOpenIssuesByTitle queries the exact title (MAJOR-2 fallback)', function() {
        var io = ioWith({
            github_search_issues: function (args) {
                assert.equal(args.query,
                    'is:open is:issue in:title "[token-burn] gh-123 dev: green but no landing (needs-human)"');
                assert.equal(args.workspace, 'acme');
                return { items: [{ number: 8, title: '[token-burn] gh-123 …' }] };
            }
        });
        var hits = io.searchOpenIssuesByTitle(cfg(),
            '[token-burn] gh-123 dev: green but no landing (needs-human)');
        assert.equal(hits.length, 1);
        assert.equal(hits[0].number, 8);
    });

    test('createIssue creates THEN labels, never assigns', function() {
        var recorded = { labeled: [], assigned: 0 };
        var io = ioWith({
            github_create_issue: function (args) {
                assert.equal(args.title, '[token-burn] gh-123 …');
                assert.equal(args.assignees, undefined);
                return { number: 11, html_url: 'https://example.com/issues/11' };
            },
            github_add_labels: function (args) { recorded.labeled.push(args.labels); return null; },
            github_assign_issue: function () { recorded.assigned++; return null; }
        });
        var created = io.createIssue(cfg(), { title: '[token-burn] gh-123 …', body: 'b',
            labels: ['token-burn', 'needs-human', 'agent:skip', 'tb:gh-123'] });
        assert.equal(created.number, 11);
        assert.equal(recorded.assigned, 0, 'github_assign_issue NEVER called');
        assert.deepEqual(recorded.labeled[0], ['token-burn', 'needs-human', 'agent:skip', 'tb:gh-123']);
    });

    // ── live-tick regression (fix round 4): WRITE bridges validate owner/repo ──

    /** The real write-bridge arg validation, encoded from the first live
     * enforcing tick's failure: wrong arg names must never be emitted. */
    function validatingWriteBridge(name) {
        return function (args) {
            if (!args.owner || !args.repo) {
                throw new Error(name + " requires owner/repo or a composite key/project 'owner/repo'");
            }
            if ('workspace' in args || 'repository' in args) {
                throw new Error(name + ' received workspace/repository — write bridges validate owner/repo');
            }
            return { number: 11, html_url: 'https://example.com/issues/11' };
        };
    }

    test('createIssue passes owner/repo — the exact live-tick error cannot recur', function() {
        var io = ioWith({
            github_create_issue: validatingWriteBridge('github_create_issue'),
            github_add_labels: validatingWriteBridge('github_add_labels')
        });
        var created = io.createIssue(cfg(), { title: 't', body: 'b',
            labels: ['token-burn', 'needs-human', 'agent:skip', 'tb:gh-123'] });
        assert.equal(created.number, 11, 'validating bridges accept the call');
    });

    test('wrong arg names (workspace/repository) DO trip the validation — guard against regressions', function() {
        var message = null;
        try {
            validatingWriteBridge('github_create_issue')({ workspace: 'acme', repository: 'acme-org',
                title: 't', body: 'b' });
        } catch (e) {
            message = String(e.message || e);
        }
        assert.ok(message !== null, 'the fixture validation must reject wrong arg names');
        assert.contains(message, "requires owner/repo or a composite key/project 'owner/repo'",
            'the fixture mirrors the exact live-tick failure');
    });

    test('add_labels rides owner/repo too (same naming hole, symmetric fix)', function() {
        var captured = null;
        var io = ioWith({
            github_create_issue: function () { return { number: 13 }; },
            github_add_labels: function (args) { captured = args; return null; }
        });
        io.createIssue(cfg(), { title: 't', body: 'b', labels: ['token-burn'] });
        assert.equal(captured.owner, 'acme');
        assert.equal(captured.repo, 'acme-org');
        assert.equal(captured.number, 13);
        assert.equal(captured.workspace, undefined);
        assert.equal(captured.repository, undefined);
    });

    test('labelAnchor stamps the anchor via the WRITE bridge (owner/repo, fix round 5)', function() {
        var captured = null;
        var io = ioWith({
            github_add_labels: function (args) { captured = args; return null; }
        });
        io.labelAnchor(cfg(), 154, ['agent:skip']);
        assert.equal(captured.owner, 'acme', 'write bridge: owner naming');
        assert.equal(captured.repo, 'acme-org', 'write bridge: repo naming');
        assert.equal(captured.number, 154);
        assert.deepEqual(captured.labels, ['agent:skip']);
        assert.equal(captured.workspace, undefined);
        assert.equal(captured.repository, undefined);
    });

    test('labelAnchor with an unmocked write bridge fails loudly (network guard realm)', function() {
        var io = ioWith({});
        var message = null;
        try {
            io.labelAnchor(cfg(), 154, ['agent:skip']);
        } catch (e) {
            message = String(e.message || e);
        }
        assert.ok(message !== null, 'an unmocked write bridge must fail loudly, never silently');
        assert.contains(message, 'github_add_labels');
    });

    test('createIssue still returns the issue when labeling fails', function() {
        var io = ioWith({
            github_create_issue: function () { return { number: 12 }; },
            github_add_labels: function () { throw new Error('label service down'); }
        });
        var created = io.createIssue(cfg(), { title: 't', body: 'b', labels: ['token-burn'] });
        assert.equal(created.number, 12);
    });

    test('gatherEvidence fetches reviews for the linked dev PR (gh-N) and own PR (pr-N)', function() {
        var reviewCalls = [];
        var cliCalls = [];
        var io = ioWith({
            github_list_prs: function (args) {
                if (args.state === 'open') {
                    return { items: [
                        { number: 77, headRefName: 'ai/gh-123', state: 'OPEN' },
                        { number: 45, headRefName: 'acme/fix-45', state: 'OPEN' }
                    ] };
                }
                return [];
            },
            github_list_pr_reviews: function (cfgArgs) {
                reviewCalls.push(cfgArgs.pullRequestId);
                return [];
            },
            github_get_issue: function () { return []; },
            github_get_pr_comments: function () { return []; },
            cli_execute_command: function (args) {
                cliCalls.push(args.command);
                return { output: '[]' };
            }
        });
        var keyFrames = [
            { key: 'gh-123', kind: 'issue', number: 123, rows: [], runs: [] },
            { key: 'pr-45', kind: 'pr', number: 45, rows: [], runs: [] }
        ];
        var evidence = io.gatherEvidence(Object.assign(cfg(), { maxKeysPerTick: 25 }), keyFrames);
        assert.deepEqual(reviewCalls.sort(), ['45', '77']);
        assert.ok(evidence.reviews['77'] !== undefined);
        assert.ok(evidence.reviews['45'] !== undefined);
        assert.ok(cliCalls.join(' ').indexOf('commits?sha=ai%2Fgh-123') !== -1,
            'gh-N keys probe their dev branch commits');
        assert.equal(cliCalls.length, 1, 'pr-N keys need no branch probe here');
    });

    test('gatherEvidence caps per-key work at maxKeysPerTick', function() {
        var labelCalls = 0;
        var keyFrames = [];
        for (var i = 0; i < 12; i++) {
            keyFrames.push({ key: 'gh-' + (200 + i), kind: 'issue', number: 200 + i, rows: [], runs: [] });
        }
        var io = ioWith({
            github_list_prs: function () { return []; },
            github_get_issue: function () { labelCalls++; return { labels: [] }; },
            github_get_pr_comments: function () { return []; },
            cli_execute_command: function () { return { output: '[]' }; }
        });
        io.gatherEvidence(Object.assign(cfg(), { maxKeysPerTick: 5 }), keyFrames);
        assert.equal(labelCalls, 5, 'evidence gathering stops at maxKeysPerTick keys');
    });

    test('MAJOR-1: gatherEvidence exposes the covered-key set beyond the cap', function() {
        var keyFrames = [];
        for (var i = 0; i < 26; i++) {
            keyFrames.push({ key: 'gh-' + (100 + i), kind: 'issue', number: 100 + i, rows: [], runs: [] });
        }
        var io = ioWith({
            github_list_prs: function () { return []; },
            github_get_issue: function () { return { labels: [] }; },
            github_get_pr_comments: function () { return []; },
            cli_execute_command: function () { return { output: '[]' }; }
        });
        var evidence = io.gatherEvidence(Object.assign(cfg(), { maxKeysPerTick: 25 }), keyFrames);
        assert.equal(Object.keys(evidence.coveredKeys).length, 25, '25 keys probed');
        assert.equal(evidence.coveredKeys['gh-124'], true, 'the last covered key');
        assert.notOk(evidence.coveredKeys['gh-125'], 'key #26 is NOT covered');
    });
});
