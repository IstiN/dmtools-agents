/**
 * Unit tests for js/common/tokenBurnReaction.js — the needs-human filing.
 *
 * Pins the ciAnalystPost-derived contract: ONE unassigned issue per key per
 * tick, exact label vocabulary (token-burn / needs-human / agent:skip /
 * tb:<key>), body carries run urls + token-row JSON + missing postconditions
 * and never a `Closes`, tb:<key> dedup, wf:<workflowFile> dedup for red
 * (P6) keys, observeOnly recording, and dryRun touching no io at all.
 * The io adapter is a plain mock recorder — no dmtools global is loaded.
 */
/* global suite, test, assert, loadModule, makeRequire */

var realEvalRows = loadModule('js/common/tokenBurnEvalRows.js', makeRequire({}), {});
var reaction = loadModule('js/common/tokenBurnReaction.js', makeRequire({
    './tokenBurnEpoch.js': loadModule('js/common/tokenBurnEpoch.js',
        makeRequire({ './tokenBurnEvalRows.js': realEvalRows }), {})
}), {});

var NOW = Date.parse('2026-12-01T12:00:00Z');

function cfgOf(overrides) {
    var cfg = {
        dryRun: false,
        repository: 'acme/acme-org',
        owner: 'acme',
        name: 'acme-org',
        workflowFile: 'ai-teammate.yml',
        observeOnly: {},
        titlePrefix: '[token-burn]'
    };
    for (var k in (overrides || {})) {
        if (overrides.hasOwnProperty(k)) cfg[k] = overrides[k];
    }
    return cfg;
}

function strike(key, predicate, legType, extras) {
    var base = {
        key: key,
        predicate: predicate,
        legType: legType,
        streak: 2,
        threshold: 2,
        storm: false,
        runs: [{ url: 'https://example.com/acme/acme-org/actions/runs/1',
            conclusion: 'success', startedAt: '2026-12-01T11:00:00Z',
            endedAt: '2026-12-01T11:10:00Z', durationMinutes: 10 }],
        rows: [{ leg: legType || 'dev', at: '2026-12-01T11:11:00Z', requests: 10,
            source: 'reported', total: 1000, prompt: 800, completion: 200,
            cacheRead: 0, model: 'acme-model' }],
        missingPostconditions: ['no PR with head ai/gh-123']
    };
    for (var k in (extras || {})) {
        if (extras.hasOwnProperty(k)) base[k] = extras[k];
    }
    return base;
}

/** Mock io with a call recorder. `anchorLabels` maps anchor number →
 *  current label list (the fetchAnchorLabels probe result). */
function ioOf(openByLabel, created, overrides, anchorLabels) {
    var calls = { searches: [], creates: [], anchors: [], comments: [], labelProbes: [] };
    var io = {
        searchOpenIssuesByLabel: function (cfg, label) {
            calls.searches.push(label);
            return (openByLabel && openByLabel[label]) || [];
        },
        createIssue: function (cfg, args) {
            calls.creates.push(args);
            return created || { number: 42, url: 'https://example.com/acme/acme-org/issues/42' };
        },
        labelAnchor: function (cfg, anchorNumber, labels) {
            calls.anchors.push({ number: anchorNumber, labels: labels });
            return null;
        },
        fetchAnchorLabels: function (cfg, anchorNumber) {
            calls.labelProbes.push(anchorNumber);
            return (anchorLabels && anchorLabels[anchorNumber]) || [];
        },
        commentAnchor: function (cfg, anchorNumber, body) {
            calls.comments.push({ number: anchorNumber, body: body });
            return { via: 'github_add_issue_comment', error: null };
        }
    };
    for (var k in (overrides || {})) {
        if (overrides.hasOwnProperty(k)) io[k] = overrides[k];
    }
    return { io: io, calls: calls };
}

function titlesOf(list) {
    return list.map(function (e) { return e.title; });
}

// ── title / labels / body ───────────────────────────────────────────────────

suite('tokenBurnReaction — title, labels, body', function() {

    test('title follows the contract shape', function() {
        assert.equal(reaction.buildTitle(strike('gh-123', 'P1', 'dev'), cfgOf({})),
            '[token-burn] gh-123 dev: green but no landing (needs-human)');
    });

    test('rowless strikes title an unknown leg instead of fabricating one', function() {
        assert.equal(reaction.buildTitle(strike('gh-123', 'P4b', null), cfgOf({})),
            '[token-burn] gh-123 unknown-leg: concluded run with no token row (needs-human)');
    });

    test('labels are decision-based: human keeps the four, separable drops needs-human', function() {
        var f = reaction.fixabilityForStrike;
        assert.deepEqual(reaction.buildLabels(strike('gh-123', 'P1', 'dev'), f({}, { predicate: 'P1' })),
            ['token-burn', 'needs-human', 'agent:skip', 'tb:gh-123'],
            'human class: the full contract set');
        assert.deepEqual(reaction.buildLabels(strike('gh-123', 'P6', 'dev'), f({}, { predicate: 'P6' })),
            ['token-burn', 'agent:skip', 'tb:gh-123'],
            'separable class: needs-human is NOT filed');
        assert.deepEqual(reaction.buildLabels(strike('gh-123', 'P1', 'dev'), undefined),
            ['token-burn', 'needs-human', 'agent:skip', 'tb:gh-123'],
            'a missing verdict defaults to the conservative human set');
    });

    test('body lists runs, token rows and missing postconditions', function() {
        var body = reaction.buildBody([strike('gh-123', 'P1', 'dev')], cfgOf({}));
        assert.contains(body, 'https://example.com/acme/acme-org/actions/runs/1');
        assert.contains(body, '"leg":"dev"');
        assert.contains(body, 'no PR with head ai/gh-123');
        assert.contains(body, 'conclusion `success`');
    });

    test('body renders a zero-token no-op row verbatim (gh-1615 evidence)', function() {
        var s = strike('gh-123', 'P4b', null, {
            rows: [{ leg: 'review', at: '2026-12-01T11:11:00Z', requests: 0,
                source: 'no-op', total: 0, prompt: 0, completion: 0,
                cacheRead: 0, model: '', runId: '9001' }]
        });
        var body = reaction.buildBody([s], cfgOf({}));
        assert.contains(body, '"source":"no-op"', 'the no-op row is honest strike evidence');
        assert.contains(body, '"runId":"9001"', 'the deterministic join key rides the evidence');
    });

    test('body is deliberately unassigned and never emits Closes', function() {
        var body = reaction.buildBody([strike('gh-123', 'P1', 'dev')], cfgOf({}));
        assert.contains(body, 'unassigned');
        assert.notContains(body, 'Closes');
    });

    test('primaryStrike prefers the lowest predicate number (P1 over P6)', function() {
        var primary = reaction.primaryStrike(
            [strike('gh-123', 'P6', 'dev'), strike('gh-123', 'P1', 'dev')]);
        assert.equal(primary.predicate, 'P1');
    });
});

// ── filing ──────────────────────────────────────────────────────────────────

suite('tokenBurnReaction — filing via the io adapter', function() {

    test('files one issue per key with the contract labels', function() {
        var h = ioOf({});
        var result = reaction.fileIssues([strike('gh-123', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 1);
        assert.equal(result.filed[0].issueNumber, 42);
        var args = h.calls.creates[0];
        assert.deepEqual(args.labels, ['token-burn', 'needs-human', 'agent:skip', 'tb:gh-123']);
        assert.equal(args.title, '[token-burn] gh-123 dev: green but no landing (needs-human)');
        assert.equal(args.assignees, undefined, 'no assignee ever');
        assert.equal(args.assignee, undefined, 'no assignee ever (singular)');
    });

    test('several strikes of one key file ONE issue with both sections', function() {
        var h = ioOf({});
        var result = reaction.fileIssues(
            [strike('gh-123', 'P1', 'dev'), strike('gh-123', 'P2', 'review')],
            cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 1, 'one issue per key per tick');
        assert.equal(h.calls.creates.length, 1);
        assert.contains(h.calls.creates[0].body, '### P1');
        assert.contains(h.calls.creates[0].body, '### P2');
        assert.equal(h.calls.creates[0].title.indexOf('green but no landing') !== -1, true,
            'title comes from the primary strike');
    });

    test('mixed-type strikes (dev+rework) file exactly ONE issue listing both (D5)', function() {
        var h = ioOf({});
        var result = reaction.fileIssues(
            [strike('gh-123', 'P1', 'dev', { sourceKeys: ['gh-123'] }),
             strike('gh-123', 'P3', 'rework', { sourceKeys: ['gh-123', 'pr-500'],
                 missingPostconditions: ['no commits on ai/gh-123 in run window'] })],
            cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 1, 'NEVER one issue per failing type');
        assert.equal(h.calls.creates.length, 1);
        assert.contains(h.calls.creates[0].body, '### P1');
        assert.contains(h.calls.creates[0].body, '### P3');
        assert.contains(h.calls.creates[0].body, '- source keys: gh-123, pr-500',
            'each section names the run-name keys its evidence came from');
        assert.deepEqual(h.calls.creates[0].labels,
            ['token-burn', 'needs-human', 'agent:skip', 'tb:gh-123'],
            'the dedup label is the ENTITY key (tb:<entityKey>)');
    });

    test('different keys file separate issues', function() {
        var h = ioOf({});
        var result = reaction.fileIssues(
            [strike('gh-123', 'P1', 'dev'), strike('pr-45', 'P3', 'rework')],
            cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 2);
        assert.equal(h.calls.creates.length, 2);
    });

    test('open tb:<key> issue dedups the filing (FP guard: dedup)', function() {
        var h = ioOf({ 'tb:gh-123': [{ number: 5, title: '[token-burn] gh-123 dev: …' }] });
        var result = reaction.fileIssues([strike('gh-123', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 0);
        assert.equal(result.duplicates.length, 1);
        assert.equal(result.duplicates[0].existingIssue, 5);
        assert.equal(h.calls.creates.length, 0);
        assert.deepEqual(h.calls.searches, ['tb:gh-123']);
    });

    test('MAJOR-2: same-title open issue with NO tb: label dedups (labeling failure recovery)', function() {
        var h = ioOf({ 'tb:gh-123': [] });
        h.io.searchOpenIssuesByTitle = function (cfg, title) {
            h.calls.titleSearches = (h.calls.titleSearches || 0) + 1;
            h.calls.lastTitle = title;
            return [{ number: 8, title: '[token-burn] gh-123 dev: green but no landing (needs-human)' }];
        };
        var result = reaction.fileIssues([strike('gh-123', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 0, 'no duplicate issue created');
        assert.equal(result.duplicates.length, 1);
        assert.equal(result.duplicates[0].existingIssue, 8);
        assert.equal(result.duplicates[0].matchedBy, 'title');
        assert.equal(h.calls.creates.length, 0);
        assert.equal(h.calls.titleSearches, 1, 'title fallback consulted only after the tb: miss');
        assert.contains(h.calls.lastTitle, '[token-burn] gh-123 dev: green but no landing (needs-human)');
    });

    test('MAJOR-2: the title fallback is consulted only on a tb: miss', function() {
        var h = ioOf({ 'tb:gh-123': [{ number: 5, title: 'x' }] });
        h.io.searchOpenIssuesByTitle = function () {
            h.calls.titleSearches = (h.calls.titleSearches || 0) + 1;
            return [];
        };
        reaction.fileIssues([strike('gh-123', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.equal(h.calls.titleSearches, undefined, 'labeled hit short-circuits the title probe');
    });

    test('MINOR-2: a P6 strike anywhere in the group consults the wf: surface', function() {
        var h = ioOf({ 'wf:ai-teammate.yml': [{ number: 9, title: '[ci-heal] …' }] });
        var cfg = cfgOf({ observeOnly: {} }); // P5 files in this scenario
        var result = reaction.fileIssues(
            [strike('gh-123', 'P5', 'dev'), strike('gh-123', 'P6', 'review',
                { missingPostconditions: [] })],
            cfg, h.io, NOW);
        assert.equal(result.filed.length, 0, 'the P6 section must not file under a P5 title');
        assert.equal(result.suppressedCiHeal.length, 1, 'ci-heal owns the whole key once a red strike exists');
        assert.deepEqual(h.calls.searches, ['tb:gh-123', 'wf:ai-teammate.yml']);
    });

    test('red (P6) keys also dedup against open wf:<workflowFile> issues (FP guard 3)', function() {
        var h = ioOf({ 'wf:ai-teammate.yml': [{ number: 9, title: '[ci-heal] …' }] });
        var result = reaction.fileIssues([strike('gh-123', 'P6', 'dev',
            { missingPostconditions: [] })], cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 0);
        assert.equal(result.suppressedCiHeal.length, 1);
        assert.equal(h.calls.creates.length, 0);
    });

    test('green strikes do NOT consult the wf:<file> surface', function() {
        var h = ioOf({ 'wf:ai-teammate.yml': [{ number: 9, title: '[ci-heal] …' }] });
        reaction.fileIssues([strike('gh-123', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.deepEqual(h.calls.searches, ['tb:gh-123']);
        assert.equal(h.calls.creates.length, 1, 'green burn files even when ci-heal owns a red issue');
    });

    test('r2 FINDING 3: an open tb:pr-M label from an earlier round suppresses the tb:gh-N filing', function() {
        var h = ioOf({ 'tb:gh-123': [], 'tb:pr-500': [{ number: 31, title: '[token-burn] pr-500 …' }] });
        var strikes = [strike('gh-123', 'P1', 'dev', { sourceKeys: ['gh-123', 'pr-500'] })];
        var result = reaction.fileIssues(strikes, cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 0, 'the member label suppresses the entity filing');
        assert.equal(result.duplicates.length, 1);
        assert.equal(result.duplicates[0].existingIssue, 31);
        assert.equal(result.duplicates[0].matchedBy, 'tb:pr-500', 'the via names the member label');
        assert.deepEqual(h.calls.searches, ['tb:gh-123', 'tb:pr-500'],
            'the entity label first, then the member labels');
        assert.equal(h.calls.creates.length, 0);
        assert.deepEqual(h.calls.anchors, [{ number: 123, labels: ['agent:skip', 'needs-human'] }],
            'the duplicate still ensures the entity anchor (2026-12-08 heal) — the P1 ' +
            'human class targets agent:skip + needs-human');
    });

    test('r2 FINDING 3: strikes without member sourceKeys search only the entity label', function() {
        var h = ioOf({});
        reaction.fileIssues([strike('gh-123', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.deepEqual(h.calls.searches, ['tb:gh-123'], 'no member labels, no extra searches');
    });

    test('empty tb: search result proceeds to creation', function() {
        var h = ioOf({ 'tb:gh-123': [] });
        var result = reaction.fileIssues([strike('gh-123', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 1);
        assert.equal(result.duplicates.length, 0);
    });

    test('observeOnly strikes are recorded, never filed', function() {
        var h = ioOf({});
        var cfg = cfgOf({ observeOnly: { P5: true } });
        var result = reaction.fileIssues(
            [strike('gh-123', 'P5', 'dev', { storm: true, streak: 1 })], cfg, h.io, NOW);
        assert.equal(result.filed.length, 0);
        assert.equal(result.observed.length, 1);
        assert.equal(result.observed[0].predicate, 'P5');
        assert.equal(h.calls.creates.length, 0);
        assert.equal(h.calls.searches.length, 0, 'observe-only keys do not even dedup-search');
    });

    test('a filing strike alongside an observe-only strike still files', function() {
        var h = ioOf({});
        var cfg = cfgOf({ observeOnly: { P5: true } });
        var result = reaction.fileIssues(
            [strike('gh-123', 'P1', 'dev'), strike('gh-123', 'P5', 'review', { streak: 1, storm: true })],
            cfg, h.io, NOW);
        assert.equal(result.filed.length, 1);
        assert.equal(result.observed.length, 1);
        assert.contains(h.calls.creates[0].body, '### P1');
        assert.notContains(h.calls.creates[0].body, '### P5');
    });

    test('observe-only strikes never steer the filed-issue title', function() {
        var h = ioOf({});
        // The observe-only P1 outranks the fileable P5 — the title must still
        // name the P5 (the strike the body documents), not the hidden P1.
        var cfg = cfgOf({ observeOnly: { P1: true } });
        var result = reaction.fileIssues(
            [strike('gh-123', 'P1', 'dev'), strike('gh-123', 'P5', 'review', { streak: 1, storm: true })],
            cfg, h.io, NOW);
        assert.equal(result.filed.length, 1);
        assert.equal(result.observed.length, 1);
        assert.equal(h.calls.creates[0].title,
            '[token-burn] gh-123 review: heavy request volume without landing (needs-human)');
        assert.notContains(h.calls.creates[0].title, 'green but no landing');
    });

    test('bodies stamp the caller tick (nowMs) as the iso time', function() {
        var h = ioOf({ 'tb:gh-123': [] });
        var cfg = cfgOf({});
        reaction.fileIssues([strike('gh-123', 'P1', 'dev')], cfg, h.io, NOW);
        assert.contains(h.calls.creates[0].body, '2026-12-01T12:00:00.000Z');
        assert.notContains(h.calls.creates[0].body, '(time unavailable)');
        assert.equal(cfg.generatedAtIso, undefined, 'the caller cfg is not mutated');
    });

    test('an explicit cfg.generatedAtIso wins over the tick clock', function() {
        var h = ioOf({ 'tb:gh-123': [] });
        var cfg = cfgOf({ generatedAtIso: '2027-01-02T03:04:05.000Z' });
        reaction.fileIssues([strike('gh-123', 'P1', 'dev')], cfg, h.io, NOW);
        assert.contains(h.calls.creates[0].body, '2027-01-02T03:04:05.000Z');
    });

    test('dryRun files nothing and searches nothing (verdict only)', function() {
        var h = ioOf({ 'tb:gh-123': [] });
        var result = reaction.fileIssues([strike('gh-123', 'P1', 'dev')],
            cfgOf({ dryRun: true }), h.io, NOW);
        assert.equal(result.filed.length, 0);
        assert.equal(result.planned.length, 1);
        assert.deepEqual(result.planned[0].labels,
            ['token-burn', 'needs-human', 'agent:skip', 'tb:gh-123']);
        assert.equal(h.calls.creates.length, 0);
        assert.equal(h.calls.searches.length, 0);
    });

    test('a failed create is recorded as file-failed, not silently lost', function() {
        var h = ioOf({}, null, {
            createIssue: function () { throw new Error('acme bridge down'); }
        });
        var result = reaction.fileIssues([strike('gh-123', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 0);
        assert.equal(result.planned.length, 1);
        assert.equal(result.planned[0].action, 'file-failed');
        assert.contains(result.planned[0].error, 'acme bridge down');
        assert.deepEqual(h.calls.anchors, [], 'no anchor stamp when the filing failed');
    });

    // ── fix round 5 — anchor labeling (the leg gate reads the anchor) ───────

    test('filing stamps agent:skip on the ANCHOR ticket too (gh-N)', function() {
        var h = ioOf({});
        var result = reaction.fileIssues([strike('gh-154', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 1);
        assert.deepEqual(h.calls.creates[0].labels,
            ['token-burn', 'needs-human', 'agent:skip', 'tb:gh-154'], 'the 4 reaction labels');
        assert.deepEqual(h.calls.anchors,
            [{ number: 154, labels: ['agent:skip', 'needs-human'] }],
            'the anchor gets the human target set (P1 → agent:skip + needs-human)');
        assert.equal(result.filed[0].anchorLabeled, true);
        assert.equal(result.filed[0].anchorNumber, 154);
        assert.equal(result.filed[0].anchorLabelError, null);
        assert.equal(result.filed[0].anchorAlreadyLabeled, false);
        assert.equal(result.filed[0].anchorCommentError, null);
    });

    test('a standalone pr-N entity stamps the PR ITSELF (2026-12-08 restore)', function() {
        var h = ioOf({});
        var result = reaction.fileIssues([strike('pr-45', 'P3', 'rework')], cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 1, 'the reaction issue still files');
        assert.deepEqual(h.calls.anchors,
            [{ number: 45, labels: ['agent:skip', 'needs-human'] }],
            'PRs are issues — the PR-side leg gate (fa #939) reads the PR\'s labels ' +
            '(P3 → human: agent:skip + needs-human)');
        assert.equal(result.filed[0].anchorNumber, 45);
        assert.equal(result.filed[0].anchorLabeled, true);
        assert.equal(result.filed[0].anchorNote, null);
    });

    test('dryRun stamps neither the reaction issue nor the anchor', function() {
        var h = ioOf({ 'tb:gh-154': [] });
        var result = reaction.fileIssues([strike('gh-154', 'P1', 'dev')],
            cfgOf({ dryRun: true }), h.io, NOW);
        assert.equal(result.planned.length, 1);
        assert.deepEqual(h.calls.anchors, [], 'no anchor call in dryRun');
        assert.equal(h.calls.creates.length, 0);
    });

    test('observeOnly-only keys file nothing and label nothing', function() {
        var h = ioOf({});
        var result = reaction.fileIssues(
            [strike('gh-154', 'P5', 'dev', { storm: true, streak: 1 })],
            cfgOf({ observeOnly: { P5: true } }), h.io, NOW);
        assert.equal(result.observed.length, 1);
        assert.deepEqual(h.calls.anchors, [], 'observation is not enforcement');
    });

    test('a P1 filing anchor is labeled even when P5 rides observe-only', function() {
        var h = ioOf({});
        var cfg = cfgOf({ observeOnly: { P5: true } });
        reaction.fileIssues(
            [strike('gh-154', 'P1', 'dev'), strike('gh-154', 'P5', 'review', { streak: 1, storm: true })],
            cfg, h.io, NOW);
        assert.deepEqual(h.calls.anchors, [{ number: 154, labels: ['agent:skip', 'needs-human'] }],
            'observeOnly must not change anchor labeling for P1–P3 (P1 → human target set)');
    });

    test('duplicates heal an unstamped anchor; ci-heal suppression never touches it', function() {
        var h = ioOf({ 'tb:gh-154': [{ number: 5, title: 'x' }] });
        var result = reaction.fileIssues([strike('gh-154', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.deepEqual(h.calls.anchors, [{ number: 154, labels: ['agent:skip', 'needs-human'] }],
            'duplicate: the standing burn\'s anchor is healed on the next tick (human set)');

        var h2 = ioOf({ 'wf:ai-teammate.yml': [{ number: 9, title: '[ci-heal] …' }] });
        reaction.fileIssues([strike('gh-155', 'P6', 'dev', { missingPostconditions: [] })],
            cfgOf({}), h2.io, NOW);
        assert.deepEqual(h2.calls.anchors, [], 'ci-heal owns the key: no anchor stamp');
        assert.deepEqual(h2.calls.comments, [], 'ci-heal owns the key: no anchor comment');
    });

    test('anchor label failure is recorded, filing survives, NO comment attempted (non-fatal)', function() {
        var h = ioOf({}, null, {
            labelAnchor: function () { throw new Error('acme label bridge down'); }
        });
        var result = reaction.fileIssues([strike('gh-154', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 1, 'the reaction issue still files');
        assert.equal(result.filed[0].anchorLabeled, false);
        assert.contains(result.filed[0].anchorLabelError, 'acme label bridge down');
        assert.deepEqual(h.calls.comments, [], 'no comment when the stamp failed');
        assert.deepEqual(h.calls.labelProbes, [154], 'the anchor was probed first');
    });

    test('labelAnchor: false opts a consuming repo out (no stamp, no probe, no comment)', function() {
        var h = ioOf({});
        var result = reaction.fileIssues([strike('gh-154', 'P1', 'dev')],
            cfgOf({ labelAnchor: false }), h.io, NOW);
        assert.equal(result.filed.length, 1, 'the reaction issue still files');
        assert.deepEqual(h.calls.anchors, [], 'opt-out respected');
        assert.deepEqual(h.calls.labelProbes, [], 'no probe either');
        assert.deepEqual(h.calls.comments, [], 'no comment either');
    });

    test('anchorNumberFromKey resolves the gh-N/pr-N anchor (2026-12-08 restore)', function() {
        assert.equal(reaction.anchorNumberFromKey('gh-154'), 154);
        assert.equal(reaction.anchorNumberFromKey('pr-45'), 45,
            'PRs are issues — the PR-side gate (fa #939) reads the PR\'s labels');
        assert.equal(reaction.anchorNumberFromKey('weird-9'), null);
        assert.equal(reaction.anchorNumberFromKey(null), null);
    });

    test('an empty strike list produces an empty result without io calls', function() {
        var h = ioOf({});
        var result = reaction.fileIssues([], cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 0);
        assert.equal(h.calls.creates.length, 0);
        assert.equal(h.calls.searches.length, 0);
    });
});

// ── 2026-12-08 — anchor ensure routine: probe → skip-if-labeled → stamp → comment ──

suite('tokenBurnReaction — anchor skip stamp + explanation comment (2026-12-08)', function() {

    test('a fresh gh-N filing comments the anchor ONCE with the reaction-issue link and reason', function() {
        var h = ioOf({});
        var result = reaction.fileIssues([strike('gh-154', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.equal(h.calls.comments.length, 1, 'exactly ONE explanation comment');
        assert.equal(h.calls.comments[0].number, 154, 'the comment lands on the anchor');
        var body = h.calls.comments[0].body;
        assert.contains(body, '#42', 'GitHub auto-crosslinks the reaction issue');
        assert.contains(body, 'green but no landing', 'the reason gloss from the primary strike');
        assert.contains(body, 'P1 dev', 'the top strike predicate + leg');
        assert.contains(body, 'agent:skip');
        assert.contains(body, 'close the reaction issue FIRST',
            'the resume instruction is the two-step close-then-strip protocol');
        assert.contains(body, 'THEN remove the `agent:skip` label');
        assert.notContains(body, '@', 'no @mentions');
        assert.equal(result.filed[0].anchorCommentError, null);
    });

    test('a fresh pr-N filing comments the PR itself (PR-side gate surface)', function() {
        var h = ioOf({});
        reaction.fileIssues([strike('pr-45', 'P2', 'review')], cfgOf({}), h.io, NOW);
        assert.deepEqual(h.calls.labelProbes, [45], 'the PR labels are probed first');
        assert.deepEqual(h.calls.anchors, [{ number: 45, labels: ['agent:skip', 'needs-human'] }],
            'P2 → human: the PR itself gets both labels');
        assert.equal(h.calls.comments.length, 1);
        assert.equal(h.calls.comments[0].number, 45);
        assert.contains(h.calls.comments[0].body, 'P2 review');
        assert.contains(h.calls.comments[0].body, 'green review with no review artifact');
    });

    test('an anchor already carrying agent:skip is skipped cleanly (tick idempotent)', function() {
        var h = ioOf({}, null, null, { 154: ['needs-human', 'agent:skip'] });
        var result = reaction.fileIssues([strike('gh-154', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 1, 'the reaction issue still files');
        assert.deepEqual(h.calls.labelProbes, [154], 'the anchor was probed');
        assert.deepEqual(h.calls.anchors, [], 'NO stamp call');
        assert.deepEqual(h.calls.comments, [], 'NO comment');
        assert.equal(result.filed[0].anchorLabeled, false);
        assert.equal(result.filed[0].anchorAlreadyLabeled, true);
        assert.contains(result.filed[0].anchorNote, 'already labeled');
        assert.equal(result.filed[0].anchorCommentError, null);
    });

    test('the duplicate path heals an UNLABELED anchor (standing burn, next tick)', function() {
        var h = ioOf({ 'tb:gh-123': [{ number: 5,
            title: '[token-burn] gh-123 dev: green but no landing (needs-human)' }] });
        var result = reaction.fileIssues([strike('gh-123', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 0, 'still deduped — no new issue');
        assert.deepEqual(h.calls.creates, [], 'no create call');
        assert.deepEqual(h.calls.anchors, [{ number: 123, labels: ['agent:skip', 'needs-human'] }],
            'the standing burn\'s anchor gets the human target set');
        assert.equal(h.calls.comments.length, 1, 'ONE explanation comment');
        assert.equal(h.calls.comments[0].number, 123);
        assert.contains(h.calls.comments[0].body, '#5', 'links the EXISTING reaction issue');
        assert.contains(h.calls.comments[0].body, 'green but no landing');
        var dup = result.duplicates[0];
        assert.equal(dup.anchorNumber, 123);
        assert.equal(dup.anchorHealed, true, 'this tick stamped a previously-unstamped anchor');
        assert.equal(dup.anchorAlreadyLabeled, false);
        assert.equal(dup.anchorCommentError, null);
    });

    test('the duplicate path with a SET-EQUAL anchor writes nothing (idempotent tick)', function() {
        var h = ioOf({ 'tb:gh-123': [{ number: 5, title: '[token-burn] gh-123 …' }] },
            null, null, { 123: ['agent:skip', 'needs-human'] });
        var result = reaction.fileIssues([strike('gh-123', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.deepEqual(h.calls.creates, [], 'no create');
        assert.deepEqual(h.calls.anchors, [], 'no stamp — the target set is present');
        assert.deepEqual(h.calls.comments, [], 'no comment');
        assert.deepEqual(h.calls.labelProbes, [123], 'the probe ran');
        assert.equal(result.duplicates.length, 1);
        assert.equal(result.duplicates[0].anchorAlreadyLabeled, true);
        assert.equal(result.duplicates[0].anchorHealed, false);
        assert.deepEqual(result.duplicates[0].anchorLabels, [], 'nothing ensured this tick');
        assert.contains(result.duplicates[0].anchorNote, 'already labeled');
    });

    test('drift-heal: a human-class anchor carrying only agent:skip gains needs-human QUIETLY', function() {
        var h = ioOf({ 'tb:gh-123': [{ number: 5, title: '[token-burn] gh-123 …' }] },
            null, null, { 123: ['agent:skip'] });
        var result = reaction.fileIssues([strike('gh-123', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.deepEqual(h.calls.anchors, [{ number: 123, labels: ['needs-human'] }],
            'ONLY the missing needs-human is added — never the whole set re-stamped');
        assert.deepEqual(h.calls.comments, [], 'the drift-heal is QUIET (no comment)');
        assert.equal(result.duplicates[0].anchorAlreadyLabeled, true);
        assert.equal(result.duplicates[0].anchorHealed, false, 'fresh-stamp flag stays off');
        assert.deepEqual(result.duplicates[0].anchorLabels, ['needs-human'],
            'the verdict names what the tick ensured');
        assert.contains(result.duplicates[0].anchorNote, 'needs-human drift-healed');
    });

    test('a failed stamp records anchorLabelError and attempts no comment (dup path too)', function() {
        var h = ioOf({ 'tb:gh-123': [{ number: 5, title: '[token-burn] gh-123 dev: green but no landing (needs-human)' }] },
            null, { labelAnchor: function () { throw new Error('label bridge down'); } });
        var result = reaction.fileIssues([strike('gh-123', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.equal(result.duplicates.length, 1);
        assert.contains(result.duplicates[0].anchorLabelError, 'label bridge down');
        assert.equal(result.duplicates[0].anchorHealed, false);
        assert.deepEqual(h.calls.comments, [], 'no comment attempted after a failed stamp');
    });

    test('a failed comment is non-fatal (filed record ok, anchorCommentError set)', function() {
        var h = ioOf({}, null, {
            commentAnchor: function () { throw new Error('comment bridge down'); }
        });
        var result = reaction.fileIssues([strike('gh-154', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 1);
        assert.equal(result.filed[0].anchorLabeled, true, 'the stamp holds');
        assert.contains(result.filed[0].anchorCommentError, 'comment bridge down');
    });

    test('a failed comment on the dup path records anchorCommentError, anchorHealed stays true', function() {
        var h = ioOf({ 'tb:gh-123': [{ number: 5, title: '[token-burn] gh-123 dev: green but no landing (needs-human)' }] },
            null, { commentAnchor: function () { return { via: null, error: 'no issue-comment bridge' }; } });
        var result = reaction.fileIssues([strike('gh-123', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.equal(result.duplicates.length, 1);
        assert.equal(result.duplicates[0].anchorHealed, true, 'the stamp succeeded');
        assert.contains(result.duplicates[0].anchorCommentError, 'no issue-comment bridge');
    });

    test('the reason line falls back to the key when the dup title does not parse', function() {
        var h = ioOf({ 'tb:gh-123': [{ number: 5, title: 'hand-made unrelated title' }] });
        reaction.fileIssues([strike('gh-123', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.equal(h.calls.comments.length, 1, 'the comment still posts');
        assert.contains(h.calls.comments[0].body, '#5');
        assert.contains(h.calls.comments[0].body, 'gh-123', 'the key names the strike');
        assert.notContains(h.calls.comments[0].body, 'undefined');
    });

    test('dryRun performs ZERO io calls — no probe, no stamp, no comment (unchanged)', function() {
        var h = ioOf({});
        var result = reaction.fileIssues([strike('gh-154', 'P1', 'dev')],
            cfgOf({ dryRun: true }), h.io, NOW);
        assert.equal(result.planned.length, 1);
        assert.deepEqual(h.calls.searches, []);
        assert.deepEqual(h.calls.labelProbes, []);
        assert.deepEqual(h.calls.anchors, []);
        assert.deepEqual(h.calls.comments, []);
        assert.deepEqual(h.calls.creates, []);
    });

    test('a THROWING label probe stamps WITHOUT commenting (label state unknown)', function() {
        var capturedErrors = [];
        var origError = console.error;
        console.error = function () {
            capturedErrors.push(Array.prototype.slice.call(arguments).join(' '));
        };
        var h = ioOf({});
        h.io.fetchAnchorLabels = function () {
            h.calls.labelProbes.push(154);
            throw new Error('acme probe down');
        };
        var result;
        try {
            result = reaction.fileIssues([strike('gh-154', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        } finally {
            console.error = origError;
        }
        assert.equal(result.filed.length, 1);
        assert.deepEqual(h.calls.labelProbes, [154], 'the probe ran');
        assert.deepEqual(h.calls.anchors, [{ number: 154, labels: ['agent:skip', 'needs-human'] }],
            'the idempotent stamp still lands (fail open — full human target set)');
        assert.deepEqual(h.calls.comments, [], 'NO comment while the label state is unknown');
        assert.equal(result.filed[0].anchorLabeled, true);
        assert.equal(result.filed[0].anchorCommentError, null);
        assert.ok(capturedErrors.length > 0, 'the probe failure is LOUD');
        assert.contains(capturedErrors.join('\n'), 'anchor label probe failed');
    });

    test('an io WITHOUT the new bridges still stamps (older adapter shape)', function() {
        var h = ioOf({}, null, { fetchAnchorLabels: undefined, commentAnchor: undefined });
        var result = reaction.fileIssues([strike('gh-154', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 1);
        assert.deepEqual(h.calls.anchors, [{ number: 154, labels: ['agent:skip', 'needs-human'] }],
            'an absent probe bridge reads as unlabeled — the human target set stamps');
        assert.deepEqual(h.calls.comments, []);
        assert.equal(result.filed[0].anchorCommentError, null,
            'an absent comment bridge is a no-op, not an error');
    });

    test('io-shape guard variants stay non-fatal (junk probe, null comment, no label bridge)', function() {
        // a NON-ARRAY probe result reads as unlabeled: stamp + comment proceed
        var h1 = ioOf({}, null, { fetchAnchorLabels: function () { return 'garbage'; } });
        var r1 = reaction.fileIssues([strike('gh-154', 'P1', 'dev')], cfgOf({}), h1.io, NOW);
        assert.deepEqual(h1.calls.anchors, [{ number: 154, labels: ['agent:skip', 'needs-human'] }]);
        assert.equal(h1.calls.comments.length, 1);
        assert.equal(r1.filed[0].anchorAlreadyLabeled, false);
        // a comment bridge returning null (no via/error shape) is a success
        var h2 = ioOf({});
        h2.io.commentAnchor = function (cfg, n, body) {
            h2.calls.comments.push({ number: n, body: body });
            return null;
        };
        var r2 = reaction.fileIssues([strike('gh-154', 'P1', 'dev')], cfgOf({}), h2.io, NOW);
        assert.equal(r2.filed[0].anchorCommentError, null);
        assert.deepEqual(h2.calls.comments.length, 1);
        // an io without labelAnchor: the guard skips the call, the routine succeeds
        var h3 = ioOf({}, null, { labelAnchor: undefined });
        var r3 = reaction.fileIssues([strike('gh-154', 'P1', 'dev')], cfgOf({}), h3.io, NOW);
        assert.equal(r3.filed.length, 1);
        assert.deepEqual(h3.calls.anchors, [], 'no labelAnchor bridge → no stamp call');
        assert.equal(r3.filed[0].anchorLabeled, true);
        assert.equal(h3.calls.comments.length, 1);
    });

    test('labelAnchor:false + garbage key still resolves anchorNumber null (note recorded)', function() {
        var h = ioOf({});
        var result = reaction.fileIssues([strike('weird-9', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 1);
        assert.equal(result.filed[0].anchorNumber, null);
        assert.equal(result.filed[0].anchorLabeled, false);
        assert.contains(result.filed[0].anchorNote, 'no gh-N/pr-N anchor');
        assert.deepEqual(h.calls.labelProbes, [], 'no probe for an unresolvable anchor');
        assert.deepEqual(h.calls.comments, []);
    });
});

// ── defender v2 — decision-based fixability classes + ensure-target-set ─────

suite('tokenBurnReaction — fixability classes (defender v2)', function() {

    test('classifier maps the predicates: green-no-artifact human, red separable', function() {
        var f = reaction.fixabilityForStrike;
        var cfg = cfgOf({});
        assert.equal(f(cfg, { predicate: 'P1' }).klass, 'human');
        assert.equal(f(cfg, { predicate: 'P2' }).klass, 'human');
        assert.equal(f(cfg, { predicate: 'P3' }).klass, 'human');
        assert.equal(f(cfg, { predicate: 'P5' }).klass, 'separable');
        assert.equal(f(cfg, { predicate: 'P6' }).klass, 'separable');
        assert.equal(f(cfg, { predicate: 'P4a' }).klass, 'human',
            'spec-silent predicates default to the conservative human class');
        assert.equal(f(cfg, { predicate: 'P4b' }).klass, 'human');
        assert.equal(f(cfg, { predicate: 'P9' }).klass, 'human', 'unknown predicates too');
        assert.contains(f(cfg, { predicate: 'P1' }).reason, 'P1',
            'the reason names the deciding predicate');
    });

    test('classifier quota refinement: RED failure text matching the signatures → human', function() {
        var f = reaction.fixabilityForStrike;
        assert.equal(f(cfgOf({}), { predicate: 'P6',
            failureText: 'HTTP 429 quota exceeded for org' }).klass, 'human');
        assert.equal(f(cfgOf({}), { predicate: 'P5', runs: [
            { conclusion: 'failure', failureMessage: '401 Unauthorized' }] }).klass, 'human',
            'run-level failure fields refine too');
        assert.equal(f(cfgOf({}), { predicate: 'P6',
            failureText: 'TypeError: cannot read property x of undefined' }).klass,
            'separable', 'a plain defect stays separable');
        assert.equal(f(cfgOf({}), { predicate: 'P6' }).klass, 'separable',
            'no failure text → predicate-level mapping only (the shipped row contract)');
        assert.equal(f(cfgOf({ fixability: { quotaPatterns: ['billing'] } }),
            { predicate: 'P6', failureText: 'HTTP 429 quota exceeded' }).klass, 'separable',
            'a configured pattern list REPLACES the default signatures');
        assert.equal(f(cfgOf({ fixability: { quotaPatterns: ['billing'] } }),
            { predicate: 'P6', failureText: 'billing lapsed' }).klass, 'human');
    });

    test('classifier config overrides win over the mapping', function() {
        var f = reaction.fixabilityForStrike;
        assert.equal(f(cfgOf({ fixability: { forceHuman: ['P6'] } }),
            { predicate: 'P6' }).klass, 'human', 'forceHuman flips P6');
        assert.equal(f(cfgOf({ fixability: { forceSeparable: ['P2'] } }),
            { predicate: 'P2' }).klass, 'separable', 'forceSeparable flips P2');
        var both = f(cfgOf({ fixability: { forceHuman: ['P5'], forceSeparable: ['P5'] } }),
            { predicate: 'P5' });
        assert.equal(both.klass, 'human', 'forceHuman wins when a predicate sits in both');
        assert.contains(both.reason, 'forceHuman');
    });

    test('P6 strike → separable: anchor gets agent:skip ONLY, issue has NO needs-human', function() {
        var h = ioOf({});
        var result = reaction.fileIssues([strike('gh-771', 'P6', 'dev',
            { missingPostconditions: [] })], cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 1, 'no open wf: issue → the reaction files');
        assert.deepEqual(h.calls.creates[0].labels,
            ['token-burn', 'agent:skip', 'tb:gh-771'],
            'the reaction issue files WITHOUT needs-human (observer queue)');
        assert.deepEqual(h.calls.anchors, [{ number: 771, labels: ['agent:skip'] }],
            'the anchor target is agent:skip ONLY (needs-human NOT in the call)');
        var body = h.calls.comments[0].body;
        assert.equal(h.calls.comments.length, 1);
        assert.contains(body, 'separately fixable — health observer queue',
            'the callout names the ACTUAL set and the class');
        assert.notContains(body, 'needs-human');
        assert.contains(body, '#42', 'the reaction-issue link');
        assert.contains(body, 'resumes the factory legs', 'the resume instruction');
        assert.notContains(body, '@', 'no @mentions');
        var filed = result.filed[0];
        assert.equal(filed.fixability.klass, 'separable', 'the verdict carries the class');
        assert.contains(filed.fixability.reason, 'P6');
        assert.deepEqual(filed.anchorLabels, ['agent:skip'],
            'the verdict names what the tick ensured');
        assert.equal(filed.anchorAlreadyLabeled, false);
        assert.equal(filed.anchorNote, null);
    });

    test('P2 strike → human: anchor gets BOTH labels, issue carries needs-human, ' +
        'comment names the human triage', function() {
        var h = ioOf({});
        var result = reaction.fileIssues([strike('gh-154', 'P2', 'review')], cfgOf({}), h.io, NOW);
        assert.deepEqual(h.calls.creates[0].labels,
            ['token-burn', 'needs-human', 'agent:skip', 'tb:gh-154']);
        assert.deepEqual(h.calls.anchors, [{ number: 154, labels: ['agent:skip', 'needs-human'] }],
            'the human target set stamps in ONE call');
        assert.contains(h.calls.comments[0].body,
            '**agent:skip + needs-human** stamped by the token-burn defender ' +
            '(human triage required)');
        var filed = result.filed[0];
        assert.equal(filed.fixability.klass, 'human');
        assert.deepEqual(filed.anchorLabels, ['agent:skip', 'needs-human']);
    });

    test('forceHuman flips a P6 family to the human label set', function() {
        var h = ioOf({});
        var cfg = cfgOf({ fixability: { forceHuman: ['P6'] } });
        var result = reaction.fileIssues([strike('gh-772', 'P6', 'dev',
            { missingPostconditions: [] })], cfg, h.io, NOW);
        assert.deepEqual(h.calls.creates[0].labels,
            ['token-burn', 'needs-human', 'agent:skip', 'tb:gh-772']);
        assert.deepEqual(h.calls.anchors,
            [{ number: 772, labels: ['agent:skip', 'needs-human'] }]);
        assert.contains(h.calls.comments[0].body, 'human triage required');
        assert.contains(result.filed[0].fixability.reason, 'forceHuman');
    });

    test('forceSeparable flips a P2 family to the separable label set', function() {
        var h = ioOf({});
        var cfg = cfgOf({ fixability: { forceSeparable: ['P2'] } });
        var result = reaction.fileIssues([strike('pr-88', 'P2', 'review')], cfg, h.io, NOW);
        assert.deepEqual(h.calls.creates[0].labels,
            ['token-burn', 'agent:skip', 'tb:pr-88'],
            'the forced-separable reaction files WITHOUT needs-human');
        assert.deepEqual(h.calls.anchors, [{ number: 88, labels: ['agent:skip'] }],
            'pr-N parity: the PR itself gets agent:skip ONLY');
        assert.equal(result.filed[0].fixability.klass, 'separable');
        assert.deepEqual(result.filed[0].anchorLabels, ['agent:skip']);
    });

    test('quota-bearing failure text refines a RED family to human (wired, synthetic)', function() {
        var h = ioOf({});
        var result = reaction.fileIssues([strike('gh-773', 'P6', 'dev',
            { missingPostconditions: [], failureText: 'HTTP 429 quota exceeded' })],
            cfgOf({}), h.io, NOW);
        assert.deepEqual(h.calls.creates[0].labels,
            ['token-burn', 'needs-human', 'agent:skip', 'tb:gh-773'],
            'the quota signature flips the class');
        assert.deepEqual(h.calls.anchors,
            [{ number: 773, labels: ['agent:skip', 'needs-human'] }]);
        assert.equal(result.filed[0].fixability.klass, 'human');
        assert.contains(result.filed[0].fixability.reason, 'quota');
    });

    test('a separable anchor carrying needs-human is NEVER subtracted from', function() {
        var h = ioOf({}, null, null, { 774: ['agent:skip', 'needs-human'] });
        var result = reaction.fileIssues([strike('gh-774', 'P6', 'dev',
            { missingPostconditions: [] })], cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 1);
        assert.deepEqual(h.calls.anchors, [],
            'target = [agent:skip] ⊆ present → NO call, the needs-human stays');
        assert.deepEqual(h.calls.comments, [], 'no comment either');
        assert.equal(result.filed[0].anchorAlreadyLabeled, true);
        assert.deepEqual(result.filed[0].anchorLabels, []);
        assert.contains(result.filed[0].anchorNote, 'already labeled');
        assert.equal(result.filed[0].anchorHealed, false);
    });

    test('the duplicate path heals a separable burn with agent:skip ONLY', function() {
        var h = ioOf({ 'tb:gh-775': [{ number: 5,
            title: '[token-burn] gh-775 dev: red run after heavy spend (needs-human)' }] },
            null, null, {});
        var result = reaction.fileIssues([strike('gh-775', 'P6', 'dev',
            { missingPostconditions: [] })], cfgOf({}), h.io, NOW);
        assert.equal(result.duplicates.length, 1, 'the standing burn dedups');
        assert.deepEqual(h.calls.anchors, [{ number: 775, labels: ['agent:skip'] }],
            'the dup heal stamps the separable target');
        assert.equal(h.calls.comments.length, 1, 'fresh separable stamp → ONE comment');
        assert.contains(h.calls.comments[0].body, 'health observer queue');
        var dup = result.duplicates[0];
        assert.equal(dup.fixability.klass, 'separable', 'the dup record carries the verdict');
        assert.deepEqual(dup.anchorLabels, ['agent:skip']);
        assert.equal(dup.anchorHealed, true);
    });

    test('a mixed-class family takes the PRIMARY strike\'s class (P1 over P6)', function() {
        var h = ioOf({});
        var result = reaction.fileIssues(
            [strike('gh-776', 'P6', 'dev', { missingPostconditions: [] }),
             strike('gh-776', 'P1', 'review')], cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 1);
        assert.deepEqual(h.calls.creates[0].labels,
            ['token-burn', 'needs-human', 'agent:skip', 'tb:gh-776'],
            'the title\'s predicate (P1, human) drives the family\'s labels');
        assert.deepEqual(h.calls.anchors,
            [{ number: 776, labels: ['agent:skip', 'needs-human'] }]);
        assert.equal(result.filed[0].fixability.klass, 'human');
    });

    test('drift-heal on a filing (non-dup) stamp: human anchor with only agent:skip', function() {
        var h = ioOf({}, null, null, { 154: ['agent:skip'] });
        var result = reaction.fileIssues([strike('gh-154', 'P2', 'review')], cfgOf({}), h.io, NOW);
        assert.equal(result.filed.length, 1);
        assert.deepEqual(h.calls.anchors, [{ number: 154, labels: ['needs-human'] }],
            'only the missing needs-human is added');
        assert.deepEqual(h.calls.comments, [], 'quiet — no comment');
        assert.equal(result.filed[0].anchorAlreadyLabeled, true);
        assert.equal(result.filed[0].anchorHealed, false);
        assert.deepEqual(result.filed[0].anchorLabels, ['needs-human']);
        assert.contains(result.filed[0].anchorNote, 'needs-human drift-healed');
    });

    test('dryRun keeps the decision-based labels in the plan and touches no surface', function() {
        var h = ioOf({});
        var result = reaction.fileIssues([strike('gh-777', 'P6', 'dev',
            { missingPostconditions: [] })], cfgOf({ dryRun: true }), h.io, NOW);
        assert.equal(result.planned.length, 1);
        assert.deepEqual(result.planned[0].labels, ['token-burn', 'agent:skip', 'tb:gh-777'],
            'the plan mirrors the separable decision');
        assert.deepEqual(h.calls.searches, []);
        assert.deepEqual(h.calls.labelProbes, []);
        assert.deepEqual(h.calls.anchors, []);
        assert.deepEqual(h.calls.comments, []);
        assert.deepEqual(h.calls.creates, []);
    });
});

// ── closed-issue epoch mute: revival body + close-first resume protocol ─────

suite('tokenBurnReaction — revival linkage + close-first stamp comment (2026-12-08)', function() {

    test('(b) a revived entity\'s NEW issue body carries the Follows-up linkage line', function() {
        var h = ioOf({});
        var cfg = cfgOf({ epochSources: { 'gh-123': { issue: 42, closedAt: '2026-11-30T09:15:00.000Z' } } });
        reaction.fileIssues([strike('gh-123', 'P1', 'dev')], cfg, h.io, NOW);
        assert.equal(h.calls.creates.length, 1, 'a NEW issue files (the closed one never dedups)');
        assert.contains(h.calls.creates[0].body,
            'Follows up #42 (closed at 2026-11-30T09:15:00.000Z)',
            'the ci_analyst-precedent linkage line');
    });

    test('no epoch source → no linkage line (pre-feature body shape)', function() {
        var body = reaction.buildBody([strike('gh-123', 'P1', 'dev')], cfgOf({}));
        assert.notContains(body, 'Follows up');
        var bodyOther = reaction.buildBody([strike('gh-123', 'P1', 'dev')],
            cfgOf({ epochSources: { 'gh-200': { issue: 7, closedAt: '2026-11-30T09:15:00.000Z' } } }));
        assert.notContains(bodyOther, 'Follows up');
    });

    test('(h) the fresh-stamp comment carries the close-first two-step instruction', function() {
        var h = ioOf({});
        reaction.fileIssues([strike('gh-154', 'P1', 'dev')], cfgOf({}), h.io, NOW);
        assert.equal(h.calls.comments.length, 1);
        var body = h.calls.comments[0].body;
        var closeAt = body.indexOf('close the reaction issue FIRST');
        var stripAt = body.indexOf('THEN remove the `agent:skip` label');
        assert.ok(closeAt !== -1, 'step 1: close the reaction issue FIRST');
        assert.ok(stripAt !== -1, 'step 2: THEN remove agent:skip');
        assert.ok(closeAt < stripAt, 'the close comes FIRST — no tick can re-stamp between the steps');
    });
});
