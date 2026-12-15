/**
 * Unit tests for js/common/tokenBurnEval.js — the pure evaluation frame.
 *
 * Pins predicates.md §0: key = displayTitle first token; legType from the
 * row.leg ONLY (U3 raw-title-tail guard); concluded runs only; the run↔row
 * join window ([end − before, end + grace], closest row wins); workflow
 * scope + exclusion filters (FP guards 6 and 8); the evalWindowRuns history
 * cap; and the streak machinery (newest-first walk = "latest N all violate",
 * landing resets implicit, cancelled neither counts nor resets).
 */
/* global suite, test, assert, loadModule, makeRequire */

var tokenBurnEval = loadModule('js/common/tokenBurnEval.js',
    makeRequire({ './tokenBurnEvalRows.js': loadModule('js/common/tokenBurnEvalRows.js', makeRequire({}), {}) }), {});

var NOW = Date.parse('2026-12-01T12:00:00Z');

function cfgOf(overrides) {
    var cfg = {
        graceMinutes: 15,
        strikeThreshold: 2,
        evalWindowRuns: 10,
        caps: { dev: 60, review: 40, rework: 50 },
        stormMultiplier: 2,
        volumeShortRunMinutes: 20,
        observeOnly: {},
        excludeWorkflows: ['token-burn.yml', 'ci-chaos.yml', 'ci-code-chaos.yml'],
        workflowFile: 'ai-teammate.yml',
        maxKeysPerTick: 25,
        perPage: 100,
        rowWindowBeforeMinutes: 2,
        verdictCommentMarkers: ['Automated PR Review Completed'],
        devBranchPrefix: 'ai/gh-',
        devLandedLabel: 'ai_developed'
    };
    for (var k in (overrides || {})) {
        if (overrides.hasOwnProperty(k)) cfg[k] = overrides[k];
    }
    return cfg;
}

function run(id, key, conclusion, startIso, endIso, workflowName, titleTail) {
    return {
        id: id,
        displayTitle: key + (titleTail !== undefined ? titleTail : ' leg'),
        conclusion: conclusion,
        status: 'completed',
        createdAt: startIso,
        updatedAt: endIso,
        url: 'https://example.com/acme/acme-org/actions/runs/' + id,
        workflowName: workflowName === undefined ? 'ai-teammate.yml' : workflowName
    };
}

function row(leg, atIso, requests, source) {
    return { leg: leg, at: atIso, requests: requests, source: source || 'reported',
        total: 1000, prompt: 800, completion: 200, cacheRead: 0, model: 'acme-model' };
}

function iso(minuteOffsetFromNow) {
    return new Date(NOW + minuteOffsetFromNow * 60000).toISOString();
}

// ── key / row-key shapes ─────────────────────────────────────────────────────

suite('tokenBurnEval — key extraction', function() {

    test('key is the displayTitle first token (U2)', function() {
        assert.equal(tokenBurnEval.keyOf('gh-123 dev leg'), 'gh-123');
        assert.equal(tokenBurnEval.keyOf('pr-45 review'), 'pr-45');
    });

    test('raw template tail does not disturb the key (FP guard 7: U3)', function() {
        var raw = 'gh-123 · ${ github.event_name == \'workflow_dispatch\' && inputs.issue || ... }';
        assert.equal(tokenBurnEval.keyOf(raw), 'gh-123');
    });

    test('factory-leg title with a leg prefix finds the key token (dmtools-agents dispatch shape)', function() {
        assert.equal(tokenBurnEval.keyOf('teammate: workflow_dispatch # · pr-1573 review'), 'pr-1573');
        assert.equal(tokenBurnEval.keyOf('teammate: workflow_dispatch # · gh-401 dev'), 'gh-401');
    });

    test('a title with no key-shaped token yields null (cannot join anything)', function() {
        assert.equal(tokenBurnEval.keyOf('refactor: internal cleanup pass'), null);
    });

    test('missing or blank title yields null key', function() {
        assert.equal(tokenBurnEval.keyOf(null), null);
        assert.equal(tokenBurnEval.keyOf('   '), null);
    });

    test('keyKind/numberFromKey classify gh-N and pr-N', function() {
        assert.equal(tokenBurnEval.keyKind('gh-123'), 'issue');
        assert.equal(tokenBurnEval.keyKind('pr-45'), 'pr');
        assert.equal(tokenBurnEval.keyKind('other-9'), null);
        assert.equal(tokenBurnEval.numberFromKey('gh-123'), 123);
        assert.equal(tokenBurnEval.numberFromKey('pr-45'), 45);
    });

    test('rowKeyFor maps gh-N to the issue-N token map key (U5)', function() {
        assert.equal(tokenBurnEval.rowKeyFor('gh-123'), 'issue-123');
        assert.equal(tokenBurnEval.rowKeyFor('pr-45'), 'pr-45');
        assert.equal(tokenBurnEval.rowKeyFor('zz-1'), null);
    });
});

// ── concluded-only + scope filters ──────────────────────────────────────────

suite('tokenBurnEval — scopedRuns (FP guards 2, 6, 8)', function() {

    test('only concluded runs survive: queued/in_progress/cancelled dropped', function() {
        var runs = [
            run(1, 'gh-123', 'success', iso(-60), iso(-50)),
            run(2, 'gh-123', 'queued', iso(-40), iso(-40)),
            run(3, 'gh-123', 'in_progress', iso(-30), iso(-30)),
            run(4, 'gh-123', 'cancelled', iso(-20), iso(-15)),
            run(5, 'gh-123', 'failure', iso(-70), iso(-65)),
            run(6, 'gh-123', 'timed_out', iso(-80), iso(-75))
        ];
        var out = tokenBurnEval.scopedRuns(runs, cfgOf({}), NOW);
        assert.deepEqual(out.map(function (r) { return r.conclusion; }),
            ['success', 'failure', 'timed_out']);
    });

    test('other workflows are out of scope (FP guard 6: @fa sessions)', function() {
        var runs = [
            run(1, 'gh-123', 'success', iso(-60), iso(-50), 'ai-teammate.yml'),
            run(2, 'gh-124', 'success', iso(-60), iso(-50), 'fa-universal.yml')
        ];
        var out = tokenBurnEval.scopedRuns(runs, cfgOf({}), NOW);
        assert.deepEqual(out.map(function (r) { return r.key; }), ['gh-123']);
    });

    test('excludeWorkflows drops chaos/self lanes (FP guard 8)', function() {
        var runs = [
            run(1, 'gh-123', 'failure', iso(-60), iso(-50), 'ci-chaos.yml'),
            run(2, 'gh-124', 'failure', iso(-60), iso(-50), 'ci-code-chaos.yml'),
            run(3, 'gh-125', 'failure', iso(-60), iso(-50), 'token-burn.yml'),
            run(4, 'gh-126', 'failure', iso(-60), iso(-50), 'ai-teammate.yml')
        ];
        var out = tokenBurnEval.scopedRuns(runs, cfgOf({}), NOW);
        assert.deepEqual(out.map(function (r) { return r.key; }), ['gh-126']);
    });

    test('an empty patched workflowFile keeps the default scope (MINOR-3)', function() {
        var runs = [
            run(1, 'gh-123', 'failure', iso(-60), iso(-50), 'ai-teammate.yml'),
            run(2, 'gh-124', 'failure', iso(-60), iso(-50), 'fa-universal.yml')
        ];
        var out = tokenBurnEval.scopedRuns(runs, cfgOf({ workflowFile: '' }), NOW);
        assert.deepEqual(out.map(function (r) { return r.key; }), ['gh-123'],
            'workflowFile:"" must not void the scope guard');
    });

    test('nameless runs are dropped (fail-closed, MINOR-3)', function() {
        var nameless = run(1, 'gh-123', 'failure', iso(-60), iso(-50));
        delete nameless.workflowName;
        var emptyName = run(2, 'gh-124', 'failure', iso(-60), iso(-50), '');
        var named = run(3, 'gh-125', 'failure', iso(-60), iso(-50), 'ai-teammate.yml');
        var out = tokenBurnEval.scopedRuns([nameless, emptyName, named], cfgOf({}), NOW);
        assert.deepEqual(out.map(function (r) { return r.key; }), ['gh-125']);
    });

    test('non gh-/pr- run-name keys never enter the frame (MINOR-3)', function() {
        var runs = [
            run(1, 'param-x', 'failure', iso(-60), iso(-50)),
            run(2, 'weird-9', 'failure', iso(-60), iso(-50)),
            run(3, 'gh-123', 'failure', iso(-60), iso(-50))
        ];
        var out = tokenBurnEval.scopedRuns(runs, cfgOf({}), NOW);
        assert.deepEqual(out.map(function (r) { return r.key; }), ['gh-123']);
    });

    // ── fix round 2: scope survival with the REAL bridge records ────────────

    function rawBridgeRun(id, title, path, conclusion) {
        return {
            id: id,
            name: title, // the REAL bridge: name IS the raw run title
            path: path,
            display_title: title,
            conclusion: conclusion || 'success',
            created_at: iso(-60), updated_at: iso(-50),
            html_url: 'https://example.com/acme/acme-org/actions/runs/' + id
        };
    }

    test('REAL bridge records pass the scope guard and enter the frame', function() {
        var runs = [
            rawBridgeRun(1, 'gh-123 · ${{ github.event_name }} …', '.github/workflows/ai-teammate.yml'),
            rawBridgeRun(2, 'gh-124 · ${{ github.event_name }} …', '.github/workflows/ai-teammate.yml')
        ];
        var out = tokenBurnEval.scopedRuns(runs, cfgOf({}), NOW);
        assert.deepEqual(out.map(function (r) { return r.key; }), ['gh-123', 'gh-124'],
            'live-bridge fix: the scope guard must NOT drop real records');
    });

    test('REAL bridge records from another workflow stay out of scope', function() {
        var runs = [
            rawBridgeRun(1, 'gh-123 · x', '.github/workflows/ci-chaos.yml', 'failure'),
            rawBridgeRun(2, 'gh-124 · x', '.github/workflows/fa-universal.yml', 'failure'),
            rawBridgeRun(3, 'gh-125 · x', '.github/workflows/ai-teammate.yml', 'failure')
        ];
        var out = tokenBurnEval.scopedRuns(runs, cfgOf({}), NOW);
        assert.deepEqual(out.map(function (r) { return r.key; }), ['gh-125']);
    });

    test('records with no path and no .yml name are dropped (fail-closed)', function() {
        var runs = [
            { id: 1, name: 'gh-123 · ${{ …', display_title: 'gh-123 dev', conclusion: 'success',
                created_at: iso(-60), updated_at: iso(-50) }
        ];
        assert.deepEqual(tokenBurnEval.scopedRuns(runs, cfgOf({}), NOW), []);
    });

    test('runs of ANY age stay in the frame (D1: no calendar bound)', function() {
        var runs = [
            run(1, 'gh-123', 'success', '2026-06-01T10:00:00Z', '2026-06-01T10:10:00Z'),
            run(2, 'gh-123', 'success', iso(-60), iso(-50))
        ];
        var out = tokenBurnEval.scopedRuns(runs, cfgOf({}), NOW);
        assert.equal(out.length, 2, 'an alive entity counts history of any age — the lifecycle guard, not a clock, bounds noise');
    });

    test('duplicate run ids are deduped', function() {
        var dup = run(1, 'gh-123', 'success', iso(-60), iso(-50));
        var out = tokenBurnEval.scopedRuns([dup, run(1, 'gh-123', 'success', iso(-60), iso(-50))], cfgOf({}), NOW);
        assert.equal(out.length, 1);
    });
});

// ── run↔row join ────────────────────────────────────────────────────────────

suite('tokenBurnEval — row join window (grace)', function() {

    var ended = Date.parse('2026-12-01T11:00:00Z');

    test('row within grace after run end joins', function() {
        var rows = [row('dev', '2026-12-01T11:10:00Z', 10)];
        assert.ok(tokenBurnEval.matchRow(rows, ended, cfgOf({})), 'row 10m after end joins');
    });

    test('row beyond grace does not join', function() {
        var rows = [row('dev', '2026-12-01T11:20:00Z', 10)];
        assert.equal(tokenBurnEval.matchRow(rows, ended, cfgOf({})), null);
    });

    test('row up to rowWindowBeforeMinutes before end joins', function() {
        var rows = [row('dev', '2026-12-01T10:59:00Z', 10)];
        assert.ok(tokenBurnEval.matchRow(rows, ended, cfgOf({})));
        var tooEarly = [row('dev', '2026-12-01T10:49:00Z', 10)];
        assert.equal(tokenBurnEval.matchRow(tooEarly, ended, cfgOf({})), null,
            '11 min before end is outside even the pinned 2-min window');
    });

    test('the shipped default widened 2 → 10 (gh-1615): a post-tail stamp joins', function() {
        // cfgOf({}) pins rowWindowBeforeMinutes: 2 (deployment override shape);
        // strip the key to exercise DEFAULT_ROW_WINDOW_BEFORE_MINUTES.
        var noPin = cfgOf({ rowWindowBeforeMinutes: undefined });
        var atEdge = [row('dev', '2026-12-01T10:50:00Z', 10)];
        assert.ok(tokenBurnEval.matchRow(atEdge, ended, noPin),
            'the widened default boundary (exactly 10 min before end) joins');
        var postTail = [row('review', '2026-12-01T10:57:30Z', 10)];
        assert.ok(tokenBurnEval.matchRow(postTail, ended, noPin),
            'gh-1615: the live-case stamp (29 s outside the old 2-min window) joins');
        var beyond = [row('dev', '2026-12-01T10:49:00Z', 10)];
        assert.equal(tokenBurnEval.matchRow(beyond, ended, noPin), null);
    });

    test('closest-`at` row wins when several fall in the window', function() {
        var rows = [
            row('dev', '2026-12-01T10:59:00Z', 10),
            row('review', '2026-12-01T11:00:30Z', 5)
        ];
        var matched = tokenBurnEval.matchRow(rows, ended, cfgOf({}));
        assert.equal(matched.leg, 'review', 'review row (30s after end) beats dev row (60s before)');
    });

    test('rowInWindow respects a zero before-window override', function() {
        var rows = [row('dev', '2026-12-01T10:59:00Z', 10)];
        assert.equal(tokenBurnEval.matchRow(rows, ended, cfgOf({ rowWindowBeforeMinutes: 0 })), null);
    });
});

// ── run↔row join — deterministic runId (gh-1615) ────────────────────────────

suite('tokenBurnEval — matchRowForRun (runId-first join)', function() {

    var ended = Date.parse('2026-12-01T11:00:00Z');
    var run9001 = { id: 9001, createdAt: '2026-12-01T10:30:00Z', updatedAt: '2026-12-01T11:00:00Z' };

    function rowWithRunId(leg, atIso, runId) {
        var r = row(leg, atIso, 10);
        r.runId = runId;
        return r;
    }

    test('the live-case shape: row 16 min before end (outside the widened window) joins by runId', function() {
        var rows = [tokenBurnEval.normalizeRow(rowWithRunId('review', '2026-12-01T10:44:00Z', 9001))];
        var matched = tokenBurnEval.matchRowForRun(rows, run9001, cfgOf({}));
        assert.ok(matched, 'the leg row published by its own post step must join its run');
        assert.equal(matched.leg, 'review');
    });

    test('row far outside any window joins by runId', function() {
        var rows = [tokenBurnEval.normalizeRow(rowWithRunId('dev', '2026-12-01T10:20:00Z', '9001'))];
        assert.ok(tokenBurnEval.matchRowForRun(rows, run9001, cfgOf({})),
            'runId join ignores the timestamp window entirely');
    });

    test('a foreign runId row never joins — even inside the window', function() {
        var rows = [tokenBurnEval.normalizeRow(rowWithRunId('dev', '2026-12-01T10:59:30Z', 9002))];
        assert.equal(tokenBurnEval.matchRowForRun(rows, run9001, cfgOf({})), null,
            'another run\'s deterministic row must not be stolen into this run\'s window');
    });

    test('no own runId row → the window fallback applies to runId-LESS rows only', function() {
        var legacy = [tokenBurnEval.normalizeRow(row('dev', '2026-12-01T10:59:00Z', 10))];
        var foreign = [tokenBurnEval.normalizeRow(rowWithRunId('review', '2026-12-01T10:59:00Z', 9002))];
        assert.ok(tokenBurnEval.matchRowForRun(legacy, run9001, cfgOf({})),
            'legacy (runId-less) rows keep the timestamp window fallback');
        assert.equal(tokenBurnEval.matchRowForRun(foreign, run9001, cfgOf({})), null,
            'a foreign runId row cannot ride the window as a fallback either');
    });

    test('a run without an id falls back to the legacy window over runId-less rows', function() {
        var idless = { id: null, createdAt: '2026-12-01T10:30:00Z', updatedAt: '2026-12-01T11:00:00Z' };
        var legacy = [tokenBurnEval.normalizeRow(row('dev', '2026-12-01T10:59:00Z', 10))];
        assert.ok(tokenBurnEval.matchRowForRun(legacy, idless, cfgOf({})));
        var outside = [tokenBurnEval.normalizeRow(row('dev', '2026-12-01T10:20:00Z', 10))];
        assert.equal(tokenBurnEval.matchRowForRun(outside, idless, cfgOf({})), null);
    });

    test('several rows of the same runId: the newest at wins', function() {
        var rows = [
            tokenBurnEval.normalizeRow(rowWithRunId('dev', '2026-12-01T10:40:00Z', 9001)),
            tokenBurnEval.normalizeRow(rowWithRunId('rework', '2026-12-01T10:58:00Z', 9001))
        ];
        var matched = tokenBurnEval.matchRowForRun(rows, run9001, cfgOf({}));
        assert.equal(matched.leg, 'rework', 'the newest same-run row wins');
    });

    test('mixed population: own runId row beats a closer legacy row', function() {
        var rows = [
            tokenBurnEval.normalizeRow(row('review', '2026-12-01T10:59:50Z', 5)),          // legacy, closest at
            tokenBurnEval.normalizeRow(rowWithRunId('dev', '2026-12-01T10:57:00Z', 9001))  // own run
        ];
        var matched = tokenBurnEval.matchRowForRun(rows, run9001, cfgOf({}));
        assert.equal(matched.leg, 'dev', 'the deterministic own-run row wins over a closer legacy row');
    });
});

// ── frame assembly ──────────────────────────────────────────────────────────

suite('tokenBurnEval — buildFrame', function() {

    test('legType comes from the matched row ONLY, never the title tail (FP guard 7)', function() {
        var runs = [run(1, 'gh-123', 'success', iso(-60), iso(-50), 'ai-teammate.yml',
            ' · ${ dev junk tail }')];
        var rowsMap = { 'issue-123': [row('review', iso(-49), 5)] };
        var frame = tokenBurnEval.buildFrame({ runs: runs, rowsMap: rowsMap, cfg: cfgOf({}), nowMs: NOW });
        assert.equal(frame.keyList.length, 1);
        var obs = frame.keys['gh-123'].runs[0];
        assert.equal(obs.legType, 'review');
        assert.equal(obs.row.requests, 5);
    });

    test('gh-N keys read their rows from issue-N in the factory-data map', function() {
        var runs = [run(1, 'gh-123', 'success', iso(-60), iso(-50))];
        var frame = tokenBurnEval.buildFrame({
            runs: runs, rowsMap: { 'issue-123': [row('dev', iso(-49), 3)] }, cfg: cfgOf({}), nowMs: NOW });
        assert.ok(frame.keys['gh-123'].runs[0].row, 'row joined via issue-123');
    });

    test('runs are grouped per key, oldest → newest', function() {
        var runs = [
            run(2, 'gh-123', 'success', iso(-30), iso(-25)),
            run(1, 'gh-123', 'success', iso(-60), iso(-50)),
            run(3, 'pr-45', 'success', iso(-20), iso(-18))
        ];
        var frame = tokenBurnEval.buildFrame({ runs: runs, rowsMap: {}, cfg: cfgOf({}), nowMs: NOW });
        assert.deepEqual(frame.keyList, ['gh-123', 'pr-45']);
        assert.deepEqual(frame.keys['gh-123'].runs.map(function (o) { return o.run.id; }), [1, 2]);
    });

    test('run without a joined row has legType null (P4b candidate)', function() {
        var runs = [run(1, 'gh-123', 'success', iso(-60), iso(-50))];
        var frame = tokenBurnEval.buildFrame({ runs: runs, rowsMap: {}, cfg: cfgOf({}), nowMs: NOW });
        var obs = frame.keys['gh-123'].runs[0];
        assert.equal(obs.row, null);
        assert.equal(obs.legType, null);
    });

    test('evalWindowRuns caps per-(entity, legType) history depth (D3)', function() {
        var runs = [];
        for (var i = 0; i < 14; i++) {
            runs.push(run(i + 1, 'gh-123', 'success', iso(-400 + i * 10), iso(-395 + i * 10)));
        }
        var frame = tokenBurnEval.buildFrame({ runs: runs, rowsMap: {}, cfg: cfgOf({ evalWindowRuns: 10 }), nowMs: NOW });
        assert.equal(frame.keys['gh-123'].runs.length, 10);
        assert.equal(frame.keys['gh-123'].runs[0].run.id, 5, 'oldest runs dropped');
        assert.equal(frame.keys['gh-123'].runs[9].run.id, 14, 'newest kept');
    });

    test('normalizeRun keeps the fields the frame needs', function() {
        var n = tokenBurnEval.normalizeRun({
            database_id: 7, display_title: 'pr-45 review', conclusion: 'success',
            created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:05:00Z',
            html_url: 'https://example.com/r/1'
        });
        assert.equal(n.id, 7);
        assert.equal(n.key, 'pr-45');
        assert.equal(n.conclusion, 'success');
        assert.equal(n.url, 'https://example.com/r/1');
    });

    // ── fix round 2: the REAL bridge shape (raw GitHub REST records) ─────────
    // `name` = run title (raw template junk), `path` = workflow file, fields
    // snake_case — pinned live against the real bridge records.

    test('REAL bridge shape: workflowName comes from the path basename', function() {
        var n = tokenBurnEval.normalizeRun({
            name: 'gh-123 · ${{ github.event_name }} …',
            path: '.github/workflows/ai-teammate.yml',
            display_title: 'gh-123 dev leg',
            conclusion: 'success',
            created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:05:00Z'
        });
        assert.equal(n.workflowName, 'ai-teammate.yml', 'path basename wins over the run title');
        assert.equal(n.key, 'gh-123', 'key still parses the raw title via display_title');
        assert.equal(n.displayTitle, 'gh-123 dev leg');
    });

    test('deeper path prefixes strip to the basename too', function() {
        var n = tokenBurnEval.normalizeRun({
            name: 'pr-45 · x', path: 'sub/dir/wf.yml', conclusion: 'success',
            displayTitle: 'pr-45 leg', createdAt: iso(-60), updatedAt: iso(-50)
        });
        assert.equal(n.workflowName, 'wf.yml');
    });

    test('non-.yml path falls back to a filename-shaped name', function() {
        var n = tokenBurnEval.normalizeRun({
            name: 'legacy.yml', path: 'runs/run-7', conclusion: 'success',
            displayTitle: 'gh-123 leg', createdAt: iso(-60), updatedAt: iso(-50)
        });
        assert.equal(n.workflowName, 'legacy.yml');
    });

    test('junk name with a .yml path still resolves from the path', function() {
        var n = tokenBurnEval.normalizeRun({
            name: 'gh-123 · ${{ …', path: '.github/workflows/ai-teammate.yml',
            displayTitle: 'gh-123 leg', conclusion: 'success', createdAt: iso(-60), updatedAt: iso(-50)
        });
        assert.equal(n.workflowName, 'ai-teammate.yml');
    });

    test('neither path nor a .yml name → workflowName UNKNOWN (null)', function() {
        var n = tokenBurnEval.normalizeRun({
            name: 'gh-123 · ${{ …', displayTitle: 'gh-123 dev', conclusion: 'success',
            createdAt: iso(-60), updatedAt: iso(-50)
        });
        assert.equal(n.workflowName, null, 'UNKNOWN → runInScope drops the run');
    });

    test('legacy fixture shape (name = workflow filename) keeps working', function() {
        var n = tokenBurnEval.normalizeRun({
            name: 'ai-teammate.yml', displayTitle: 'gh-123 dev leg',
            conclusion: 'success', createdAt: iso(-60), updatedAt: iso(-50)
        });
        assert.equal(n.workflowName, 'ai-teammate.yml', 'back-compat: .yml-shaped name accepted');
    });

    test('normalizeRow tolerates missing optional fields', function() {
        var n = tokenBurnEval.normalizeRow({ leg: 'dev', at: '2026-12-01T10:00:00Z', requests: 3 });
        assert.equal(n.source, '');
        assert.equal(n.total, null);
        assert.equal(n.runId, null, 'gh-1615: legacy row without runId normalizes to null');
        assert.equal(tokenBurnEval.normalizeRow(null), null);
        assert.equal(tokenBurnEval.normalizeRow('junk'), null);
    });

    test('normalizeRow keeps runId (gh-1615 deterministic join key)', function() {
        var n = tokenBurnEval.normalizeRow({ leg: 'dev', at: '2026-12-01T10:00:00Z', runId: 1234567890 });
        assert.equal(n.runId, '1234567890', 'numeric REST id normalized to its string form');
        assert.equal(tokenBurnEval.normalizeRow({ leg: 'dev', at: 'x', runId: '' }).runId, null,
            'blank runId degrades to null (legacy row)');
    });
});

// ── streak machinery ────────────────────────────────────────────────────────

suite('tokenBurnEval — streak machinery (§0 + ordering §5)', function() {

    function obs(violated) {
        return { violated: violated, id: Math.random() };
    }

    test('streakOf walks newest → oldest and stops at the first landing', function() {
        var list = [obs(true), obs(true), obs(false), obs(true), obs(true)];
        assert.equal(tokenBurnEval.streakOf(list, function (o) { return o.violated; }), 2);
    });

    test('all-violating list yields the full length', function() {
        var list = [obs(true), obs(true), obs(true)];
        assert.equal(tokenBurnEval.streakOf(list, function (o) { return o.violated; }), 3);
    });

    test('a landing at the head zeroes the streak (§5.2 reset)', function() {
        var list = [obs(true), obs(true), obs(false)];
        assert.equal(tokenBurnEval.streakOf(list, function (o) { return o.violated; }), 0);
    });

    test('latestObservation / latestObservations pick the head window', function() {
        var list = [obs(true), obs(false), obs(true)];
        assert.equal(tokenBurnEval.latestObservation(list).violated, true);
        assert.equal(tokenBurnEval.latestObservations(list, 2).length, 2);
        assert.equal(tokenBurnEval.latestObservation([]), null);
        assert.deepEqual(tokenBurnEval.latestObservations([], 2), []);
    });

    test('isRed covers failure and timed_out but not success', function() {
        assert.ok(tokenBurnEval.isRed('failure'));
        assert.ok(tokenBurnEval.isRed('timed_out'));
        assert.notOk(tokenBurnEval.isRed('success'));
        assert.notOk(tokenBurnEval.isRed('cancelled'));
    });
});

// ── D2 — family entities ────────────────────────────────────────────────────

suite('tokenBurnEval — family assembly (D2)', function() {

    function prIndexOf(list) {
        var index = { byNumber: {}, byHead: {} };
        for (var i = 0; i < list.length; i++) {
            var pr = list[i];
            index.byNumber[String(pr.number)] = pr;
            var ref = pr.headRefName || (pr.head && pr.head.ref);
            if (ref) (index.byHead[ref] = index.byHead[ref] || []).push(pr);
        }
        return index;
    }

    function legRun(id, key, leg, startMin, endMin, headBranch) {
        var r = run(id, key, 'success', iso(startMin), iso(endMin));
        if (headBranch) r.headBranch = headBranch;
        return r;
    }

    test('a pr-M run joins family gh-N via headBranch = devBranchPrefix + N', function() {
        var runs = [
            legRun(1, 'gh-123', 'dev', -120, -110),
            legRun(2, 'pr-500', 'rework', -60, -50, 'ai/gh-123')
        ];
        var frame = tokenBurnEval.buildFrame({
            runs: runs, rowsMap: {}, cfg: cfgOf({}), nowMs: NOW,
            prIndex: prIndexOf([{ number: 500, headRefName: 'ai/gh-123', state: 'OPEN' }]) });
        assert.deepEqual(frame.keyList, ['gh-123'], 'pr-500 folded into the gh-123 family');
        var fam = frame.keys['gh-123'];
        assert.deepEqual(fam.sourceKeys, ['gh-123', 'pr-500'], 'members keep their source keys');
        assert.equal(fam.kind, 'issue');
        assert.equal(fam.number, 123);
        assert.deepEqual(fam.runs.map(function (o) { return o.sourceKey; }), ['gh-123', 'pr-500']);
    });

    test('a pr-M run with no resolvable family stays a standalone entity', function() {
        var runs = [
            legRun(1, 'pr-600', 'review', -120, -110, 'acme/manual-branch'),
            legRun(2, 'pr-601', 'review', -60, -50) // PR absent from the index
        ];
        var frame = tokenBurnEval.buildFrame({
            runs: runs, rowsMap: {}, cfg: cfgOf({}), nowMs: NOW,
            prIndex: prIndexOf([{ number: 600, headRefName: 'acme/manual-branch', state: 'OPEN' }]) });
        assert.deepEqual(frame.keyList, ['pr-600', 'pr-601'],
            'manual PRs are never dropped — each is its own entity');
        assert.equal(frame.keys['pr-600'].kind, 'pr');
    });

    test('gh-N keys never need the index (the anchor IS the family)', function() {
        var frame = tokenBurnEval.buildFrame({
            runs: [legRun(1, 'gh-123', 'dev', -60, -50)], rowsMap: {}, cfg: cfgOf({}), nowMs: NOW });
        assert.deepEqual(frame.keyList, ['gh-123']);
    });

    test('the family row list is the union of every member key\'s rows', function() {
        var runs = [
            legRun(1, 'gh-123', 'dev', -120, -110),
            legRun(2, 'pr-500', 'review', -60, -50, 'ai/gh-123')
        ];
        var rowsMap = {
            'issue-123': [tokenBurnEval.normalizeRow({ leg: 'dev', at: iso(-109), requests: 10 })],
            'pr-500': [tokenBurnEval.normalizeRow({ leg: 'review', at: iso(-49), requests: 5 })]
        };
        var frame = tokenBurnEval.buildFrame({
            runs: runs, rowsMap: rowsMap, cfg: cfgOf({}), nowMs: NOW,
            prIndex: prIndexOf([{ number: 500, headRefName: 'ai/gh-123', state: 'OPEN' }]) });
        var fam = frame.keys['gh-123'];
        assert.equal(fam.rows.length, 2, 'union of issue-123 + pr-500 rows');
        assert.deepEqual(fam.rows.map(function (r) { return r.leg; }), ['dev', 'review'], 'sorted by at');
        assert.equal(fam.runs[1].legType, 'review', 'the pr-500 leg joined ITS OWN pr-500 row');
    });

    test('an omitted prIndex makes every pr-M standalone (hand-built frames keep working)', function() {
        var frame = tokenBurnEval.buildFrame({
            runs: [legRun(1, 'pr-45', 'review', -60, -50)], rowsMap: {}, cfg: cfgOf({}), nowMs: NOW });
        assert.deepEqual(frame.keyList, ['pr-45']);
    });

    test('familyKeyOf classifies directly (prefix honored from cfg)', function() {
        var index = prIndexOf([{ number: 500, headRefName: 'team/gh-77', state: 'OPEN' }]);
        assert.equal(tokenBurnEval.familyKeyOf('gh-9', index, cfgOf({})), 'gh-9');
        assert.equal(tokenBurnEval.familyKeyOf('pr-500', index,
            cfgOf({ devBranchPrefix: 'team/gh-' })), 'gh-77',
            'a custom devBranchPrefix joins on its own shape');
        assert.equal(tokenBurnEval.familyKeyOf('pr-500', index, cfgOf({})), 'pr-500',
            'the default prefix does not match this head — standalone');
        assert.equal(tokenBurnEval.familyKeyOf('junk-1', index, cfgOf({})), null);
    });
});

// ── D3 — per-type eval windows ──────────────────────────────────────────────

suite('tokenBurnEval — per-legType windows (D3)', function() {

    /** 14 dev legs + 14 review legs on ONE entity — the grids sit ~45 min
     *  apart so no join window ever sees the other type's rows (each run
     *  joins its own end+1min row, uniquely). */
    function floodRunsAndRows() {
        var runs = [];
        var rows = [];
        for (var i = 0; i < 14; i++) {
            runs.push(run(100 + i, 'gh-123', 'success', iso(-300 + i * 4), iso(-298 + i * 4)));
            runs.push(run(200 + i, 'gh-123', 'success', iso(-3000 + i * 4), iso(-2998 + i * 4)));
            rows.push({ leg: 'dev', at: iso(-297 + i * 4), requests: 10, source: 'reported',
                total: 1000, prompt: 800, completion: 200, cacheRead: 0, model: 'm' });
            rows.push({ leg: 'review', at: iso(-2997 + i * 4), requests: 10, source: 'reported',
                total: 1000, prompt: 800, completion: 200, cacheRead: 0, model: 'm' });
        }
        return { runs: runs, rowsMap: { 'issue-123': rows } };
    }

    test('a dev streak survives a review flood (the mixed-window dilution case)', function() {
        // evalWindowRuns 10: the OLD mixed trim kept the newest 10 runs
        // OVERALL — with 14 review runs interleaved, the dev slice shrank
        // below any threshold and the dev streak silently vanished. The
        // per-type window keeps each type's own newest 10.
        var fixture = floodRunsAndRows();
        var frame = tokenBurnEval.buildFrame({
            runs: fixture.runs, rowsMap: fixture.rowsMap,
            cfg: cfgOf({ evalWindowRuns: 10 }), nowMs: NOW });
        var runs = frame.keys['gh-123'].runs;
        assert.equal(runs.length, 20, '10 dev + 10 review — not 10 overall');
        var byType = { dev: 0, review: 0 };
        for (var i = 0; i < runs.length; i++) byType[runs[i].legType]++;
        assert.equal(byType.dev, 10, 'the dev slice keeps its own newest 10');
        assert.equal(byType.review, 10, 'the review slice keeps its own newest 10');
    });

    test('trimPerLegType windows each type slice independently', function() {
        var rows = [];
        var runs = [];
        for (var i = 0; i < 14; i++) {
            runs.push(run(100 + i, 'gh-123', 'success', iso(-300 + i * 4), iso(-298 + i * 4)));
            rows.push({ leg: 'dev', at: iso(-297 + i * 4), requests: 10,
                source: 'reported', total: 1000, prompt: 800, completion: 200,
                cacheRead: 0, model: 'm' });
        }
        for (var j = 0; j < 4; j++) {
            runs.push(run(300 + j, 'gh-123', 'success', iso(-40 + j * 4), iso(-38 + j * 4)));
            rows.push({ leg: 'review', at: iso(-37 + j * 4), requests: 10,
                source: 'reported', total: 1000, prompt: 800, completion: 200,
                cacheRead: 0, model: 'm' });
        }
        var frame = tokenBurnEval.buildFrame({
            runs: runs, rowsMap: { 'issue-123': rows },
            cfg: cfgOf({ evalWindowRuns: 10 }), nowMs: NOW });
        var byType = {};
        for (var k = 0; k < frame.keys['gh-123'].runs.length; k++) {
            var leg = frame.keys['gh-123'].runs[k].legType;
            byType[leg] = (byType[leg] || 0) + 1;
        }
        assert.equal(byType.dev, 10, 'dev slice trimmed to its own newest 10');
        assert.equal(byType.review, 4, 'review slice (4 < 10) untouched — types never mix');
        assert.equal(frame.keys['gh-123'].runs.length, 14);
    });
});

// ── D4 — entity lifecycle ───────────────────────────────────────────────────

suite('tokenBurnEval — entityLifecycle (D4)', function() {

    var EMPTY_INDEX = { byNumber: {}, byHead: {} };

    function familyFrame() {
        return { key: 'gh-123', kind: 'issue', number: 123, sourceKeys: ['gh-123'], rows: [], runs: [] };
    }

    function standaloneFrame() {
        return { key: 'pr-157', kind: 'pr', number: 157, sourceKeys: ['pr-157'], rows: [], runs: [] };
    }

    test('closed anchor issue AND no open family PR → closed (never flags)', function() {
        var lc = tokenBurnEval.entityLifecycle(familyFrame(), EMPTY_INDEX, 'closed', cfgOf({}));
        assert.equal(lc.closed, true);
        assert.equal(lc.probeFailed, false);
        assert.ok(lc.reason.indexOf('no open family PR') !== -1);
    });

    test('open anchor issue → alive', function() {
        var lc = tokenBurnEval.entityLifecycle(familyFrame(), EMPTY_INDEX, 'open', cfgOf({}));
        assert.equal(lc.closed, false);
    });

    test('closed anchor issue BUT an open family PR → alive (returned to work)', function() {
        var index = { byNumber: {}, byHead: { 'ai/gh-123': [{ number: 500, headRefName: 'ai/gh-123', state: 'OPEN' }] } };
        var lc = tokenBurnEval.entityLifecycle(familyFrame(), index, 'closed', cfgOf({}));
        assert.equal(lc.closed, false, 'an open PR in the family keeps the entity alive');
        assert.ok(lc.reason.indexOf('open family PR') !== -1);
    });

    test('case-insensitive state spelling (bridge OPEN/CLOSED vs REST open/closed)', function() {
        var index = { byNumber: {}, byHead: { 'ai/gh-123': [{ number: 500, state: 'OPEN' }] } };
        assert.equal(tokenBurnEval.entityLifecycle(familyFrame(), index, 'CLOSED', cfgOf({})).closed, false);
    });

    test('uppercase CLOSED + no open family PR closes (discriminating: needs toLowerCase)', function() {
        // A case-sensitive impl reads issueClosed=false here and never
        // closes — this direction pins the normalization itself.
        var lc = tokenBurnEval.entityLifecycle(familyFrame(), EMPTY_INDEX, 'CLOSED', cfgOf({}));
        assert.equal(lc.closed, true, 'the uppercase bridge spelling must close the entity');
        assert.equal(lc.probeFailed, false);
    });

    test('probe failure (null issue state) → alive + probeFailed (never silently blind)', function() {
        var lc = tokenBurnEval.entityLifecycle(familyFrame(), EMPTY_INDEX, null, cfgOf({}));
        assert.equal(lc.closed, false, 'a failed probe NEVER closes the entity');
        assert.equal(lc.probeFailed, true);
    });

    test('probe failure (undefined issue state) is the same failed probe → alive + probeFailed', function() {
        var lc = tokenBurnEval.entityLifecycle(familyFrame(), EMPTY_INDEX, undefined, cfgOf({}));
        assert.equal(lc.closed, false, 'a failed probe NEVER closes the entity');
        assert.equal(lc.probeFailed, true);
        assert.ok(lc.reason.indexOf('probe failed') !== -1);
    });

    test('FAILED PR listing: closed issue + no visible open PR → alive + probeFailed (M1b)', function() {
        var failedIndex = { byNumber: {}, byHead: {}, listingFailed: true, listingTruncated: false };
        var lc = tokenBurnEval.entityLifecycle(familyFrame(), failedIndex, 'closed', cfgOf({}));
        assert.equal(lc.closed, false, 'an unknown open-PR slice can never prove closure');
        assert.equal(lc.probeFailed, true, 'the entity is surfaced, not silently closed');
        assert.ok(lc.reason.indexOf('PR listing failed') !== -1);
    });

    test('BOUND-TRUNCATED PR listing: closed issue → unknown, NOT closed (M1a/M1b)', function() {
        var truncatedIndex = { byNumber: {}, byHead: {}, listingFailed: false, listingTruncated: true };
        var lc = tokenBurnEval.entityLifecycle(familyFrame(), truncatedIndex, 'closed', cfgOf({}));
        assert.equal(lc.closed, false);
        assert.equal(lc.probeFailed, true);
        assert.ok(lc.reason.indexOf('bound-truncated') !== -1);
    });

    test('truncated listing BUT the family PR is visibly open → alive, NOT surfaced', function() {
        var truncatedIndex = {
            byNumber: { '500': { number: 500, headRefName: 'ai/gh-123', state: 'OPEN' } },
            byHead: { 'ai/gh-123': [{ number: 500, headRefName: 'ai/gh-123', state: 'OPEN' }] },
            listingTruncated: true
        };
        var lc = tokenBurnEval.entityLifecycle(familyFrame(), truncatedIndex, 'closed', cfgOf({}));
        assert.equal(lc.closed, false, 'a visible open PR refutes closure outright');
        assert.equal(lc.probeFailed, false, 'no blind spot — closure was decided by evidence');
    });

    test('failed listing + an OPEN issue → alive, no blind spot (closure never arose)', function() {
        var failedIndex = { byNumber: {}, byHead: {}, listingFailed: true };
        var lc = tokenBurnEval.entityLifecycle(familyFrame(), failedIndex, 'open', cfgOf({}));
        assert.equal(lc.closed, false);
        assert.equal(lc.probeFailed, false);
    });

    test('old-shape index (no listing flags) keeps closing a closed family (back-compat)', function() {
        var lc = tokenBurnEval.entityLifecycle(familyFrame(), EMPTY_INDEX, 'closed', cfgOf({}));
        assert.equal(lc.closed, true, 'hand-built indexes without flags stay trusted');
        assert.equal(lc.probeFailed, false);
    });

    test('standalone pr entity: PR not open (closed/merged) → closed', function() {
        var index = { byNumber: { '157': { number: 157, headRefName: 'acme/x', state: 'MERGED' } }, byHead: {} };
        var lc = tokenBurnEval.entityLifecycle(standaloneFrame(), index, null, cfgOf({}));
        assert.equal(lc.closed, true);
        assert.equal(lc.probeFailed, false);
    });

    test('standalone pr entity: PR open → alive', function() {
        var index = { byNumber: { '157': { number: 157, headRefName: 'acme/x', state: 'open' } }, byHead: {} };
        assert.equal(tokenBurnEval.entityLifecycle(standaloneFrame(), index, null, cfgOf({})).closed, false);
    });

    test('standalone pr entity: PR missing from the index → alive + probeFailed', function() {
        var lc = tokenBurnEval.entityLifecycle(standaloneFrame(), EMPTY_INDEX, null, cfgOf({}));
        assert.equal(lc.closed, false);
        assert.equal(lc.probeFailed, true);
    });
});

// ── closed-issue epoch mute — per-entity observation slicing (owner Q2) ──────

/** A closed-issue epoch probe mock: epochByEntity maps entityKey →
 *  { issue, closedAt, epochMs } | null. Records the (key, sourceKeys)
 *  calls. */
function epochProbeOf(epochByEntity) {
    var calls = [];
    var probe = function (entityKey, sourceKeys) {
        calls.push({ key: entityKey, sourceKeys: sourceKeys.slice() });
        return epochByEntity[entityKey] || null;
    };
    probe.calls = calls;
    return probe;
}

function epochAt(minuteOffsetFromNow, issueNumber) {
    return { issue: issueNumber === undefined ? 42 : issueNumber,
        closedAt: iso(minuteOffsetFromNow), epochMs: NOW + minuteOffsetFromNow * 60000 };
}

suite('tokenBurnEval — buildFrame epochProbe: runs are sliced per entity', function() {

    test('runs concluded BEFORE closedAt are dropped; runs at/after it stay', function() {
        var probe = epochProbeOf({ 'gh-123': epochAt(-90) });
        var frame = tokenBurnEval.buildFrame({
            runs: [
                run(1, 'gh-123', 'failure', iso(-120), iso(-110)),
                run(2, 'gh-123', 'failure', iso(-91), iso(-90.5)),
                run(3, 'gh-123', 'failure', iso(-60), iso(-50))
            ],
            rowsMap: {}, cfg: cfgOf({}), nowMs: NOW, prIndex: { byNumber: {}, byHead: {} },
            epochProbe: probe
        });
        assert.deepEqual(frame.keys['gh-123'].runs.map(function (o) { return o.run.id; }), [3],
            'run 1 and run 2 concluded before closedAt — not evidence; the boundary run 3 stays');
    });

    test('a run without a usable conclusion time cannot prove itself post-epoch — dropped', function() {
        var probe = epochProbeOf({ 'gh-123': epochAt(-90) });
        var frame = tokenBurnEval.buildFrame({
            runs: [
                run(1, 'gh-123', 'failure', iso(-60), iso(-50)),
                run(2, 'gh-123', 'failure', null, null)
            ],
            rowsMap: {}, cfg: cfgOf({}), nowMs: NOW, prIndex: { byNumber: {}, byHead: {} },
            epochProbe: probe
        });
        assert.deepEqual(frame.keys['gh-123'].runs.map(function (o) { return o.run.id; }), [1],
            'the mute never flags from unprovable history');
    });

    test('an entity whose ENTIRE window is pre-epoch keeps zero observations and stays in the frame', function() {
        var probe = epochProbeOf({ 'gh-123': epochAt(-10) });
        var frame = tokenBurnEval.buildFrame({
            runs: [run(1, 'gh-123', 'failure', iso(-120), iso(-110))],
            rowsMap: {}, cfg: cfgOf({}), nowMs: NOW, prIndex: { byNumber: {}, byHead: {} },
            epochProbe: probe
        });
        assert.equal(frame.keyList.join(','), 'gh-123', 'silent, not dropped');
        assert.deepEqual(frame.keys['gh-123'].runs, []);
        assert.deepEqual(frame.keys['gh-123'].rows, []);
    });

    test('the probe runs ONCE per entity with the COMPLETE source-key list', function() {
        var probe = epochProbeOf({});
        tokenBurnEval.buildFrame({
            runs: [
                run(1, 'gh-123', 'failure', iso(-120), iso(-110)),
                run(2, 'pr-77', 'failure', iso(-120), iso(-110))
            ],
            rowsMap: {}, cfg: cfgOf({}), nowMs: NOW,
            prIndex: { byNumber: { '77': { number: 77, state: 'open', headRefName: 'ai/gh-123' } },
                byHead: { 'ai/gh-123': [{ number: 77, state: 'open' }] } },
            epochProbe: probe
        });
        assert.equal(probe.calls.length, 1,
            'one probe per entity, AFTER grouping — never per run');
        assert.equal(probe.calls[0].key, 'gh-123', 'the family anchor is probed');
        assert.deepEqual(probe.calls[0].sourceKeys, ['gh-123', 'pr-77'],
            'the family\'s member keys are complete when the epoch probe runs');
    });

    test('no epochProbe → the full history window (pre-feature behavior, empty epoch block)', function() {
        var frame = tokenBurnEval.buildFrame({
            runs: [run(1, 'gh-123', 'failure', iso(-120), iso(-110))],
            rowsMap: {}, cfg: cfgOf({}), nowMs: NOW, prIndex: { byNumber: {}, byHead: {} }
        });
        assert.equal(frame.keys['gh-123'].runs.length, 1);
        assert.deepEqual(frame.epoch, { muted: [], sources: {} });
    });

    test('a probe miss for an entity leaves its window untouched (epoch block stays empty)', function() {
        var probe = epochProbeOf({ 'gh-999': epochAt(-10) });
        var frame = tokenBurnEval.buildFrame({
            runs: [run(1, 'gh-123', 'failure', iso(-120), iso(-110))],
            rowsMap: {}, cfg: cfgOf({}), nowMs: NOW, prIndex: { byNumber: {}, byHead: {} },
            epochProbe: probe
        });
        assert.equal(frame.keys['gh-123'].runs.length, 1);
        assert.deepEqual(frame.epoch, { muted: [], sources: {} });
    });
});

suite('tokenBurnEval — buildFrame epochProbe: rows are sliced, shared inputs are not', function() {

    test('the muted entity\'s pre-epoch rows are dropped from ITS row list — the rowsMap itself is untouched', function() {
        var probe = epochProbeOf({ 'gh-123': epochAt(-90) });
        var rowsMap = {
            'issue-123': [row('dev', iso(-109), 10, ''), row('dev', iso(-100), 10, 'reported')],
            'issue-200': [row('dev', iso(-109), 10, '')]
        };
        var frame = tokenBurnEval.buildFrame({
            runs: [
                run(1, 'gh-123', 'success', iso(-120), iso(-110)),
                run(2, 'gh-200', 'success', iso(-120), iso(-110))
            ],
            rowsMap: rowsMap, cfg: cfgOf({}), nowMs: NOW, prIndex: { byNumber: {}, byHead: {} },
            epochProbe: probe
        });
        assert.deepEqual(frame.keys['gh-123'].rows, [],
            'both gh-123 rows are pre-epoch — the P4a walk sees none of them');
        assert.equal(frame.keys['gh-200'].rows.length, 1, 'the OTHER entity keeps its row');
        assert.equal(rowsMap['issue-123'].length, 2, 'the shared rowsMap is NEVER filtered (owner Q2)');
    });

    test('a muted entity\'s post-epoch row survives and an untimeable row is dropped', function() {
        var probe = epochProbeOf({ 'gh-123': epochAt(-90) });
        var frame = tokenBurnEval.buildFrame({
            runs: [run(1, 'gh-123', 'success', iso(-60), iso(-50))],
            rowsMap: {
                'issue-123': [
                    { leg: 'dev', at: 'junk', requests: 10, source: 'reported' },
                    row('dev', iso(-80), 10, 'reported')
                ]
            },
            cfg: cfgOf({}), nowMs: NOW, prIndex: { byNumber: {}, byHead: {} },
            epochProbe: probe
        });
        assert.equal(frame.keys['gh-123'].rows.length, 1,
            'the untimeable row cannot prove itself post-epoch — dropped');
        assert.equal(frame.keys['gh-123'].rows[0].at, iso(-80),
            'the pre-slice row at -80 is post-epoch (>= closedAt -90) and stays');
    });

    test('the frame.epoch block carries the muted provenance (issue + closedAt)', function() {
        var probe = epochProbeOf({ 'gh-123': epochAt(-90, 42) });
        var frame = tokenBurnEval.buildFrame({
            runs: [run(1, 'gh-123', 'success', iso(-120), iso(-110))],
            rowsMap: {}, cfg: cfgOf({}), nowMs: NOW, prIndex: { byNumber: {}, byHead: {} },
            epochProbe: probe
        });
        assert.deepEqual(frame.epoch.muted, ['gh-123']);
        assert.deepEqual(frame.epoch.sources['gh-123'], { issue: 42, closedAt: iso(-90) });
    });

    test('the evalWindowRuns trim applies to the POST-epoch observations (a fresh window)', function() {
        var probe = epochProbeOf({ 'gh-123': epochAt(-100) });
        var frame = tokenBurnEval.buildFrame({
            runs: [
                run(1, 'gh-123', 'failure', iso(-130), iso(-120)),
                run(2, 'gh-123', 'failure', iso(-60), iso(-50)),
                run(3, 'gh-123', 'failure', iso(-40), iso(-30)),
                run(4, 'gh-123', 'failure', iso(-20), iso(-10))
            ],
            rowsMap: {}, cfg: cfgOf({ evalWindowRuns: 2 }), nowMs: NOW,
            prIndex: { byNumber: {}, byHead: {} }, epochProbe: probe
        });
        assert.deepEqual(frame.keys['gh-123'].runs.map(function (o) { return o.run.id; }), [3, 4],
            'run 1 is pre-epoch (dropped); the trim then keeps the newest 2 post-epoch runs');
    });
});
