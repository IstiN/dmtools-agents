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
var realReaction = loadModule('js/common/tokenBurnReaction.js', makeRequire({
    './tokenBurnEpoch.js': loadModule('js/common/tokenBurnEpoch.js', makeRequire({
        './tokenBurnEvalRows.js': realEvalRows }), {})
}), {});
var realIo = loadModule('js/common/tokenBurnIo.js', makeRequire({ './mcpParse.js':
    loadModule('js/common/mcpParse.js', makeRequire({}), {}), './tokenBurnLandingEvidence.js': loadModule('js/common/tokenBurnLandingEvidence.js', makeRequire({ './tokenBurnEval.js': loadModule('js/common/tokenBurnEval.js', makeRequire({ './tokenBurnEvalRows.js': loadModule('js/common/tokenBurnEvalRows.js', makeRequire({}), {}) }), {}) }), {}) }), {});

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
        './common/tokenBurnLandingEvidence.js': realLandingEvidence,
        './common/tokenBurnEpoch.js': loadModule('js/common/tokenBurnEpoch.js', makeRequire({
            './tokenBurnEvalRows.js': realEvalRows }), {}),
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

/** Two green dev legs with a reported row each and NO landing evidence.
 *  `overrides` patches the tick data (closed-issue maps, extra runs, ...). */
function burningTickData(overrides) {
    var data = {
        runs: [
            run(1, 'gh-123', 'dev', 'success', -120, -110),
            run(2, 'gh-123', 'dev', 'success', -60, -50)
        ],
        rowsMap: { 'issue-123': [row('dev', -109), row('dev', -49)] },
        prIndex: { byNumber: {}, byHead: {} },
        issueStates: { '123': 'open' },
        // The closed-issue epoch-mute probe (owner Q4: label-only). Default
        // empty — every label search misses, no entity is muted.
        closedIssuesByLabel: {}
    };
    for (var k in (overrides || {})) {
        if (overrides.hasOwnProperty(k)) data[k] = overrides[k];
    }
    return data;
}

function ioOverrides(recorded, overrides, dataOverrides) {
    var data = burningTickData(dataOverrides);
    var io = {
        listRuns: function (cfg) {
            recorded.listRuns = (recorded.listRuns || 0) + 1;
            return data.runs;
        },
        fetchTokenRows: function (cfg) {
            recorded.tokenFetches = (recorded.tokenFetches || 0) + 1;
            return data.rowsMap;
        },
        fetchPrIndex: function (cfg) {
            recorded.prIndexFetches = (recorded.prIndexFetches || 0) + 1;
            return data.prIndex;
        },
        fetchIssueState: function (cfg, number) {
            recorded.issueProbes = (recorded.issueProbes || 0) + 1;
            recorded.probedNumbers = (recorded.probedNumbers || []);
            recorded.probedNumbers.push(number);
            return data.issueStates[String(number)] || null;
        },
        gatherEvidence: function (cfg, keyFrames) {
            recorded.evidenceKeys = (keyFrames || []).map(function (k) { return k.key; });
            return { prs: { byNumber: {}, byHead: {} }, labels: {}, reviews: {}, comments: {}, commits: {} };
        },
        searchOpenIssuesByLabel: function (cfg, label) {
            recorded.searches.push(label);
            return [];
        },
        searchOpenIssuesByTitle: function (cfg, title) {
            recorded.titleSearches.push(title);
            return [];
        },
        searchClosedIssuesByLabel: function (cfg, label) {
            recorded.closedSearches = recorded.closedSearches || [];
            recorded.closedSearches.push(label);
            var hits = (data.closedIssuesByLabel || {})[label];
            if (hits === 'THROW') throw new Error('bridge down');
            return hits || [];
        },
        createIssue: function (cfg, args) {
            recorded.creates.push(args);
            return { number: 42, url: 'https://example.com/acme/acme-org/issues/42' };
        },
        labelAnchor: function (cfg, anchorNumber, labels) {
            recorded.anchors.push({ number: anchorNumber, labels: labels });
            return null;
        },
        fetchAnchorLabels: function (cfg, anchorNumber) {
            recorded.labelProbes.push(anchorNumber);
            return ((recorded.anchorLabelsByNumber || {})[anchorNumber]) || [];
        },
        commentAnchor: function (cfg, anchorNumber, body) {
            recorded.comments.push({ number: anchorNumber, body: body });
            return { via: 'github_add_issue_comment', error: null };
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
        var recorded = { searches: [], titleSearches: [], creates: [] };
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
        var recorded = { searches: [], titleSearches: [], creates: [] };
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
        var recorded = { searches: [], titleSearches: [], creates: [] };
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
        var recorded = { searches: [], titleSearches: [], creates: [] };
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
        var recorded = { searches: [], titleSearches: [], creates: [] };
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
        var recorded = { searches: [], titleSearches: [], creates: [] };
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
        var recorded = { searches: [], titleSearches: [], creates: [], anchors: [],
            labelProbes: [], comments: [] };
        var e = makeEntry({});
        var result = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: false } },
            ioOverrides: ioOverrides(recorded)
        }));
        assert.equal(result.filed.length, 1);
        assert.deepEqual(recorded.anchors, [{ number: 123, labels: ['agent:skip', 'needs-human'] }],
            'the P1 human class stamps the full target set');
        assert.equal(result.filed[0].anchorLabeled, true);
        assert.equal(result.filed[0].anchorNumber, 123);
        assert.deepEqual(recorded.labelProbes, [123], 'the anchor is probed before the stamp');
        assert.equal(recorded.comments.length, 1, 'ONE explanation comment on a fresh stamp');
        assert.equal(recorded.comments[0].number, 123);
        assert.contains(recorded.comments[0].body, '#42', 'links the reaction issue');
    });
});

// ── D2/D4/D5 — family entities, lifecycle gate, one issue per entity ────────

suite('tokenBurnDefender — family entities + lifecycle (D2/D4/D5)', function() {

    function leg(id, key, legType, startMin, endMin, headBranch) {
        var r = run(id, key, legType, 'success', startMin, endMin);
        r.headBranch = headBranch || null;
        return r;
    }

    function burningRow(leg, atMin) {
        return row(leg, atMin, 70);
    }

    /** io whose fixture is fully injectable (family + lifecycle shapes). */
    function dataIo(recorded, data, overrides) {
        var base = {
            listRuns: function () { return data.runs; },
            fetchTokenRows: function () { return data.rowsMap; },
            fetchPrIndex: function () {
                recorded.prIndexFetches = (recorded.prIndexFetches || 0) + 1;
                return data.prIndex || { byNumber: {}, byHead: {} };
            },
            fetchIssueState: function (cfg, number) {
                return (data.issueStates || {})[String(number)] || null;
            },
            gatherEvidence: function (cfg, keyFrames) {
                recorded.evidenceKeys = (keyFrames || []).map(function (k) { return k.key; });
                return { prs: { byNumber: {}, byHead: {} }, labels: {}, reviews: {},
                    comments: {}, commits: {} };
            },
            searchOpenIssuesByLabel: function (cfg, label) {
                recorded.searches.push(label);
                return (data.openByLabel && data.openByLabel[label]) || [];
            },
            searchOpenIssuesByTitle: function (cfg, title) { recorded.titleSearches.push(title); return []; },
            createIssue: function (cfg, args) {
                recorded.creates.push(args);
                return { number: 42, url: 'https://example.com/acme/acme-org/issues/42' };
            },
            labelAnchor: function (cfg, anchorNumber, labels) {
                recorded.anchors.push({ number: anchorNumber, labels: labels });
                return null;
            },
            fetchAnchorLabels: function (cfg, anchorNumber) {
                recorded.labelProbes = recorded.labelProbes || [];
                recorded.labelProbes.push(anchorNumber);
                return ((data.anchorLabelsByNumber || {})[anchorNumber]) || [];
            },
            commentAnchor: function (cfg, anchorNumber, body) {
                recorded.comments = recorded.comments || [];
                recorded.comments.push({ number: anchorNumber, body: body });
                return { via: 'github_add_issue_comment', error: null };
            }
        };
        for (var k in (overrides || {})) {
            if (overrides.hasOwnProperty(k)) base[k] = overrides[k];
        }
        return base;
    }

    function tickWith(recorded, data, overrides) {
        var e = makeEntry({});
        return e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: false } },
            ioOverrides: dataIo(recorded, data, overrides)
        }));
    }

    test('(a) a pr-M leg joins the gh-N family; exactly one entity is probed and filed', function() {
        var recorded = { searches: [], titleSearches: [], creates: [] };
        var result = tickWith(recorded, {
            runs: [
                leg(1, 'gh-123', 'dev', -240, -230),
                leg(2, 'gh-123', 'dev', -120, -110),
                leg(3, 'pr-500', 'rework', -180, -170, 'ai/gh-123'),
                leg(4, 'pr-500', 'rework', -60, -50, 'ai/gh-123')
            ],
            rowsMap: { 'issue-123': [burningRow('dev', -229), burningRow('dev', -109)],
                'pr-500': [burningRow('rework', -169), burningRow('rework', -49)] },
            prIndex: { byNumber: { '500': { number: 500, headRefName: 'ai/gh-123', state: 'OPEN' } },
                byHead: { 'ai/gh-123': [{ number: 500, headRefName: 'ai/gh-123', state: 'OPEN' }] } },
            issueStates: { '123': 'open' }
        });
        assert.deepEqual(recorded.evidenceKeys, ['gh-123'], 'the family is ONE entity');
        assert.ok(result.strikes.every(function (s) { return s.key === 'gh-123'; }),
            'family strikes carry the entity key');
        var predicates = result.strikes.map(function (s) { return s.predicate; });
        assert.ok(predicates.indexOf('P1') !== -1, 'the dev surface strikes');
        assert.ok(predicates.indexOf('P3') !== -1, 'the rework surface strikes');
        assert.ok(predicates.indexOf('P5') !== -1, 'the volume surface strikes (observe-only downstream)');
        var sourceKeys = [];
        for (var i = 0; i < result.strikes.length; i++) {
            sourceKeys = sourceKeys.concat(result.strikes[i].sourceKeys);
        }
        assert.ok(sourceKeys.indexOf('pr-500') !== -1, 'the member PR key rides the strike');
        assert.ok(sourceKeys.indexOf('gh-123') !== -1, 'the anchor key rides the strike');
        assert.equal(result.filed.length, 1, 'ONE issue for the family');
        assert.contains(result.filed[0].title, 'gh-123');
        assert.equal(recorded.prIndexFetches, 1, 'the entry fetches the PR index once and reuses it');
    });

    test('(a) a manual pr-M leg stays a standalone entity (never dropped)', function() {
        var recorded = { searches: [], titleSearches: [], creates: [] };
        var result = tickWith(recorded, {
            runs: [
                leg(1, 'gh-123', 'dev', -120, -110),
                leg(2, 'gh-123', 'dev', -60, -50),
                leg(3, 'pr-600', 'review', -240, -230, 'acme/manual-branch'),
                leg(4, 'pr-600', 'review', -180, -170, 'acme/manual-branch')
            ],
            rowsMap: { 'issue-123': [burningRow('dev', -109), burningRow('dev', -49)],
                'pr-600': [burningRow('review', -229), burningRow('review', -169)] },
            prIndex: { byNumber: { '600': { number: 600, headRefName: 'acme/manual-branch', state: 'OPEN' } },
                byHead: { 'acme/manual-branch': [{ number: 600, headRefName: 'acme/manual-branch', state: 'OPEN' }] } },
            issueStates: { '123': 'open' }
        });
        assert.deepEqual(recorded.evidenceKeys.sort(), ['gh-123', 'pr-600'],
            'the standalone PR is its own entity');
        var filedKeys = result.filed.map(function (f) { return f.key; }).sort();
        assert.deepEqual(filedKeys, ['gh-123', 'pr-600'], 'both entities file (separate issues)');
    });

    test('(c) a closed entity NEVER flags: skipped before evidence, named in the verdict', function() {
        var recorded = { searches: [], titleSearches: [], creates: [] };
        var result = tickWith(recorded, {
            runs: [leg(1, 'gh-123', 'dev', -120, -110), leg(2, 'gh-123', 'dev', -60, -50)],
            rowsMap: { 'issue-123': [burningRow('dev', -109), burningRow('dev', -49)] },
            prIndex: { byNumber: {}, byHead: {} },
            issueStates: { '123': 'closed' }
        });
        assert.equal(result.strikes.length, 0, 'closed entity never flags');
        assert.equal(result.filed.length, 0);
        assert.equal(recorded.creates.length, 0);
        assert.deepEqual(recorded.evidenceKeys, [], 'the gate emptied the frame — no evidence probes burned');
        assert.deepEqual(result.window.closedEntities, ['gh-123']);
        assert.deepEqual(result.window.keysWithoutLifecycle, []);
        assert.equal(result.window.entitiesScanned, 0);
    });

    test('(c) closed issue BUT an open family PR stays alive (returned to work)', function() {
        var recorded = { searches: [], titleSearches: [], creates: [] };
        var result = tickWith(recorded, {
            runs: [leg(1, 'gh-123', 'dev', -120, -110), leg(2, 'gh-123', 'dev', -60, -50)],
            rowsMap: { 'issue-123': [burningRow('dev', -109), burningRow('dev', -49)] },
            prIndex: { byNumber: { '500': { number: 500, headRefName: 'ai/gh-123', state: 'OPEN' } },
                byHead: { 'ai/gh-123': [{ number: 500, headRefName: 'ai/gh-123', state: 'OPEN' }] } },
            issueStates: { '123': 'closed' }
        });
        assert.deepEqual(result.window.closedEntities, [], 'open family PR keeps the entity alive');
        assert.equal(result.filed.length, 1);
    });

    test('(M1b) a FAILED PR listing keeps the closed-issue family alive + surfaced, still files', function() {
        var recorded = { searches: [], titleSearches: [], creates: [] };
        var result = tickWith(recorded, {
            runs: [leg(1, 'gh-123', 'dev', -120, -110), leg(2, 'gh-123', 'dev', -60, -50)],
            rowsMap: { 'issue-123': [burningRow('dev', -109), burningRow('dev', -49)] },
            // the open-PR slice is UNKNOWN — 'no open family PR' is unprovable
            prIndex: { byNumber: {}, byHead: {}, listingFailed: true, listingTruncated: false },
            issueStates: { '123': 'closed' }
        }, {
            fetchPrIndex: function () {
                return { byNumber: {}, byHead: {}, listingFailed: true, listingTruncated: false };
            }
        });
        assert.deepEqual(result.window.closedEntities, [],
            'the entity must NOT be silently closed on an unknown PR slice');
        assert.deepEqual(result.window.keysWithoutLifecycle, ['gh-123'],
            'the blind spot is surfaced in the verdict');
        assert.equal(result.filed.length, 1, 'flagging stays possible — the entity is alive');
        assert.deepEqual(recorded.evidenceKeys, ['gh-123'], 'the alive entity is fully probed');
    });

    test('(M1b) a BOUND-TRUNCATED listing treats the closed-issue family as unknown (alive + surfaced)', function() {
        var recorded = { searches: [], titleSearches: [], creates: [] };
        var result = tickWith(recorded, {
            runs: [leg(1, 'gh-123', 'dev', -120, -110), leg(2, 'gh-123', 'dev', -60, -50)],
            rowsMap: { 'issue-123': [burningRow('dev', -109), burningRow('dev', -49)] },
            prIndex: { byNumber: {}, byHead: {}, listingFailed: false, listingTruncated: true },
            issueStates: { '123': 'closed' }
        }, {
            fetchPrIndex: function () {
                return { byNumber: {}, byHead: {}, listingFailed: false, listingTruncated: true };
            }
        });
        assert.deepEqual(result.window.closedEntities, [], 'truncation is UNKNOWN, not closed');
        assert.deepEqual(result.window.keysWithoutLifecycle, ['gh-123']);
        assert.equal(result.filed.length, 1);
    });

    test('(c) an alive entity flags regardless of leg age (no calendar anywhere)', function() {
        var recorded = { searches: [], titleSearches: [], creates: [] };
        var result = tickWith(recorded, {
            runs: [leg(1, 'gh-123', 'dev', -90000, -89990), leg(2, 'gh-123', 'dev', -60, -50)],
            rowsMap: { 'issue-123': [burningRow('dev', -89980), burningRow('dev', -49)] },
            prIndex: { byNumber: {}, byHead: {} },
            issueStates: { '123': 'open' }
        });
        assert.equal(result.strikes.length, 2, 'a ~2-month-old violating leg still counts');
        assert.equal(result.filed.length, 1);
    });

    test('(d) second tick with the same strikes duplicates, not re-files', function() {
        var recorded = { searches: [], titleSearches: [], creates: [] };
        var data = {
            runs: [leg(1, 'gh-123', 'dev', -120, -110), leg(2, 'gh-123', 'dev', -60, -50)],
            rowsMap: { 'issue-123': [burningRow('dev', -109), burningRow('dev', -49)] },
            prIndex: { byNumber: {}, byHead: {} },
            issueStates: { '123': 'open' },
            openByLabel: {}
        };
        var e = makeEntry({});
        var io = dataIo(recorded, data, {
            // the tb: label search mirrors the issue created on tick 1
            searchOpenIssuesByLabel: function (cfg, label) {
                recorded.searches.push(label);
                return recorded.creates.length > 0 ? [{ number: 42, title: '[token-burn] gh-123 …' }] : [];
            }
        });
        var first = e.entry.action(paramsOf({ repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: false } }, ioOverrides: io }));
        var second = e.entry.action(paramsOf({ repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: false } }, ioOverrides: io }));
        assert.equal(first.filed.length, 1);
        assert.equal(second.filed.length, 0, 'the entity is deduped, not re-filed');
        assert.equal(second.duplicates.length, 1);
        assert.equal(second.duplicates[0].existingIssue, 42);
        assert.equal(recorded.creates.length, 1, 'exactly ONE issue per entity across ticks');
    });

    test('(d) mixed-type strikes file exactly ONE issue listing both types', function() {
        var recorded = { searches: [], titleSearches: [], creates: [] };
        var result = tickWith(recorded, {
            runs: [
                leg(1, 'gh-123', 'dev', -120, -110),
                leg(2, 'gh-123', 'dev', -60, -50),
                leg(3, 'pr-500', 'rework', -180, -170, 'ai/gh-123'),
                leg(4, 'pr-500', 'rework', -90, -80, 'ai/gh-123')
            ],
            rowsMap: { 'issue-123': [burningRow('dev', -109), burningRow('dev', -49)],
                'pr-500': [burningRow('rework', -169), burningRow('rework', -79)] },
            prIndex: { byNumber: { '500': { number: 500, headRefName: 'ai/gh-123', state: 'OPEN' } },
                byHead: { 'ai/gh-123': [{ number: 500, headRefName: 'ai/gh-123', state: 'OPEN' }] } },
            issueStates: { '123': 'open' }
        });
        var predicates = result.strikes.map(function (s) { return s.predicate; });
        assert.ok(predicates.indexOf('P1') !== -1 && predicates.indexOf('P3') !== -1,
            'both type surfaces strike');
        assert.equal(result.filed.length, 1, 'ONE issue for the entity');
        assert.contains(recorded.creates[0].body, '### P1');
        assert.contains(recorded.creates[0].body, '### P3');
        assert.deepEqual(recorded.creates[0].labels,
            ['token-burn', 'needs-human', 'agent:skip', 'tb:gh-123']);
    });

    test('(e) an issue-state probe failure stays alive and surfaces the blind spot', function() {
        var recorded = { searches: [], titleSearches: [], creates: [] };
        var result = tickWith(recorded, {
            runs: [leg(1, 'gh-123', 'dev', -120, -110), leg(2, 'gh-123', 'dev', -60, -50)],
            rowsMap: { 'issue-123': [burningRow('dev', -109), burningRow('dev', -49)] },
            prIndex: { byNumber: {}, byHead: {} },
            issueStates: {} // probe miss → null → ALIVE
        });
        assert.deepEqual(result.window.keysWithoutLifecycle, ['gh-123'],
            'the blind spot is surfaced, never silent');
        assert.deepEqual(result.window.closedEntities, []);
        assert.equal(result.filed.length, 1, 'flagging stays possible on a failed probe');
    });

    test('(D5, restored) a standalone pr entity stamps the PR ITSELF (fa #939 PR-side gate)', function() {
        var recorded = { searches: [], titleSearches: [], creates: [], anchors: [],
            labelProbes: [], comments: [] };
        var result = tickWith(recorded, {
            runs: [leg(1, 'pr-600', 'review', -120, -110, 'acme/manual'),
                leg(2, 'pr-600', 'review', -60, -50, 'acme/manual')],
            rowsMap: { 'pr-600': [burningRow('review', -109), burningRow('review', -49)] },
            prIndex: { byNumber: { '600': { number: 600, headRefName: 'acme/manual', state: 'OPEN' } },
                byHead: { 'acme/manual': [{ number: 600, headRefName: 'acme/manual', state: 'OPEN' }] } }
        });
        assert.equal(result.filed.length, 1);
        assert.deepEqual(recorded.labelProbes, [600], 'the PR\'s labels are probed first');
        assert.deepEqual(recorded.anchors, [{ number: 600, labels: ['agent:skip', 'needs-human'] }],
            'PRs are issues — the PR-side leg gate reads the PR\'s labels (P2 human set)');
        assert.equal(result.filed[0].anchorNumber, 600);
        assert.equal(result.filed[0].anchorLabeled, true);
        assert.equal(result.filed[0].anchorNote, null);
        assert.equal(recorded.comments.length, 1, 'the PR conversation gets the explanation');
        assert.equal(recorded.comments[0].number, 600);
        assert.contains(recorded.comments[0].body, '#42');
    });
});

// ── io adapter payload shapes (globals mocked) ──────────────────────────────

suite('tokenBurnIo — bridge payload normalization', function() {

    function ioWith(globals) {
        return loadModule('js/common/tokenBurnIo.js', makeRequire({ './mcpParse.js':
            loadModule('js/common/mcpParse.js', makeRequire({}), {}), './tokenBurnLandingEvidence.js': loadModule('js/common/tokenBurnLandingEvidence.js', makeRequire({ './tokenBurnEval.js': loadModule('js/common/tokenBurnEval.js', makeRequire({ './tokenBurnEvalRows.js': loadModule('js/common/tokenBurnEvalRows.js', makeRequire({}), {}) }), {}) }), {}) }), globals);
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

    test('fetchPrIndex rides gh api --paginate NDJSON: merges open+closed rows (rework r4)', function() {
        var commands = [];
        var io = ioWith({
            cli_execute_command: function (args) {
                commands.push(args.command);
                if (args.command.indexOf('state=open') !== -1) {
                    return { output: '[7,"open","ai/gh-123"]\n' };
                }
                return { output: '[8,"closed","acme/fix"]\n[9,"closed","ai/gh-999"]\n' };
            }
        });
        var index = io.fetchPrIndex(cfg());
        assert.equal(commands.length, 2, 'one gh api call per state');
        assert.equal(commands[0],
            "gh api --paginate 'repos/acme/acme-org/pulls?state=open&per_page=100' --jq '.[] | [.number, .state, .head.ref] | @json'",
            'the verified transport, shell-quoted (r5: the unquoted & backgrounded gh under /bin/sh)');
        assert.equal(commands[1],
            "gh api --paginate 'repos/acme/acme-org/pulls?state=closed&per_page=100' --jq '.[] | [.number, .state, .head.ref] | @json'");
        // The exact r5 bug class: EVERY & must live inside single quotes —
        // sh backgrounds an unquoted & and the next token dies as a command.
        for (var c = 0; c < commands.length; c++) {
            var outsideQuotes = commands[c].replace(/'[^']*'/g, '');
            assert.ok(outsideQuotes.indexOf('&') === -1,
                'no unquoted & may reach /bin/sh: ' + commands[c]);
            assert.ok(commands[c].indexOf("'repos/") !== -1, 'the URL is quote-wrapped');
        }
        assert.equal(index.byNumber['7'].number, 7);
        assert.equal(index.byHead['ai/gh-123'].length, 1);
        assert.equal(index.byNumber['8'].number, 8, 'a closed-without-merge PR is indexed too');
        assert.equal(index.byHead['acme/fix'][0].number, 8);
        assert.equal(index.byNumber['9'].number, 9, 'every NDJSON line indexed');
        assert.equal(index.listingFailed, false);
        assert.equal(index.listingTruncated, false);
    });

    test('fetchPrIndex indexes multi-line NDJSON (rows 162..13 style, >perPage output)', function() {
        var lines = [];
        for (var i = 162; i >= 13; i--) {
            lines.push('[' + i + ',"closed","feat/token-burn-' + i + '"]');
        }
        var io = ioWith({
            cli_execute_command: function (args) {
                return { output: args.command.indexOf('state=closed') !== -1
                    ? lines.join('\n') : '[500,"open","ai/gh-123"]\n' };
            }
        });
        var index = io.fetchPrIndex(cfg());
        assert.equal(index.byNumber['162'].number, 162, 'the newest row indexed');
        assert.equal(index.byNumber['13'].number, 13, 'the OLDEST row indexed too — no bound anywhere');
        assert.equal(index.byHead['feat/token-burn-13'].length, 1, 'head refs resolve from NDJSON lines');
        assert.equal(index.byHead['ai/gh-123'].length, 1);
        assert.equal(index.listingFailed, false);
        assert.equal(index.listingTruncated, false);
    });

    test('fetchPrIndex: EMPTY stdout is a complete-empty index, NOT a failure (rework r4)', function() {
        var io = ioWith({
            cli_execute_command: function () { return { output: '' }; }
        });
        var index = io.fetchPrIndex(cfg());
        assert.deepEqual([index.byNumber, index.listingFailed, index.listingTruncated],
            [{}, false, false], 'zero PRs of that state print nothing through --jq — complete-empty');
    });

    test('fetchPrIndex reads stdout-field and plain-string exec results (commandStdout order)', function() {
        // The stdout field: a bridge spelling that returns raw stdout instead
        // of the wrapper's `output` object field. Explicit output ALWAYS wins
        // (both present → output is the stdout-honoring contract's truth).
        var both = ioWith({
            cli_execute_command: function () {
                return { output: '[7,"open","ai/gh-123"]\n', stdout: '[8,"closed","acme/fix"]\n' };
            }
        }).fetchPrIndex(cfg());
        assert.equal(both.byNumber['7'].number, 7, 'the explicit output field is read first');
        assert.equal(both.byNumber['8'], undefined, 'stdout is NOT consulted when output is present');
        var viaStdout = ioWith({
            cli_execute_command: function () { return { stdout: '[9,"closed","ai/gh-999"]\n' }; }
        }).fetchPrIndex(cfg());
        assert.equal(viaStdout.byNumber['9'].number, 9, 'the stdout field feeds the same NDJSON parse');
        assert.equal(viaStdout.listingFailed, false);
        // A bare-string exec result stringifies through the last fallback.
        var viaString = ioWith({
            cli_execute_command: function () { return '[500,"open","ai/gh-123"]\n'; }
        }).fetchPrIndex(cfg());
        assert.equal(viaString.byNumber['500'].headRefName, 'ai/gh-123');
        assert.equal(viaString.listingFailed, false);
        // No result at all degrades to '' — a complete-empty slice, not junk.
        var viaNothing = ioWith({
            cli_execute_command: function () { return undefined; }
        }).fetchPrIndex(cfg());
        assert.deepEqual([viaNothing.byNumber, viaNothing.byHead, viaNothing.listingFailed],
            [{}, {}, false], 'absent exec result is an empty index, NOT a failure');
    });

    test('fetchPrIndex flags listingFailed on ONE junk line among good lines (unknown slice)', function() {
        var io = ioWith({
            cli_execute_command: function (args) {
                if (args.command.indexOf('state=open') !== -1) return { output: '[7,"open","ai/gh-123"]\n' };
                return { output: '[8,"closed","acme/fix"]\ngh: Not Found\n[9,"closed","ai/gh-999"]\n' };
            }
        });
        var index = io.fetchPrIndex(cfg());
        assert.equal(index.listingFailed, true, 'one unparseable line makes the WHOLE slice unknown');
        assert.equal(index.byNumber['7'].number, 7, 'the healthy (open) slice still lands');
        assert.equal(index.byNumber['8'], undefined, 'the unknown (closed) slice contributes nothing');
        assert.equal(index.byNumber['9'], undefined);
    });

    test('fetchPrIndex flags listingFailed on a CLI throw; the other state still indexes (rework r4)', function() {
        var io = ioWith({
            cli_execute_command: function (args) {
                if (args.command.indexOf('state=open') !== -1) throw new Error('acme bridge down');
                return { output: '[8,"closed","acme/fix"]\n' };
            }
        });
        var index = io.fetchPrIndex(cfg());
        assert.equal(index.listingFailed, true, 'the failed slice is flagged, not swallowed');
        assert.equal(index.listingTruncated, false);
        assert.equal(index.byNumber['8'].number, 8, 'the healthy slice still lands');
        assert.equal(index.byNumber['7'], undefined);
    });

    test('fetchPrIndex: a 150-line NDJSON output is COMPLETE — no row bound anywhere (rework r4)', function() {
        function linesOf(n) {
            var lines = [];
            for (var i = 0; i < n; i++) {
                lines.push('[' + (1000 + i) + ',"closed","acme/branch-' + i + '"]');
            }
            return lines.join('\n');
        }
        var io = ioWith({
            cli_execute_command: function (args) {
                return { output: args.command.indexOf('state=closed') !== -1 ? linesOf(150) : '' };
            }
        });
        var index = io.fetchPrIndex(cfg());
        assert.equal(index.listingTruncated, false, 'no row bound — complete by construction');
        assert.equal(index.listingFailed, false);
        assert.equal(index.byNumber['1149'].number, 1149, 'every line indexed, however many');
    });

    test('fetchIssueState returns the lowercase state and null on any probe failure (D4)', function() {
        assert.equal(ioWith({
            github_get_issue: function (args) {
                assert.equal(args.issueNumber, 123);
                return { state: 'OPEN', labels: [] };
            }
        }).fetchIssueState(cfg(), 123), 'open');
        assert.equal(ioWith({
            github_get_issue: function () { return { message: 'Not Found' }; }
        }).fetchIssueState(cfg(), 123), null, 'error body → null (the caller treats it as ALIVE)');
        assert.equal(ioWith({
            github_get_issue: function () { throw new Error('bridge down'); }
        }).fetchIssueState(cfg(), 123), null, 'transport failure → null');
        assert.equal(ioWith({
            github_get_issue: function () { return { state: 'CLOSED' }; }
        }).fetchIssueState(cfg(), 123), 'closed');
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

    test('searchClosedIssuesByLabel normalizes GitHub REST items: closed_at → closedAt (live polygon bug)', function() {
        var io = ioWith({
            github_search_issues: function (args) {
                assert.equal(args.query, 'is:closed is:issue label:"tb:gh-123"');
                assert.equal(args.workspace, 'acme');
                return { total_count: 1, items: [{
                    number: 171, state: 'closed', closed_at: iso(-90), created_at: iso(-95),
                    updated_at: iso(-89), html_url: 'https://example.com/issues/171' }] };
            }
        });
        assert.deepEqual(io.searchClosedIssuesByLabel(cfg(), 'tb:gh-123'),
            [{ number: 171, state: 'closed', closedAt: iso(-90) }],
            'the adapter owns the REST-snake_case → module-shape translation (the 3 keys the epoch module consumes)');
    });

    test('searchClosedIssuesByLabel unwraps items nested under .data.items', function() {
        var io = ioWith({
            github_search_issues: function () {
                return { data: { total_count: 1, items: [{ number: 8, state: 'closed', closedAt: iso(-40) }] } };
            }
        });
        assert.deepEqual(io.searchClosedIssuesByLabel(cfg(), 'tb:pr-9'),
            [{ number: 8, state: 'closed', closedAt: iso(-40) }]);
    });

    test('searchClosedIssuesByLabel is shape-tolerant: bare list, junk items, empty envelopes never throw', function() {
        assert.deepEqual(
            ioWith({ github_search_issues: function () { return [{ number: 3, closed_at: iso(-20) }]; } })
                .searchClosedIssuesByLabel(cfg(), 'tb:gh-123'),
            [{ number: 3, closedAt: iso(-20) }],
            'a bare-list payload still normalizes (state stays missing — the module accepts it)');
        assert.deepEqual(
            ioWith({ github_search_issues: function () { return { items: [null, 'junk', { number: 4, closed_at: iso(-10) }] }; } })
                .searchClosedIssuesByLabel(cfg(), 'tb:gh-123'),
            [null, 'junk', { number: 4, closedAt: iso(-10) }],
            'non-object items pass through as-is — never throw (the epoch guards handle them)');
        assert.deepEqual(ioWith({ github_search_issues: function () { return {}; } })
            .searchClosedIssuesByLabel(cfg(), 'tb:gh-123'), []);
        assert.deepEqual(ioWith({ github_search_issues: function () { return null; } })
            .searchClosedIssuesByLabel(cfg(), 'tb:gh-123'), []);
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

    test('fetchAnchorLabels reads the anchor labels through github_get_issue', function() {
        var io = ioWith({
            github_get_issue: function (args) {
                assert.equal(args.workspace, 'acme');
                assert.equal(args.repository, 'acme-org');
                assert.equal(args.issueNumber, 154);
                return { state: 'open',
                    labels: [{ name: 'agent:skip' }, 'needs-human', null, {}] };
            }
        });
        assert.deepEqual(io.fetchAnchorLabels(cfg(), 154),
            ['agent:skip', 'needs-human', '', ''],
            'REST shapes normalize to names; junk entries degrade to ""');
    });

    test('fetchAnchorLabels fails open to [] (miss / junk / unmocked bridge)', function() {
        assert.deepEqual(ioWith({ github_get_issue: function () { return { message: 'Not Found' }; } })
            .fetchAnchorLabels(cfg(), 154), []);
        assert.deepEqual(ioWith({ github_get_issue: function () { return 'garbage'; } })
            .fetchAnchorLabels(cfg(), 154), []);
        assert.deepEqual(ioWith({}).fetchAnchorLabels(cfg(), 154), [],
            'read bridge: an unmocked global fails open, never throws');
    });

    test('commentAnchor posts via the candidate chain with OWNER/REPO naming', function() {
        var captured = null;
        var io = ioWith({
            github_create_comment: function (args) { captured = args; return null; }
        });
        var posted = io.commentAnchor(cfg(), 154, 'body text');
        assert.equal(posted.via, 'github_create_comment');
        assert.equal(posted.error, null);
        assert.equal(captured.owner, 'acme', 'write bridge: owner naming');
        assert.equal(captured.repo, 'acme-org', 'write bridge: repo naming');
        assert.equal(captured.pullRequestId, '154', 'the ticket arg is pullRequestId (analyst parity)');
        assert.equal(captured.body, 'body text');
        assert.equal(captured.workspace, undefined);
        assert.equal(captured.repository, undefined);
    });

    test('commentAnchor falls through a failing candidate to the next one', function() {
        var io = ioWith({
            github_create_comment: function () { throw new Error('down'); },
            github_add_issue_comment: function () { return null; }
        });
        var posted = io.commentAnchor(cfg(), 154, 'body');
        assert.equal(posted.via, 'github_add_issue_comment');
        assert.equal(posted.error, null);
    });

    test('commentAnchor uses the LAST candidate when only it exists', function() {
        var captured = null;
        var io = ioWith({
            github_add_pr_comment: function (args) { captured = args; return null; }
        });
        var posted = io.commentAnchor(cfg(), 154, 'body');
        assert.equal(posted.via, 'github_add_pr_comment');
        assert.equal(captured.pullRequestId, '154');
    });

    test('commentAnchor with no available bridge records the error, never throws', function() {
        var posted = ioWith({}).commentAnchor(cfg(), 154, 'body');
        assert.equal(posted.via, null);
        assert.ok(posted.error !== null && posted.error !== undefined,
            'the error is recorded for the reaction record (non-fatal)');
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
            github_list_pr_reviews: function (cfgArgs) {
                reviewCalls.push(cfgArgs.pullRequestId);
                return [];
            },
            github_get_issue: function () { return []; },
            github_get_pr_comments: function () { return []; },
            cli_execute_command: function (args) {
                cliCalls.push(args.command);
                if (args.command.indexOf('gh api --paginate') !== -1 && args.command.indexOf('state=open') !== -1) {
                    return { output: '[77,"open","ai/gh-123"]\n' };
                }
                return { output: '' };
            }
        });
        var keyFrames = [
            { key: 'gh-123', kind: 'issue', number: 123, rows: [], runs: [] },
            { key: 'pr-45', kind: 'pr', number: 45, rows: [], runs: [] }
        ];
        var evidence = io.gatherEvidence(Object.assign(cfg(), { maxKeysPerTick: 25 }), keyFrames);
        assert.deepEqual(reviewCalls.sort(), ['45', '77'],
            'gh-123 reviews the dev PR the gh api index reported on head ai/gh-123');
        assert.ok(evidence.reviews['77'] !== undefined);
        assert.ok(evidence.reviews['45'] !== undefined);
        assert.ok(cliCalls.join(' ').indexOf('commits?sha=ai%2Fgh-123') !== -1,
            'gh-N keys probe their dev branch commits');
        assert.ok(cliCalls.join(' | ').indexOf('gh api --paginate') !== -1,
            'the PR index rides the gh api --paginate NDJSON route (rework r4)');
        assert.equal(cliCalls.length, 3,
            'two gh api state calls + one branch-commits probe (pr-N keys add no branch probe)');
    });

    test('gatherEvidence honors cfg.devBranchPrefix across EVERY probe (r2 FINDING 1)', function() {
        var reviewCalls = [];
        var cliCalls = [];
        var io = ioWith({
            github_list_pr_reviews: function (cfgArgs) {
                reviewCalls.push(cfgArgs.pullRequestId);
                return [];
            },
            github_get_issue: function () { return []; },
            github_get_pr_comments: function () { return []; },
            cli_execute_command: function (args) {
                cliCalls.push(args.command);
                if (args.command.indexOf('gh api --paginate') !== -1 && args.command.indexOf('state=open') !== -1) {
                    return { output: '[77,"open","team/gh-123"]\n' };
                }
                return { output: '' };
            }
        });
        var prefixed = Object.assign(cfg(), { maxKeysPerTick: 25, devBranchPrefix: 'team/gh-' });
        var evidence = io.gatherEvidence(prefixed, [
            { key: 'gh-123', kind: 'issue', number: 123, sourceKeys: ['gh-123', 'pr-500'], rows: [], runs: [] }
        ]);
        assert.deepEqual(reviewCalls, ['77'],
            'review objects probed on the team/gh-123 dev PR (the old code looked at ai/gh-123)');
        assert.ok(cliCalls.join(' ').indexOf('commits?sha=team%2Fgh-123') !== -1,
            'branch commits probed on team/gh-123');
        assert.ok(evidence.reviews['77'] !== undefined);
        assert.ok(evidence.comments['123'] !== undefined, 'the anchor issue thread is probed');
        assert.ok(evidence.comments['500'] !== undefined,
            'the member PR conversation is probed for the marker-comment union (FINDING 2)');
    });

    test('gatherEvidence caps per-key work at maxKeysPerTick', function() {        var labelCalls = 0;
        var keyFrames = [];
        for (var i = 0; i < 12; i++) {
            keyFrames.push({ key: 'gh-' + (200 + i), kind: 'issue', number: 200 + i, rows: [], runs: [] });
        }
        var io = ioWith({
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

// ── gh-1583 — the verdict-marker defaults are single-sourced ────────────────

suite('verdict marker defaults single-sourced (gh-1583)', function() {

    test('DEFAULT_CONFIG re-uses the landing-evidence constant (no drift)', function() {
        var built = makeEntry({});
        assert.deepEqual(built.entry.DEFAULT_CONFIG.verdictCommentMarkers,
            realLandingEvidence.DEFAULT_VERDICT_COMMENT_MARKERS,
            'the defender defaults and the landing probe must share one list');
    });

    test('resolved config carries the shared defaults (override route still wins)', function() {
        var built = makeEntry({});
        var overridden = built.entry.resolveConfig({}, { tokenBurnDefender: { verdictCommentMarkers: ['Project Verdict'] } });
        assert.deepEqual(overridden.verdictCommentMarkers, ['Project Verdict'],
            'project override replaces the shared defaults');
        var def = built.entry.resolveConfig({}, {});
        assert.deepEqual(def.verdictCommentMarkers,
            realLandingEvidence.DEFAULT_VERDICT_COMMENT_MARKERS,
            'without an override the shared default list applies');
    });
});

// ── closed-issue epoch mute (owner design 2026-12-08, Q1–Q4) ────────────────

/** A closed reaction-issue hit for the epoch probe (github_search_issues
 *  shape; `state` defaults closed — pass 'open' to simulate reopen). */
function closedReactionIssue(number, closedAtMinute, state) {
    return { number: number, state: state || 'closed', closedAt: iso(closedAtMinute),
        title: '[token-burn] gh-123 dev: green but no landing (needs-human)' };
}

/** A token row with a genuinely EMPTY source (the row() helper coalesces
 *  '' to 'reported' — P4a fixtures need the raw shape). */
function emptySourceRow(leg, atMin) {
    var r = row(leg, atMin);
    r.source = '';
    return r;
}

suite('tokenBurnDefender — closed-issue epoch mute (action level)', function() {

    test('(a) muted silence — a closed tb: issue mutes the entity: pre-epoch runs produce NO strike, NO filing, NO stamping', function() {
        var recorded = { searches: [], titleSearches: [], creates: [], anchors: [], comments: [], labelProbes: [] };
        var e = makeEntry({});
        var result = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: false } },
            ioOverrides: ioOverrides(recorded, {}, {
                closedIssuesByLabel: { 'tb:gh-123': [closedReactionIssue(42, -40)] }
            })
        }));
        assert.equal(result.success, true);
        assert.deepEqual(result.strikes, [], 'both runs concluded before closedAt — not evidence');
        assert.deepEqual(result.filed, [], 'a muted entity files nothing');
        assert.deepEqual(result.planned, []);
        assert.deepEqual(result.duplicates, []);
        assert.equal(recorded.creates.length, 0, 'no reaction issue');
        assert.equal((recorded.anchors || []).length, 0, 'no anchor stamping');
        assert.equal((recorded.comments || []).length, 0, 'no anchor comment');
        assert.deepEqual(result.epoch.muted, ['gh-123']);
        assert.deepEqual(result.epoch.sources['gh-123'], { issue: 42, closedAt: iso(-40) });
        assert.deepEqual(recorded.closedSearches, ['tb:gh-123'],
            'one closed-issue label search over the entity\'s tb: dedup label set (owner Q4: label-only)');
        assert.equal(result.window.runsScanned, 0, 'the muted entity has zero post-epoch observations');
        assert.equal(result.window.entitiesScanned, 1, 'the muted entity stays scanned — silent, not dropped');
    });

    test('(b) revival — 2 post-epoch no-landing runs file a NEW issue with the Follows-up linkage line', function() {
        var recorded = { searches: [], titleSearches: [], creates: [], anchors: [], comments: [], labelProbes: [] };
        var e = makeEntry({});
        var result = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: false } },
            ioOverrides: ioOverrides(recorded, {}, {
                closedIssuesByLabel: { 'tb:gh-123': [closedReactionIssue(42, -120)] }
            })
        }));
        assert.equal(result.filed.length, 1, 'fresh violations file a NEW issue (the closed one never dedups)');
        assert.equal(result.strikes[0].predicate, 'P1');
        assert.contains(recorded.creates[0].body, 'Follows up #42 (closed at ' + iso(-120) + ')');
        assert.equal(recorded.creates[0].labels.indexOf('tb:gh-123') !== -1, true);
        assert.deepEqual(recorded.anchors, [{ number: 123, labels: ['agent:skip', 'needs-human'] }],
            'the fresh-file path stamps the anchor as today (stampAnchor unchanged)');
        assert.equal(result.epoch.muted.join(','), 'gh-123', 'the revival still carries the epoch provenance');
        assert.equal(recorded.closedSearches.join(','), 'tb:gh-123');
    });

    test('(c) reopen revokes — state=open returns the full history (pre-epoch runs count again)', function() {
        var recorded = { searches: [], titleSearches: [], creates: [], anchors: [], comments: [], labelProbes: [] };
        var e = makeEntry({});
        var result = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: false } },
            ioOverrides: ioOverrides(recorded, {}, {
                closedIssuesByLabel: { 'tb:gh-123': [closedReactionIssue(42, -90, 'open')] }
            })
        }));
        assert.deepEqual(result.epoch.muted, [], 'no epoch — the reopened issue is revoked');
        assert.equal(result.strikes.length, 1, 'the full history window returned');
        assert.equal(result.strikes[0].streak, 2, 'BOTH runs (pre- and post-) count again');
        assert.equal(result.filed.length, 1);
    });

    test('(d) multiple closed issues — max(closedAt) is the epoch', function() {
        var recorded = { searches: [], titleSearches: [], creates: [], anchors: [], comments: [], labelProbes: [] };
        var e = makeEntry({});
        var result = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: true } },
            ioOverrides: ioOverrides(recorded, {}, {
                runs: [
                    run(1, 'gh-123', 'dev', 'success', -120, -110),
                    run(2, 'gh-123', 'dev', 'success', -60, -50),
                    run(3, 'gh-123', 'dev', 'success', -20, -10)
                ],
                rowsMap: { 'issue-123': [row('dev', -109), row('dev', -49), row('dev', -9)] },
                closedIssuesByLabel: { 'tb:gh-123': [closedReactionIssue(40, -120), closedReactionIssue(42, -30)] }
            })
        }));
        assert.deepEqual(result.epoch.sources['gh-123'], { issue: 42, closedAt: iso(-30) },
            'the LATEST close wins (the earliest would unmute evidence closed later)');
        assert.deepEqual(result.epoch.muted, ['gh-123']);
        assert.deepEqual(result.strikes, [], 'runs 1+2 are pre-epoch (dropped), run 3 alone is streak 1 < 2');
        assert.deepEqual(result.planned, []);
    });

    test('(e) label-only probe — a closed issue WITHOUT tb: labels is invisible', function() {
        var recorded = { searches: [], titleSearches: [], creates: [], anchors: [], comments: [], labelProbes: [] };
        var e = makeEntry({});
        var result = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: false } },
            ioOverrides: ioOverrides(recorded, {}, {
                closedIssuesByLabel: {}
            })
        }));
        assert.deepEqual(result.epoch.muted, [], 'the tb: label search misses — no epoch');
        assert.equal(result.strikes.length, 1, 'the full history window applies');
        assert.equal(result.filed.length, 1);
        assert.equal(recorded.closedSearches.indexOf('tb:gh-123') !== -1, true,
            'the probe searched the entity\'s dedup label');
    });

    test('(e2) the live-bug regression: a snake_case closed_at hit (GitHub REST shape, no closedAt) engages the epoch at action level', function() {
        var recorded = { searches: [], titleSearches: [], creates: [], anchors: [], comments: [], labelProbes: [] };
        var e = makeEntry({});
        var result = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: false } },
            ioOverrides: ioOverrides(recorded, {}, {
                closedIssuesByLabel: { 'tb:gh-123': [
                    { number: 171, state: 'closed', closed_at: iso(-40), created_at: iso(-50) }] }
            })
        }));
        assert.deepEqual(result.epoch.muted, ['gh-123'],
            'closed_at (REST snake_case) is a valid closedAt source — the epoch is NOT silently empty');
        assert.deepEqual(result.epoch.sources['gh-123'], { issue: 171, closedAt: iso(-40) });
        assert.deepEqual(result.strikes, [], 'the pre-epoch runs are not evidence');
        assert.deepEqual(result.filed, []);
    });

    test('(e3) a stateless REST hit (server-side is:closed is the authority) still engages; an explicit open one does not', function() {
        var recorded = { searches: [], titleSearches: [], creates: [], anchors: [], comments: [], labelProbes: [] };
        var e = makeEntry({});
        var engaged = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: true } },
            ioOverrides: ioOverrides(recorded, {}, {
                closedIssuesByLabel: { 'tb:gh-123': [{ number: 171, closed_at: iso(-40) }] }
            })
        }));
        assert.deepEqual(engaged.epoch.muted, ['gh-123'], 'a MISSING state accepts');
        assert.deepEqual(engaged.epoch.sources['gh-123'], { issue: 171, closedAt: iso(-40) });
        var revoked = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: true } },
            ioOverrides: ioOverrides(recorded, {}, {
                closedIssuesByLabel: { 'tb:gh-123': [{ number: 171, state: 'open', closed_at: iso(-40) }] }
            })
        }));
        assert.deepEqual(revoked.epoch.muted, [], 'an EXPLICIT open state still revokes (reopen revokes)');
    });

    test('(f) P4a safety — per-entity slicing manufactures no orphan strikes for the muted or any other entity', function() {
        var recorded = { searches: [], titleSearches: [], creates: [], anchors: [], comments: [], labelProbes: [] };
        var e = makeEntry({});
        var result = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: true } },
            ioOverrides: ioOverrides(recorded, {}, {
                runs: [
                    run(1, 'gh-123', 'dev', 'success', -120, -110),
                    run(2, 'gh-200', 'dev', 'success', -120, -110),
                    run(3, 'gh-200', 'dev', 'success', -60, -50)
                ],
                rowsMap: {
                    'issue-123': [row('dev', -109)],
                    'issue-200': [emptySourceRow('dev', -109), emptySourceRow('dev', -49)]
                },
                issueStates: { '123': 'open', '200': 'open' },
                closedIssuesByLabel: { 'tb:gh-123': [closedReactionIssue(42, -40)] }
            })
        }));
        assert.deepEqual(result.epoch.muted, ['gh-123']);
        var gh123Strikes = result.strikes.filter(function (s) { return s.key === 'gh-123'; });
        assert.deepEqual(gh123Strikes, [], 'the muted entity\'s sliced rows/runs fire nothing');
        var p4a = result.strikes.filter(function (s) { return s.predicate === 'P4a'; });
        assert.equal(p4a.length, 1, 'the ALIVE entity keeps its own P4a');
        assert.equal(p4a[0].key, 'gh-200');
        assert.deepEqual(p4a[0].sourceKeys, ['gh-200'], 'the P4a strike belongs to gh-200 alone');
        var gh123Rows = [];
        for (var i = 0; i < p4a[0].rows.length; i++) {
            gh123Rows.push(p4a[0].rows[i].source);
        }
        assert.equal(gh123Rows.join(','), ',', 'gh-200\'s empty-source rows — the muted entity\'s reported row never leaked in');
    });

    test('(g) the verdict + the tick summary carry the epoch block and the epoch-muted counter', function() {
        var recorded = { searches: [], titleSearches: [], creates: [], anchors: [], comments: [], labelProbes: [] };
        var e = makeEntry({});
        var muted = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: true } },
            ioOverrides: ioOverrides(recorded, {}, {
                closedIssuesByLabel: { 'tb:gh-123': [closedReactionIssue(42, -40)] }
            })
        }));
        assert.equal(muted.epoch.muted.join(','), 'gh-123');
        assert.contains(e.entry.summarizeLine(muted), 'epoch-muted 1');
        var clear = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: true } },
            ioOverrides: ioOverrides(recorded, {})
        }));
        assert.equal(clear.epoch.muted.length, 0);
        assert.contains(e.entry.summarizeLine(clear), 'epoch-muted 0');
    });

    test('a throwing closed-issue bridge never blocks the tick (loud, non-fatal)', function() {
        var recorded = { searches: [], titleSearches: [], creates: [], anchors: [], comments: [], labelProbes: [] };
        var e = makeEntry({});
        var result = e.entry.action(paramsOf({
            repo: 'acme/acme-org',
            customParams: { tokenBurnDefender: { dryRun: false } },
            ioOverrides: ioOverrides(recorded, {}, {
                closedIssuesByLabel: { 'tb:gh-123': 'THROW' }
            })
        }));
        assert.deepEqual(result.epoch.muted, [], 'a probe failure = no epoch = full history window');
        assert.equal(result.filed.length, 1, 'the tick proceeds (pre-feature behavior)');
    });
});
