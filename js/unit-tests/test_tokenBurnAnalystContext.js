/**
 * Unit tests for js/tokenBurnAnalystContext.js — the token-burn analyst
 * preCliJSAction (strike-family dossier staging).
 *
 * Covers:
 *  - the kit-lane contract (customParams.tokenBurnAnalyst block):
 *    defenderVerdictPath honored (never hardcoded), dryRun resolution with
 *    DEFAULT TRUE, machineAuthor/repo from jobParams, enabled from the block;
 *  - the OWNER GATE: enabled != true -> structurally inert (ZERO file writes,
 *    untouched io, {success:false, skipped:'disabled'} suppresses the CLI run);
 *  - loud business failures (missing/unparsable verdict, no strikes) — no CLI
 *    on no evidence (prompt hard rule 5);
 *  - the dossier contract (behavior-proven analyst-test fixture shapes):
 *    strikeFamily/keyDossier/containment/providerSignals, tokenRows carrying
 *    request counts only, containment from the verdict's filing records +
 *    tb:<key> search, anchor-silence note on merged anchors;
 *  - struck-keys-only reuse: the defender verdict is the ONLY source of
 *    runs/rows (listRuns/fetchTokenRows NEVER called), evidence probing is
 *    capped at CAP_KEYS.
 *
 * Uses: loadModule(), makeRequire(), assert, test(), suite(). All dmtools
 * globals (file_read, file_write, github_*) are mocked — no real services.
 */

/* global suite, test, assert, loadModule, makeRequire */

// ── loader helpers ───────────────────────────────────────────────────────────

/** The pack requires tokenBurnIo (which requires mcpParse) — resolve the real
 *  pure modules; everything else goes through makeRequire({}). */
function realCommon() {
    var mcpParse = loadModule('js/common/mcpParse.js', makeRequire({}));
    return {
        'mcpParse': mcpParse,                       // tokenBurnIo's ./mcpParse.js (basename match)
        './common/mcpParse.js': mcpParse,
        './common/tokenBurnIo.js': loadModule('js/common/tokenBurnIo.js', makeRequire({ 'mcpParse': mcpParse, './tokenBurnLandingEvidence.js': loadModule('js/common/tokenBurnLandingEvidence.js', makeRequire({ './tokenBurnEval.js': loadModule('js/common/tokenBurnEval.js', makeRequire({ './tokenBurnEvalRows.js': loadModule('js/common/tokenBurnEvalRows.js', makeRequire({}), {}) }), {}) }), {}) })),
        './common/tokenBurnAnalystResolve.js': loadModule('js/common/tokenBurnAnalystResolve.js', makeRequire({})),
        './common/tokenBurnAnalystFiling.js': loadModule('js/common/tokenBurnAnalystFiling.js', makeRequire({})),
        './common/tokenBurnAnalystDossier.js': loadModule('js/common/tokenBurnAnalystDossier.js',
            makeRequire({
                './tokenBurnAnalystFiling.js': loadModule('js/common/tokenBurnAnalystFiling.js', makeRequire({})),
                './tokenBurnIo.js': loadModule('js/common/tokenBurnIo.js', makeRequire({ 'mcpParse': mcpParse, './tokenBurnLandingEvidence.js': loadModule('js/common/tokenBurnLandingEvidence.js', makeRequire({ './tokenBurnEval.js': loadModule('js/common/tokenBurnEval.js', makeRequire({ './tokenBurnEvalRows.js': loadModule('js/common/tokenBurnEvalRows.js', makeRequire({}), {}) }), {}) }), {}) }))
            }))
    };
}

function packRequire() {
    return makeRequire(realCommon());
}

function loadContext(mocks) {
    return loadModule('js/tokenBurnAnalystContext.js', packRequire(), mocks || {});
}

// ── fixtures ─────────────────────────────────────────────────────────────────

function defenderVerdict(extra) {
    var verdict = {
        success: true,
        dryRun: false,
        repository: 'acme/acme-org',
        generatedAt: '2026-12-02T10:00:00Z',
        window: { workflowFile: 'ai-teammate.yml', keysWithoutEvidence: [] },
        strikes: [{
            key: 'gh-999',
            legType: 'dev',
            predicate: 'P1',
            streak: 2,
            threshold: 2,
            runs: [
                { runId: 11, url: 'https://example/actions/runs/11', conclusion: 'success',
                    startedAt: '2026-12-02T09:50:00Z', endedAt: '2026-12-02T09:55:00Z', durationMinutes: 5 },
                { runId: 12, url: 'https://example/actions/runs/12', conclusion: 'success',
                    startedAt: '2026-12-02T09:56:00Z', endedAt: '2026-12-02T10:01:00Z', durationMinutes: 5 }
            ],
            rows: [
                { key: 'issue-999', leg: 'dev', requests: 5, source: 'reported',
                    at: '2026-12-02T09:55:30Z', runId: 11,
                    prompt: 100, completion: 20, total: 120, cacheRead: 0, model: 'm' },
                { key: 'issue-999', leg: 'dev', requests: 7, source: 'reported',
                    at: '2026-12-02T10:00:30Z', runId: 12,
                    prompt: 200, completion: 30, total: 230, cacheRead: 0, model: 'm' }
            ],
            missingPostconditions: ['no PR with head ai/gh-999', 'no ai_developed label']
        }],
        filed: [{
            key: 'gh-999', predicate: 'P1', action: 'filed',
            title: '[token-burn] gh-999 dev: green but no landing (needs-human)',
            issueNumber: 321, url: 'https://example/acme/acme-org/issues/321',
            anchorNumber: 999, anchorLabeled: true, anchorLabelError: null
        }],
        duplicates: [],
        suppressedCiHeal: [],
        observed: [],
        planned: []
    };
    for (var k in (extra || {})) {
        if (extra.hasOwnProperty(k)) verdict[k] = extra[k];
    }
    return verdict;
}

/** Mock realm: file_read over a map (the default verdict staged at the kit's
 *  checkout location unless overridden), recorded file_write, guarded io probes. */
function realm(opts) {
    var calls = { writes: [], evidence: [], prIndex: [], searches: [], labels: [] };
    var files = { 'outputs/token_burn_defender_result.json': JSON.stringify(defenderVerdict()) };
    for (var p in (opts && opts.files ? opts.files : {})) {
        if (opts.files.hasOwnProperty(p)) files[p] = opts.files[p];
    }
    var mocks = {
        file_read: function (o) {
            var p = o && (o.path || o);
            return files[p] !== undefined ? files[p] : null;
        },
        file_write: function (o) { calls.writes.push(o); }
    };
    var ioOverrides = {
        gatherEvidence: function (cfg, keyList) {
            calls.evidence.push(keyList.map(function (k) { return k.key; }));
            return { prs: { byNumber: {}, byHead: {} }, labels: {}, reviews: {}, comments: {}, commits: {}, coveredKeys: {} };
        },
        fetchPrIndex: function (cfg) {
            calls.prIndex.push(cfg);
            return { byNumber: {}, byHead: {} };
        },
        searchOpenIssuesByLabel: function (cfg, label) {
            calls.searches.push(label);
            return (opts && opts.openByLabel && opts.openByLabel[label]) || [];
        }
    };
    return {
        mod: loadContext(mocks),
        calls: calls,
        ioOverrides: ioOverrides,
        params: function (extra) {
            var params = {
                jobParams: {
                    customParams: { tokenBurnAnalyst: { enabled: true, dryRun: true, defenderVerdictPath: '' } },
                    ioOverrides: ioOverrides
                }
            };
            for (var k in (extra || {})) {
                if (extra.hasOwnProperty(k)) params.jobParams[k] = extra[k];
            }
            return params;
        }
    };
}

function writtenOf(calls, path) {
    for (var i = calls.writes.length - 1; i >= 0; i--) {
        if (calls.writes[i].path === path) return JSON.parse(calls.writes[i].content);
    }
    return null;
}

// ── flag resolution (kit-lane contract) ──────────────────────────────────────

suite('tokenBurnAnalystContext.resolveEnabled', function () {
    test('knob block wins over legacy top-level; default is disabled', function () {
        var mod = loadContext();
        assert.equal(mod.resolveEnabled({ tokenBurnAnalyst: { enabled: true }, enabled: false }), true);
        assert.equal(mod.resolveEnabled({ tokenBurnAnalyst: { enabled: false }, enabled: true }), false);
        assert.equal(mod.resolveEnabled({ enabled: true }), true);
        assert.equal(mod.resolveEnabled({ tokenBurnAnalyst: {} }), false);
        assert.equal(mod.resolveEnabled({}), false);
        assert.equal(mod.resolveEnabled(null), false);
    });

    test('normalizeEnabled: boolean and string flags, junk = disabled', function () {
        var mod = loadContext();
        assert.equal(mod.normalizeEnabled(true), true);
        assert.equal(mod.normalizeEnabled('true'), true);
        assert.equal(mod.normalizeEnabled('TRUE'), true);
        assert.equal(mod.normalizeEnabled(false), false);
        assert.equal(mod.normalizeEnabled('false'), false);
        assert.equal(mod.normalizeEnabled(''), false);
        assert.equal(mod.normalizeEnabled(null), false);
        assert.equal(mod.normalizeEnabled(undefined), false);
        assert.equal(mod.normalizeEnabled('yes'), false);
    });
});

suite('tokenBurnAnalystContext.resolveVerdictPath (defenderVerdictPath honored)', function () {
    test('the knob block path WINS and is never replaced by a hardcoded name', function () {
        var mod = loadContext();
        assert.equal(
            mod.resolveVerdictPath({ tokenBurnAnalyst: { defenderVerdictPath: '/tmp/tick-42/verdict.json' } }),
            '/tmp/tick-42/verdict.json');
        // a blank block path falls back to the kit checkout location
        assert.equal(mod.resolveVerdictPath({ tokenBurnAnalyst: { defenderVerdictPath: '' } }), mod.DEFAULT_VERDICT_PATH);
        // legacy top-level alias still tolerated
        assert.equal(mod.resolveVerdictPath({ verdictPath: 'legacy.json' }), 'legacy.json');
        assert.equal(mod.resolveVerdictPath(null), mod.DEFAULT_VERDICT_PATH);
    });
});

suite('tokenBurnAnalystContext.resolveDryRun / machineAuthor / repo', function () {
    test('dryRun: block wins, legacy falls back, NOTHING set defaults TRUE', function () {
        var mod = loadContext();
        assert.equal(mod.resolveDryRun({ tokenBurnAnalyst: { dryRun: false }, dryRun: true }), false);
        assert.equal(mod.resolveDryRun({ tokenBurnAnalyst: { dryRun: 'false' } }), false);
        assert.equal(mod.resolveDryRun({ tokenBurnAnalyst: {}, dryRun: 'true' }), true);
        assert.equal(mod.resolveDryRun({ tokenBurnAnalyst: {} }), true);
        assert.equal(mod.resolveDryRun(null), true);
    });

    test('machineAuthor: jobParams wins (kit contract), then block, then legacy customParams', function () {
        var mod = loadContext();
        var custom = { tokenBurnAnalyst: { machineAuthor: 'block-login' }, machineAuthor: 'custom-login' };
        assert.equal(mod.resolveMachineAuthor({ jobParams: { machineAuthor: 'workflow-login' } }, custom), 'workflow-login');
        assert.equal(mod.resolveMachineAuthor({ jobParams: {} }, custom), 'block-login');
        assert.equal(mod.resolveMachineAuthor({ jobParams: {} }, { machineAuthor: 'custom-login' }), 'custom-login');
        assert.equal(mod.resolveMachineAuthor({ jobParams: {} }, {}), '');
        assert.equal(mod.resolveMachineAuthor(null, null), '');
    });

    test('repo: jobParams.repo (owner/name) wins over the legacy targetRepository', function () {
        var mod = loadContext();
        var fromJob = mod.resolveRepoCfg({ jobParams: { repo: 'acme/acme-org' } }, { targetRepository: 'other/thing' });
        assert.equal(fromJob.owner, 'acme');
        assert.equal(fromJob.repo, 'acme-org');
        assert.equal(fromJob.repository, 'acme/acme-org');
        var fromCustom = mod.resolveRepoCfg({ jobParams: {} }, { targetRepository: 'acme/acme-org' });
        assert.equal(fromCustom.repository, 'acme/acme-org');
        var unbound = mod.resolveRepoCfg({ jobParams: {} }, {});
        assert.equal(unbound.owner, '');
        assert.equal(unbound.repo, '');
    });
});

// ── verdict read ─────────────────────────────────────────────────────────────

suite('tokenBurnAnalystContext.readVerdict', function () {
    test('missing file / unparsable JSON / non-object are business failures', function () {
        var files = { 'ok.json': '{"strikes":[]}', 'bad.json': '{not json', 'arr.json': '[1,2]' };
        var mod = loadModule('js/tokenBurnAnalystContext.js', packRequire(), {
            file_read: function (o) {
                var p = o && (o.path || o);
                return files[p] !== undefined ? files[p] : null;
            }
        });
        assert.equal(mod.readVerdict('nope.json', null).ok, false);
        assert.equal(mod.readVerdict('bad.json', null).ok, false);
        assert.equal(mod.readVerdict('arr.json', null).ok, false); // JSON array is not a verdict object
        assert.equal(mod.readVerdict('ok.json', null).ok, true);
    });

    test('a CWD-relative path falls back to the working directory prefix', function () {
        var mod = loadModule('js/tokenBurnAnalystContext.js', packRequire(), {
            file_read: function (o) {
                var p = o && (o.path || o);
                return p === '/repo/outputs/token_burn_defender_result.json' ? JSON.stringify(defenderVerdict()) : null;
            }
        });
        var read = mod.readVerdict('outputs/token_burn_defender_result.json', '/repo');
        assert.equal(read.ok, true);
        assert.equal(read.verdict.repository, 'acme/acme-org');
    });
});

// ── action: the owner gate (structural inertness) ────────────────────────────

suite('tokenBurnAnalystContext.action: disabled pack', function () {
    test('enabled absent -> ZERO io: no file writes, io probes untouched, CLI suppressed', function () {
        var m = realm({});
        var params = {
            jobParams: { customParams: {}, ioOverrides: m.ioOverrides }
        };
        var res = m.mod.action(params);
        assert.equal(res.success, false);
        assert.equal(res.skipped, 'disabled');
        assert.equal(res.disabled, true);
        assert.equal(m.calls.writes.length, 0, 'disabled pack must not write anything');
        assert.equal(m.calls.evidence.length, 0, 'disabled pack must not probe evidence');
        assert.equal(m.calls.prIndex.length, 0, 'disabled pack must not probe PRs');
        assert.equal(m.calls.searches.length, 0, 'disabled pack must not search issues');
    });

    test('enabled false / junk in the knob block is equally inert', function () {
        var m = realm({});
        assert.equal(m.mod.action({ jobParams: { customParams: { tokenBurnAnalyst: { enabled: false } } } }).skipped, 'disabled');
        assert.equal(m.mod.action({ jobParams: { customParams: { tokenBurnAnalyst: { enabled: 'junk' } } } }).skipped, 'disabled');
        assert.equal(m.calls.writes.length, 0);
    });
});

// ── action: loud failures (no evidence -> no CLI) ────────────────────────────

suite('tokenBurnAnalystContext.action: loud business failures', function () {
    test('missing verdict file -> {success:false}, no file writes (hard rule 5 loudness)', function () {
        var m = realm({ files: { 'outputs/token_burn_defender_result.json': null } }); // checkout location empty
        var res = m.mod.action(m.params());
        assert.equal(res.success, false);
        assert.ok(res.error.indexOf('not readable') !== -1);
        assert.equal(m.calls.writes.length, 0, 'no dossier may be staged from nothing');
    });

    test('unparsable verdict -> {success:false}', function () {
        var m = realm({ files: { 'outputs/token_burn_defender_result.json': '{not json' } });
        var res = m.mod.action(m.params());
        assert.equal(res.success, false);
        assert.ok(res.error.indexOf('not parsable') !== -1);
        assert.equal(m.calls.writes.length, 0);
    });

    test('verdict without strikes -> {success:false} (nothing to analyze)', function () {
        var m = realm({ files: { 'outputs/token_burn_defender_result.json': JSON.stringify({ success: true, strikes: [] }) } });
        var res = m.mod.action(m.params());
        assert.equal(res.success, false);
        assert.ok(res.error.indexOf('no strikes') !== -1);
        assert.equal(m.calls.writes.length, 0);
    });
});

// ── action: staging (kit contract + fixture dossier contract) ────────────────

suite('tokenBurnAnalystContext.action: dossier staging', function () {
    test('honors defenderVerdictPath from the knob block and stages both files', function () {
        var m = realm({ files: { '/artifacts/tick-42/token-burn-defender-verdict.json': JSON.stringify(defenderVerdict()) } });
        var params = m.params();
        params.jobParams.customParams.tokenBurnAnalyst.defenderVerdictPath = '/artifacts/tick-42/token-burn-defender-verdict.json';
        var res = m.mod.action(params);
        assert.equal(res, true);
        assert.equal(m.calls.writes.length, 2, 'context + params staged');
        var paths = m.calls.writes.map(function (w) { return w.path; });
        assert.ok(paths.indexOf('input/token_burn_analyst_context.md') !== -1);
        assert.ok(paths.indexOf('input/token_burn_analyst_params.json') !== -1);
    });

    test('params file carries the exact fixture shape {dryRun, machineAuthor, targetRepository, fuse}', function () {
        var m = realm({});
        var params = m.params({ repo: 'acme/acme-org', machineAuthor: 'workflow-login' });
        params.jobParams.customParams.tokenBurnAnalyst.dryRun = false;
        assert.equal(m.mod.action(params), true);
        var staged = writtenOf(m.calls, 'input/token_burn_analyst_params.json');
        assert.deepEqual(Object.keys(staged).sort(), ['dryRun', 'fuse', 'machineAuthor', 'targetRepository']);
        assert.equal(staged.dryRun, false);
        assert.equal(staged.machineAuthor, 'workflow-login');
        assert.equal(staged.targetRepository, 'acme/acme-org');
        assert.ok(staged.fuse.indexOf('token-burn strike') === 0);
        assert.ok(staged.fuse.indexOf('gh-999') !== -1);
        assert.ok(staged.fuse.indexOf('2026-12-02T10:00:00Z') !== -1, 'fuse names the defender tick');
    });

    test('context file mirrors the proven fixture sections', function () {
        var m = realm({});
        assert.equal(m.mod.action(m.params({ repo: 'acme/acme-org' })), true);
        var dossier = writtenOf(m.calls, 'input/token_burn_analyst_context.md');
        assert.deepEqual(Object.keys(dossier), ['strikeFamily', 'keyDossier', 'containment', 'providerSignals']);

        assert.deepEqual(dossier.strikeFamily.keys, ['gh-999']);
        assert.equal(dossier.strikeFamily.legType, 'dev');
        assert.deepEqual(dossier.strikeFamily.predicates, ['P1']);
        assert.equal(dossier.strikeFamily.strikeRecords.length, 1);
        var rec = dossier.strikeFamily.strikeRecords[0];
        assert.equal(rec.predicate, 'P1');
        assert.equal(rec.runs.length, 2);
        assert.equal(rec.missingPostconditions.length, 2);
        // tokenRows: request counts ONLY (proven tokens:null honesty — no amounts)
        assert.deepEqual(Object.keys(rec.tokenRows[0]).sort(),
            ['key', 'leg', 'requests', 'rowAt', 'runId', 'source']);
        assert.equal(rec.tokenRows[0].requests, 5);
        assert.equal(rec.tokenRows[0].source, 'reported');

        var kd = dossier.keyDossier['gh-999'];
        assert.equal(kd.anchor.number, 999);
        assert.equal(kd.anchor.type, 'issue');
        assert.equal(kd.spendTotals.requests, 12);
        assert.equal(kd.spendTotals.tokenRows, 2);
        assert.deepEqual(kd.spendTotals.sources, ['reported']);

        // containment: verdict filing record wins, agent:skip stamped this tick
        assert.equal(dossier.containment.filedIssues.length, 1);
        assert.equal(dossier.containment.filedIssues[0].number, 321);
        assert.equal(dossier.containment.agentSkipOnAnchor['gh-999'], true);
        assert.equal(dossier.containment.anchorPr['gh-999'].state, 'none');
        assert.ok(dossier.containment.anchorPr['gh-999'].note.indexOf('issue-anchored') !== -1);
    });

    test('agent:skip lands in the dossier even when the live label read fails (verdict anchorLabeled)', function () {
        var m = realm({});
        assert.equal(m.mod.action(m.params()), true);
        var dossier = writtenOf(m.calls, 'input/token_burn_analyst_context.md');
        assert.equal(dossier.containment.agentSkipOnAnchor['gh-999'], true);
        assert.ok(dossier.containment.anchorLabels['gh-999'].indexOf('agent:skip') !== -1);
    });

    test('tb:<key> search adds historical filed issues, deduped by number', function () {
        var m = realm({ openByLabel: { 'tb:gh-999': [{ number: 321, title: '[token-burn] gh-999 dev: green but no landing (needs-human)', labels: ['token-burn', 'tb:gh-999'] }] } });
        assert.equal(m.mod.action(m.params()), true);
        var dossier = writtenOf(m.calls, 'input/token_burn_analyst_context.md');
        assert.equal(dossier.containment.filedIssues.length, 1, 'no duplicate row for the same issue');
        assert.deepEqual(dossier.containment.filedIssues[0].labels, ['token-burn', 'tb:gh-999']);
        assert.equal(dossier.containment.filedIssues[0].assignee, null, 'the defender never assigns');
    });

    test('merged anchor PR carries the anchor-silence note', function () {
        var m = realm({});
        // feed a merged dev PR through the pr-index probe
        m.ioOverrides.fetchPrIndex = function () {
            return { byNumber: {}, byHead: { 'ai/gh-999': [{ number: 555, state: 'merged', mergedAt: '2026-12-01T08:00:00Z', title: 'Add export', headRefName: 'ai/gh-999' }] } };
        };
        assert.equal(m.mod.action(m.params()), true);
        var dossier = writtenOf(m.calls, 'input/token_burn_analyst_context.md');
        var anchorPr = dossier.containment.anchorPr['gh-999'];
        assert.equal(anchorPr.state, 'merged');
        assert.equal(anchorPr.mergedAt, '2026-12-01T08:00:00Z');
        assert.ok(anchorPr.note.indexOf('MERGED') !== -1);
        assert.ok(anchorPr.note.indexOf('anchor silence') !== -1);
    });

    test('evidence probing is capped and struck-keys-only (verdict reuse: no re-fetch)', function () {
        // 30 struck keys -> CAP_KEYS (25) probed, 5 omitted
        var strikes = [];
        var filed = [];
        for (var i = 1; i <= 30; i++) {
            strikes.push({ key: 'gh-' + i, legType: 'dev', predicate: 'P1', streak: 2, threshold: 2, runs: [], rows: [], missingPostconditions: [] });
            filed.push({ key: 'gh-' + i, predicate: 'P1', action: 'filed', title: '[token-burn] gh-' + i, issueNumber: 1000 + i, anchorNumber: i, anchorLabeled: false });
        }
        var m = realm({ files: { 'outputs/token_burn_defender_result.json': JSON.stringify(defenderVerdict({ strikes: strikes, filed: filed })) } });
        var probed = [];
        m.ioOverrides.gatherEvidence = function (cfg, keyList) {
            for (var i = 0; i < keyList.length; i++) probed.push(keyList[i].key);
            return { prs: { byNumber: {}, byHead: {} }, labels: {}, reviews: {}, comments: {}, commits: {}, coveredKeys: {} };
        };
        assert.equal(m.mod.action(m.params()), true);
        assert.equal(probed.length, m.mod.CAP_KEYS);
        assert.ok(probed.indexOf('gh-30') === -1, 'keys beyond the cap are NOT probed');
        var dossier = writtenOf(m.calls, 'input/token_burn_analyst_context.md');
        assert.deepEqual(dossier.strikeFamily.keysOmitted, ['gh-26', 'gh-27', 'gh-28', 'gh-29', 'gh-30']);
        assert.equal(Object.keys(dossier.keyDossier).length, m.mod.CAP_KEYS);
        // the io seam only ever exposes evidence probes — listRuns/fetchTokenRows
        // are not part of the analyst's contract (the verdict IS the run/row source)
        assert.equal(typeof m.ioOverrides.listRuns, 'undefined');
        assert.equal(typeof m.ioOverrides.fetchTokenRows, 'undefined');
    });
});

// ── pack surface contract (config + prompt wire the same names) ──────────────

suite('token_burn_analyst pack contract (config + prompt)', function () {
    var PACK_JSON_TEXT = null;
    var PROMPT_TEXT = null;
    try {
        PACK_JSON_TEXT = file_read({ path: 'token_burn_analyst.json' });
    } catch (eCfg) { PACK_JSON_TEXT = null; }
    try {
        PROMPT_TEXT = file_read({ path: 'prompts/token_burn_analyst.md' });
    } catch (ePrompt) { PROMPT_TEXT = null; }

    test('config: DORMANT defaults (enabled false, dryRun true) and a REAL CLI run', function () {
        assert.ok(PACK_JSON_TEXT, 'token_burn_analyst.json must be readable from the repo root');
        var cfg = JSON.parse(PACK_JSON_TEXT);
        assert.equal(cfg.name, 'Teammate');
        var block = cfg.params.customParams.tokenBurnAnalyst;
        assert.equal(block.enabled, false, 'owner gate: the pack ships DORMANT');
        assert.equal(block.dryRun, true, 'ships report-only; REAL flips on the two enabled repos');
        assert.equal(block.defenderVerdictPath, '', 'the workflow always passes the artifact path');
        assert.equal(cfg.params.skipAIProcessing, undefined, 'a REAL Teammate job — the CLI must run');
        assert.equal(cfg.params.preCliJSAction, 'agents/js/tokenBurnAnalystContext.js');
        assert.equal(cfg.params.postJSAction, 'agents/js/tokenBurnAnalystPost.js');
        assert.equal(cfg.params.metadata.contextId, 'token_burn_analyst');
        assert.deepEqual(cfg.params.cliCommands, ['./agents/scripts/run-agent.sh']);
        var prompts = cfg.params.cliPrompts;
        assert.ok(prompts.indexOf('./agents/prompts/token_burn_analyst.md') !== -1);
        assert.ok(prompts.indexOf('./agents/instructions/common/agent_task_preamble.md') !== -1);
        assert.ok(prompts.indexOf('./agents/instructions/common/response_output.md') !== -1);
    });

    test('prompt references the exact files the preJS stages (Step 0 names match)', function () {
        assert.ok(PROMPT_TEXT, 'prompts/token_burn_analyst.md must be readable');
        assert.ok(PROMPT_TEXT.indexOf('input/token_burn_analyst_params.json') !== -1);
        assert.ok(PROMPT_TEXT.indexOf('input/token_burn_analyst_context.md') !== -1);
        assert.ok(PROMPT_TEXT.indexOf('outputs/response.md') !== -1);
        assert.equal(PROMPT_TEXT.indexOf('DRAFT'), -1, 'the draft header/status blockquote is stripped');
        assert.ok(PROMPT_TEXT.indexOf('# Token-Burn Analyst') !== -1);
        // the verdict vocabulary the post action routes on
        assert.ok(PROMPT_TEXT.indexOf('"active-burn"') !== -1);
        assert.ok(PROMPT_TEXT.indexOf('`contained`') !== -1);
        assert.ok(PROMPT_TEXT.indexOf('`clean`') !== -1);
        // dossier sections the preJS builds, as the prompt's Step 0 promises
        assert.ok(PROMPT_TEXT.indexOf('strikeFamily') !== -1);
        assert.ok(PROMPT_TEXT.indexOf('keyDossier') !== -1);
        assert.ok(PROMPT_TEXT.indexOf('containment') !== -1);
        assert.ok(PROMPT_TEXT.indexOf('providerSignals') !== -1);
    });

    test('module targets match the staged file names', function () {
        var mod = loadContext();
        assert.equal(mod.ANALYST_CONTEXT_TARGET, 'input/token_burn_analyst_context.md');
        assert.equal(mod.ANALYST_PARAMS_TARGET, 'input/token_burn_analyst_params.json');
    });
});

// ── dossier builders (pure functions) ────────────────────────────────────────

suite('tokenBurnAnalystContext.pure builders', function () {
    test('labelNames: strings and {name} objects, deduped', function () {
        var mod = loadContext();
        assert.deepEqual(mod.labelNames(['a', { name: 'b' }, { name: 'a' }, '', null]), ['a', 'b']);
        assert.deepEqual(mod.labelNames(null), []);
    });

    test('anchorNumberFromKey: gh-N / pr-N only', function () {
        var mod = loadContext();
        assert.equal(mod.anchorNumberFromKey('gh-154'), 154);
        assert.equal(mod.anchorNumberFromKey('pr-45'), 45);
        assert.equal(mod.anchorNumberFromKey('gh-abc'), null);
        assert.equal(mod.anchorNumberFromKey(''), null);
    });

    test('groupStrikes: first-seen order, grouped, capped with keysOmitted', function () {
        var mod = loadContext();
        var grouped = mod.groupStrikes([
            { key: 'gh-2', legType: 'dev' }, { key: 'gh-2', legType: 'dev' },
            { key: 'pr-7', legType: 'review' }, { key: '', legType: 'dev' }
        ]);
        assert.deepEqual(grouped.order, ['gh-2', 'pr-7']);
        assert.equal(grouped.groups['gh-2'].length, 2);
        assert.deepEqual(grouped.omitted, []);
    });

    test('buildFuse: single-line summary naming the family and the tick', function () {
        var mod = loadContext();
        var dossier = { strikeFamily: { keys: ['gh-9', 'gh-10'], legType: 'dev', predicates: ['P1', 'P4b'], strikeRecords: [{ legType: 'dev', predicate: 'P1', streak: 2, threshold: 2 }] } };
        var fuse = mod.buildFuse(dossier.strikeFamily, { generatedAt: '2026-12-02T10:00:00Z' });
        assert.equal(fuse, 'token-burn strike gh-9+gh-10/dev/P1 streak 2/2 (tick 2026-12-02T10:00:00Z)');
    });

    test('providerSignals: unique row sources + honest no-log-access note', function () {
        var m = realm({
            files: {
                'outputs/token_burn_defender_result.json': JSON.stringify(defenderVerdict({
                    strikes: [defenderVerdict().strikes[0], {
                        key: 'pr-7', legType: 'review', predicate: 'P4a', streak: 2, threshold: 2,
                        runs: [], rows: [
                            { key: 'pr-7', leg: 'review', requests: 1, source: 'estimated', at: 't', runId: 99 },
                            { key: 'pr-7', leg: 'review', requests: 2, source: '', at: 't', runId: 100 }
                        ],
                        missingPostconditions: []
                    }]
                }))
            }
        });
        assert.equal(m.mod.action(m.params()), true);
        var dossier = writtenOf(m.calls, 'input/token_burn_analyst_context.md');
        assert.deepEqual(dossier.providerSignals.observed, ['reported', 'estimated', '']);
        assert.ok(dossier.providerSignals.note.indexOf('NOT visible') !== -1);
    });
});
