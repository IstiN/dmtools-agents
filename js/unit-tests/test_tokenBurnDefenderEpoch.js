/**
 * Unit tests for js/common/tokenBurnEpoch.js — the closed-issue epoch mute
 * (owner design 2026-12-08, verdicts Q1–Q4).
 *
 * Pins: the tb: dedup-label set shape (dedupeLabelsForKeys — the reaction's
 * dedupeLabelsFor delegates here, ONE implementation); the epoch candidate
 * guards (the TRUST BOUNDARY — ONLY an EXPLICIT non-closed state rejects:
 * reopen revokes, but a MISSING state ACCEPTS because the server-side
 * `is:closed` filter is the authority; closedAt accepts BOTH spellings —
 * closedAt || closed_at, GitHub REST search items are snake_case, the live
 * polygon drill 2026-12-08 caught the camelCase-only read silently
 * rejecting every hit; a hit without a parseable closedAt in either
 * spelling never contributes); max(closedAt) over multiple closed
 * issues (the LATEST close is the epoch); the label-only probe
 * (probeEntityEpoch over the entity's tb: label set — io failures are loud
 * and non-fatal, that label yields nothing); the revival linkage line
 * (ci_analyst precedent, `Follows up #N (closed at <ISO>)`).
 *
 * The io adapter is a plain mock — no dmtools global is loaded.
 */
/* global suite, test, assert, loadModule, makeRequire */

var realEvalRows = loadModule('js/common/tokenBurnEvalRows.js', makeRequire({}), {});
var tokenBurnEpoch = loadModule('js/common/tokenBurnEpoch.js',
    makeRequire({ './tokenBurnEvalRows.js': realEvalRows }), {});

var NOW = Date.parse('2026-12-01T12:00:00Z');

function iso(minuteOffsetFromNow) {
    return new Date(NOW + minuteOffsetFromNow * 60000).toISOString();
}

/** A search hit for the module tests (github_search_issues shape, camelCase
 *  module shape — closedIssue's state defaults closed). */
function closedIssue(number, closedAtMinute, state) {
    return { number: number, state: state || 'closed', closedAt: iso(closedAtMinute),
        title: '[token-burn] gh-123 dev: green but no landing (needs-human)',
        labels: [{ name: 'tb:gh-123' }] };
}

/** A workflow run for the frame fixtures (the eval-test fixture shape). */
function run(id, key, conclusion, startIso, endIso) {
    return {
        id: id,
        displayTitle: key + ' leg',
        conclusion: conclusion,
        status: 'completed',
        createdAt: startIso,
        updatedAt: endIso,
        url: 'https://example.com/acme/acme-org/actions/runs/' + id,
        workflowName: 'ai-teammate.yml'
    };
}

/** The io mock: closedByLabel maps label → [issue]; a label's throwing
 *  marker makes the search throw (bridge failure). */
function ioOf(closedByLabel, overrides) {
    var recorded = { closedSearches: [] };
    var io = {
        searchClosedIssuesByLabel: function (cfg, label) {
            recorded.closedSearches.push(label);
            var hit = closedByLabel[label];
            if (hit === 'THROW') throw new Error('bridge down');
            return hit || [];
        }
    };
    for (var k in (overrides || {})) {
        if (overrides.hasOwnProperty(k)) io[k] = overrides[k];
    }
    return { io: io, recorded: recorded };
}

// ── the tb: dedup label set ──────────────────────────────────────────────────

suite('tokenBurnEpoch — dedupeLabelsForKeys (the tb: label set)', function() {

    test('the entity key label first, then every member source key', function() {
        assert.deepEqual(tokenBurnEpoch.dedupeLabelsForKeys('gh-7', ['gh-7', 'pr-9', 'pr-11']),
            ['tb:gh-7', 'tb:pr-9', 'tb:pr-11']);
    });

    test('source keys are deduped; the key label is never repeated', function() {
        assert.deepEqual(tokenBurnEpoch.dedupeLabelsForKeys('pr-9', ['pr-9', 'pr-9']),
            ['tb:pr-9'], 'a standalone pr entity carrying its own source key');
        assert.deepEqual(tokenBurnEpoch.dedupeLabelsForKeys('gh-7', ['pr-9', 'pr-9']),
            ['tb:gh-7', 'tb:pr-9']);
    });

    test('a non-array / empty source-key list yields just the key label', function() {
        assert.deepEqual(tokenBurnEpoch.dedupeLabelsForKeys('gh-7', null), ['tb:gh-7']);
        assert.deepEqual(tokenBurnEpoch.dedupeLabelsForKeys('gh-7', []), ['tb:gh-7']);
        assert.deepEqual(tokenBurnEpoch.dedupeLabelsForKeys('gh-7', undefined), ['tb:gh-7']);
    });
});

// ── closed-issue candidates (state + closedAt guards) ────────────────────────

suite('tokenBurnEpoch — closedIssueCandidateOf / strongestEpochFrom', function() {

    test('a closed hit with a parseable closedAt yields the provenance', function() {
        var c = tokenBurnEpoch.closedIssueCandidateOf(closedIssue(42, -90));
        assert.equal(c.issue, 42);
        assert.equal(c.closedAt, iso(-90));
        assert.equal(c.epochMs, Date.parse(iso(-90)));
    });

    test('REOPEN REVOKES: a state=open hit never becomes a candidate', function() {
        assert.equal(tokenBurnEpoch.closedIssueCandidateOf(closedIssue(42, -90, 'open')), null,
            'the epoch applies ONLY while the issue is closed — a stale payload for a ' +
            'reopened issue must not resurrect an epoch');
    });

    test('a hit without closedAt (or with junk) never sets the boundary', function() {
        assert.equal(tokenBurnEpoch.closedIssueCandidateOf(
            { number: 42, state: 'closed', closedAt: null }), null);
        assert.equal(tokenBurnEpoch.closedIssueCandidateOf(
            { number: 42, state: 'closed', closedAt: 'not-a-date' }), null);
        assert.equal(tokenBurnEpoch.closedIssueCandidateOf(
            { number: 42, state: 'closed' }), null);
    });

    test('a non-object hit is dropped', function() {
        assert.equal(tokenBurnEpoch.closedIssueCandidateOf(null), null);
        assert.equal(tokenBurnEpoch.closedIssueCandidateOf('closed'), null);
    });

    test('strongestEpochFrom — multiple closed issues: max(closedAt) wins', function() {
        var best = tokenBurnEpoch.strongestEpochFrom([closedIssue(40, -120), closedIssue(42, -30)]);
        assert.equal(best.issue, 42, 'the LATEST close is the epoch');
        assert.equal(best.epochMs, Date.parse(iso(-30)));
    });

    test('strongestEpochFrom — an open hit cannot win even with a newer closedAt', function() {
        var best = tokenBurnEpoch.strongestEpochFrom(
            [closedIssue(40, -120), closedIssue(42, -10, 'open')]);
        assert.equal(best.issue, 40, 'reopened issue revoked — the closed one sets the epoch');
    });

    test('strongestEpochFrom — empty/garbage lists yield null', function() {
        assert.equal(tokenBurnEpoch.strongestEpochFrom([]), null);
        assert.equal(tokenBurnEpoch.strongestEpochFrom(null), null);
        assert.equal(tokenBurnEpoch.strongestEpochFrom([null, {}]), null);
    });
});

// ── the per-entity probe (label-only, owner Q4) ──────────────────────────────

suite('tokenBurnEpoch — probeEntityEpoch (label-only closed-issue probe)', function() {

    test('searches every label; the max closedAt across labels wins', function() {
        var m = ioOf({
            'tb:gh-7': [closedIssue(31, -120)],
            'tb:pr-9': [closedIssue(42, -30)]
        });
        var p = tokenBurnEpoch.probeEntityEpoch(m.io, {}, ['tb:gh-7', 'tb:pr-9']);
        assert.equal(p.issue, 42, 'the latest close of ANY family label is the epoch');
        assert.equal(p.closedAt, iso(-30));
        assert.deepEqual(m.recorded.closedSearches, ['tb:gh-7', 'tb:pr-9'],
            'one closed-issue search per dedup label');
    });

    test('a label with no closed issue yields nothing for that label only', function() {
        var m = ioOf({ 'tb:gh-7': [closedIssue(31, -120)] });
        var p = tokenBurnEpoch.probeEntityEpoch(m.io, {}, ['tb:gh-7', 'tb:pr-9']);
        assert.equal(p.issue, 31);
        assert.deepEqual(m.recorded.closedSearches, ['tb:gh-7', 'tb:pr-9']);
    });

    test('no label with a closed issue → null (no epoch, full history window)', function() {
        var m = ioOf({});
        assert.equal(tokenBurnEpoch.probeEntityEpoch(m.io, {}, ['tb:gh-7']), null);
    });

    test('a throwing bridge is non-fatal: that label yields nothing, others probe on', function() {
        var m = ioOf({ 'tb:gh-7': 'THROW', 'tb:pr-9': [closedIssue(42, -30)] });
        var p = tokenBurnEpoch.probeEntityEpoch(m.io, {}, ['tb:gh-7', 'tb:pr-9']);
        assert.equal(p.issue, 42, 'one failed label never blocks the epoch probe');
    });

    test('an io without the closed-issue bridge degrades quietly to null', function() {
        assert.equal(tokenBurnEpoch.probeEntityEpoch({}, {}, ['tb:gh-7']), null);
        assert.equal(tokenBurnEpoch.probeEntityEpoch(null, {}, ['tb:gh-7']), null);
    });

    test('a non-array label list yields null', function() {
        var m = ioOf({ 'tb:gh-7': [closedIssue(31, -120)] });
        assert.equal(tokenBurnEpoch.probeEntityEpoch(m.io, {}, null), null);
        assert.equal(tokenBurnEpoch.probeEntityEpoch(m.io, {}, 'tb:gh-7'), null);
    });
});

// ── the revival linkage line (ci_analyst precedent) ──────────────────────────

suite('tokenBurnEpoch — revivalLinkLine', function() {

    test('the linkage line names the closed epoch source', function() {
        assert.equal(tokenBurnEpoch.revivalLinkLine(
            { epochSources: { 'gh-123': { issue: 42, closedAt: iso(-90) } } }, 'gh-123'),
            'Follows up #42 (closed at ' + iso(-90) + ')');
    });

    test('no epoch source for the key → null (pre-feature body shape)', function() {
        assert.equal(tokenBurnEpoch.revivalLinkLine(
            { epochSources: { 'gh-200': { issue: 42, closedAt: iso(-90) } } }, 'gh-123'), null);
        assert.equal(tokenBurnEpoch.revivalLinkLine({ epochSources: {} }, 'gh-123'), null);
        assert.equal(tokenBurnEpoch.revivalLinkLine({}, 'gh-123'), null);
        assert.equal(tokenBurnEpoch.revivalLinkLine(null, 'gh-123'), null);
    });

    test('a source without an issue number → null', function() {
        assert.equal(tokenBurnEpoch.revivalLinkLine(
            { epochSources: { 'gh-123': { closedAt: iso(-90) } } }, 'gh-123'), null);
    });
});

// ── GitHub REST snake_case hits — the live polygon drill regression ──────────
// The REAL github_search_issues bridge passes GitHub REST search items
// through VERBATIM: snake_case closed_at/created_at, extra REST fields,
// envelopes that vary. The camelCase-only mocks hid that closedAt lookups
// silently rejected every hit (parseMs(undefined) → null → the epoch stayed
// empty with no error). These pins: the module accepts BOTH spellings, and
// a MISSING state ACCEPTS (the server-side `is:closed` filter is the
// authority) while an EXPLICIT non-closed state still rejects (reopen
// revokes).

/** A GitHub REST search item (snake_case timestamps + extra REST fields —
 *  the live polygon run 48078094004 shape). */
function restIssue(number, closedAtMinute, state) {
    return { number: number, state: state, closed_at: iso(closedAtMinute),
        created_at: iso(closedAtMinute - 10), updated_at: iso(closedAtMinute + 1),
        html_url: 'https://example.com/acme/acme-org/issues/' + number,
        labels: [{ name: 'tb:gh-123' }],
        title: '[token-burn] gh-123 dev: green but no landing (needs-human)' };
}

suite('tokenBurnEpoch — closedIssueCandidateOf accepts BOTH closedAt spellings + the state trust boundary', function() {

    test('a REST snake_case hit (closed_at, no closedAt) sets the epoch', function() {
        var c = tokenBurnEpoch.closedIssueCandidateOf(restIssue(171, -90, 'closed'));
        assert.equal(c.issue, 171);
        assert.equal(c.closedAt, iso(-90));
        assert.equal(c.epochMs, Date.parse(iso(-90)));
    });

    test('closedAt wins when BOTH spellings are present', function() {
        var c = tokenBurnEpoch.closedIssueCandidateOf({
            number: 171, state: 'closed', closedAt: iso(-40), closed_at: iso(-90) });
        assert.equal(c.closedAt, iso(-40), 'the camelCase field is the module shape');
        assert.equal(c.epochMs, Date.parse(iso(-40)));
    });

    test('a MISSING state accepts — the server-side is:closed filter is the authority', function() {
        var c = tokenBurnEpoch.closedIssueCandidateOf({ number: 171, closed_at: iso(-90) });
        assert.ok(c && c.issue === 171, 'a stateless closed-search hit still engages');
        assert.equal(tokenBurnEpoch.closedIssueCandidateOf(
            { number: 5, closedAt: iso(-30) }).epochMs, Date.parse(iso(-30)));
    });

    test('an EXPLICIT non-closed state rejects in any casing/spelling (reopen revokes)', function() {
        assert.equal(tokenBurnEpoch.closedIssueCandidateOf(
            restIssue(171, -90, 'open')), null);
        assert.equal(tokenBurnEpoch.closedIssueCandidateOf(
            { number: 171, state: 'OPEN', closedAt: iso(-90) }), null);
        assert.equal(tokenBurnEpoch.closedIssueCandidateOf(
            { number: 171, state: 'reopened', closed_at: iso(-90) }), null);
    });

    test('junk closed_at cannot set the boundary (either spelling)', function() {
        assert.equal(tokenBurnEpoch.closedIssueCandidateOf(
            { number: 171, state: 'closed', closed_at: 'not-a-date' }), null);
        assert.equal(tokenBurnEpoch.closedIssueCandidateOf(
            { number: 171, state: 'closed', closed_at: null, closedAt: null }), null);
    });

    test('strongestEpochFrom works on raw REST items', function() {
        var best = tokenBurnEpoch.strongestEpochFrom([restIssue(40, -120, 'closed'), restIssue(42, -30, 'closed')]);
        assert.equal(best.issue, 42, 'the LATEST snake_case close is the epoch');
        assert.equal(best.epochMs, Date.parse(iso(-30)));
    });
});

// ── snake_case end-to-end through buildFrame via the REAL io bridge ──────────
// Loads the REAL tokenBurnIo (github_search_issues global mocked to return
// the live REST shapes) and wires probeEntityEpoch the way the defender does
// (epochProbeOf parity): the entity's tb: dedup label set → probeEntityEpoch
// → buildFrame slicing. THE live-bug regression: pre-d2c14a69ac the
// snake_case payload produced verdict.epoch = { muted: [], sources: {} }.

var searchPayload = null;
var searchCalls = [];
var epochBridgeIo = loadModule('js/common/tokenBurnIo.js',
    makeRequire({
        './mcpParse.js': loadModule('js/common/mcpParse.js', makeRequire({}), {}),
        './tokenBurnLandingEvidence.js': loadModule('js/common/tokenBurnLandingEvidence.js',
            makeRequire({ './tokenBurnEval.js': loadModule('js/common/tokenBurnEval.js',
                makeRequire({ './tokenBurnEvalRows.js': realEvalRows }), {}) }), {})
    }),
    { github_search_issues: function (args) {
        searchCalls.push(args);
        return searchPayload;
    } });

var realEval = loadModule('js/common/tokenBurnEval.js',
    makeRequire({ './tokenBurnEvalRows.js': realEvalRows }), {});

/** The probe wiring the defender uses (epochProbeOf parity): the entity's
 *  tb: dedup label set over the REAL io bridge. */
function realEpochProbe(entityKey, sourceKeys) {
    return tokenBurnEpoch.probeEntityEpoch(epochBridgeIo, { owner: 'acme', name: 'acme-org' },
        tokenBurnEpoch.dedupeLabelsForKeys(entityKey, sourceKeys));
}

/** The eval frame config (the eval-test fixture shape, inline). */
function frameCfg() {
    return {
        graceMinutes: 15, strikeThreshold: 2, evalWindowRuns: 10,
        caps: { dev: 60, review: 40, rework: 50 }, stormMultiplier: 2,
        volumeShortRunMinutes: 20, observeOnly: {},
        excludeWorkflows: ['token-burn.yml'], workflowFile: 'ai-teammate.yml',
        maxKeysPerTick: 25, perPage: 100, rowWindowBeforeMinutes: 2,
        verdictCommentMarkers: [], devBranchPrefix: 'ai/gh-', devLandedLabel: 'ai_developed'
    };
}

/** A frame over two failure runs: run 1 concluded pre-epoch (-110), run 2
 *  post (-50) — the slicing probe shows which evidence survived. */
function slicedFrame() {
    searchCalls.length = 0;
    return realEval.buildFrame({
        runs: [
            run(1, 'gh-123', 'failure', iso(-120), iso(-110)),
            run(2, 'gh-123', 'failure', iso(-60), iso(-50))
        ],
        rowsMap: {}, cfg: frameCfg(), nowMs: NOW, prIndex: { byNumber: {}, byHead: {} },
        epochProbe: realEpochProbe
    });
}

suite('tokenBurnEpoch — snake_case REST items end-to-end: pre-epoch runs are sliced out of the frame', function() {

    test('the live-bug regression: a REAL bridge over REST items mutes the entity', function() {
        searchPayload = { total_count: 1, items: [restIssue(171, -90, 'closed')] };
        var frame = slicedFrame();
        assert.equal(searchCalls.length, 1, 'the REAL bridge was queried — label-only');
        assert.equal(searchCalls[0].query, 'is:closed is:issue label:"tb:gh-123"');
        assert.deepEqual(frame.keys['gh-123'].runs.map(function (o) { return o.run.id; }), [2],
            'the snake_case closed_at sets the epoch — run 1 (concluded pre-epoch) is NOT evidence');
        assert.deepEqual(frame.epoch.muted, ['gh-123']);
        assert.deepEqual(frame.epoch.sources['gh-123'], { issue: 171, closedAt: iso(-90) });
    });

    test('the camelCase module shape still works through the same chain', function() {
        searchPayload = { items: [closedIssue(171, -90)] };
        var frame = slicedFrame();
        assert.deepEqual(frame.keys['gh-123'].runs.map(function (o) { return o.run.id; }), [2]);
        assert.deepEqual(frame.epoch.sources['gh-123'], { issue: 171, closedAt: iso(-90) });
    });

    test('items nested under .data.items unwrap through the REAL bridge', function() {
        searchPayload = { data: { total_count: 1, items: [restIssue(171, -90, 'closed')] } };
        var frame = slicedFrame();
        assert.deepEqual(frame.epoch.muted, ['gh-123'],
            'the .data.items envelope reaches the epoch computation');
        assert.deepEqual(frame.keys['gh-123'].runs.map(function (o) { return o.run.id; }), [2]);
    });

    test('a stateless REST item (server filter is the authority) still engages the epoch', function() {
        searchPayload = { items: [{ number: 171, closed_at: iso(-90), title: 'x' }] };
        var frame = slicedFrame();
        assert.deepEqual(frame.epoch.muted, ['gh-123'], 'a MISSING state accepts');
        assert.deepEqual(frame.keys['gh-123'].runs.map(function (o) { return o.run.id; }), [2]);
    });

    test('an explicit state=open in the payload revokes — the full history window returns', function() {
        searchPayload = { items: [restIssue(171, -90, 'open')] };
        var frame = slicedFrame();
        assert.deepEqual(frame.epoch.muted, []);
        assert.deepEqual(frame.keys['gh-123'].runs.map(function (o) { return o.run.id; }), [1, 2],
            'reopened issue — both runs count again');
    });
});
