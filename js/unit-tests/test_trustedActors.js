/**
 * Unit tests for js/common/trustedActors.js (gh-1636).
 *
 * The ONE actor whitelist every human-triggered factory entry point keys
 * on (autopilot, po_accept/guestTransplant, manual ai_validating arms,
 * workflow assigned gates):
 *   - parseTrustedActorsValue: CSV and JSON-array spellings of one knob
 *     value; malformed JSON and JSON-empty fail CLOSED (trust nobody),
 *     never fail open (AC1/UT-1).
 *   - resolveTrustedActors: env (DMTOOLS_TRUSTED_ACTORS >
 *     FACTORY_TRUSTED_ACTORS) > jobParams/config > default [repoOwner].
 *   - isTrustedActor / isTrustedHumanActor: '@'/case normalization; the
 *     machineAuthor allowlist is NEVER a human voucher.
 *   - latestLabelArmEvent (AC2/UT-2): the timeline replay — the newest
 *     event among labeled/unlabeled decides; a re-label by another actor
 *     after an unlabeled is visible; no event / unlabeled-last refuses.
 *   - decideTrustedActorGate (AC5/UT-4): the workflow assigned-gate
 *     decision — untrusted actor proceeds NOWHERE (fail closed), with
 *     the ::notice:: text the workflows print.
 *
 * Pure functions, no tool globals — loadModule with makeRequire({}).
 */

var machineAuthor = loadModule('js/common/machineAuthor.js', makeRequire({}), {});
var mod = loadModule('js/common/trustedActors.js',
    makeRequire({ './machineAuthor.js': machineAuthor }), {});

suite('trustedActors: parseTrustedActorsValue (AC1/UT-1)', function () {

    test('CSV spelling parses, trims, strips @ and lowercases', function () {
        var r = mod.parseTrustedActorsValue('IstiN, alice, bob');
        assert.deepEqual(r.actors, ['istin', 'alice', 'bob']);
        assert.equal(r.error, null);
    });

    test('CSV with @ prefixes and stray whitespace normalizes', function () {
        var r = mod.parseTrustedActorsValue('  @IstiN ,@Alice  ,');
        assert.deepEqual(r.actors, ['istin', 'alice']);
        assert.equal(r.error, null);
    });

    test('JSON array spelling parses and normalizes', function () {
        var r = mod.parseTrustedActorsValue('["IstiN", "alice"]\n');
        assert.deepEqual(r.actors, ['istin', 'alice']);
        assert.equal(r.error, null);
    });

    test('a 2+ entry JSON array keeps every entry (R5 collection rule)', function () {
        var r = mod.parseTrustedActorsValue('["a","b","c"]');
        assert.deepEqual(r.actors, ['a', 'b', 'c']);
    });

    test('MALFORMED JSON (leading bracket, parse throws) fails CLOSED', function () {
        var r = mod.parseTrustedActorsValue('["IstiN, ');
        assert.deepEqual(r.actors, [], 'trust nobody, never fail open');
        assert.ok(r.error, 'a loud error is reported');
    });

    test('a JSON OBJECT value fails CLOSED too', function () {
        var r = mod.parseTrustedActorsValue('{"actors":["istin"]}');
        assert.deepEqual(r.actors, []);
        assert.ok(r.error);
    });

    test('a JSON EMPTY ARRAY fails CLOSED with an error (not the owner default)', function () {
        var r = mod.parseTrustedActorsValue('[]');
        assert.deepEqual(r.actors, []);
        assert.ok(r.error);
    });

    test('a JSON array with no string entries fails CLOSED', function () {
        var r = mod.parseTrustedActorsValue('[1, 2, null]');
        assert.deepEqual(r.actors, []);
        assert.ok(r.error);
    });

    test('a blank value reads UNSET (null actors, no error)', function () {
        assert.equal(mod.parseTrustedActorsValue(''), null);
        assert.equal(mod.parseTrustedActorsValue('   '), null);
        assert.equal(mod.parseTrustedActorsValue(null), null);
    });

    test('plain single login parses', function () {
        var r = mod.parseTrustedActorsValue('IstiN');
        assert.deepEqual(r.actors, ['istin']);
        assert.equal(r.error, null);
    });
});

suite('trustedActors: resolveTrustedActors precedence (AC1)', function () {

    test('DMTOOLS_TRUSTED_ACTORS wins over FACTORY_TRUSTED_ACTORS', function () {
        var r = mod.resolveTrustedActors({
            env: { DMTOOLS_TRUSTED_ACTORS: 'alice',
                   FACTORY_TRUSTED_ACTORS: 'bob' },
            owner: 'acme'
        });
        assert.deepEqual(r, ['alice']);
    });

    test('FACTORY_TRUSTED_ACTORS applies when the DMTOOLS spelling is unset', function () {
        var r = mod.resolveTrustedActors({
            env: { FACTORY_TRUSTED_ACTORS: 'bob, carol' },
            owner: 'acme'
        });
        assert.deepEqual(r, ['bob', 'carol']);
    });

    test('jobParams.trustedActors applies when no env knob is set', function () {
        var r = mod.resolveTrustedActors({
            env: {},
            jobParams: { trustedActors: 'dave' },
            owner: 'acme'
        });
        assert.deepEqual(r, ['dave']);
    });

    test('config.trustedActors (array or string) applies under jobParams', function () {
        var viaArray = mod.resolveTrustedActors({
            env: {}, config: { trustedActors: ['erin'] }, owner: 'acme'
        });
        assert.deepEqual(viaArray, ['erin']);
        var viaString = mod.resolveTrustedActors({
            env: {}, config: { trustedActors: 'erin, frank' }, owner: 'acme'
        });
        assert.deepEqual(viaString, ['erin', 'frank']);
    });

    test('jobParams wins over config', function () {
        var r = mod.resolveTrustedActors({
            env: {},
            jobParams: { trustedActors: 'jp' },
            config: { trustedActors: 'cfg' },
            owner: 'acme'
        });
        assert.deepEqual(r, ['jp']);
    });

    test('UNSET everywhere defaults to [repoOwner] (ONLY the owner is trusted)', function () {
        assert.deepEqual(mod.resolveTrustedActors({ env: {}, owner: 'Acme' }), ['acme']);
        assert.deepEqual(mod.resolveTrustedActors({ owner: 'acme' }), ['acme']);
        assert.deepEqual(mod.resolveTrustedActors({}), []);
    });

    test('MALFORMED env JSON fails closed to [] with a loud error', function () {
        var errors = [];
        var r = mod.resolveTrustedActors({
            env: { FACTORY_TRUSTED_ACTORS: '[oops' },
            owner: 'acme',
            error: function (msg) { errors.push(String(msg)); }
        });
        assert.deepEqual(r, [], 'trust NOBODY on malformed input');
        assert.equal(errors.length, 1, 'exactly one loud error');
        assert.ok(errors[0].indexOf('FACTORY_TRUSTED_ACTORS') !== -1, 'error names the knob');
    });

    test('JSON-empty env array fails closed to [] too', function () {
        var r = mod.resolveTrustedActors({
            env: { DMTOOLS_TRUSTED_ACTORS: '[]' }, owner: 'acme'
        });
        assert.deepEqual(r, []);
    });

    test('an envReader function is honored (deployment injection)', function () {
        var r = mod.resolveTrustedActors({
            envReader: function (name) {
                return name === 'FACTORY_TRUSTED_ACTORS' ? 'ginny' : null;
            },
            owner: 'acme'
        });
        assert.deepEqual(r, ['ginny']);
    });
});

suite('trustedActors: actor matching (AC1)', function () {

    test('isTrustedActor normalizes @ and case', function () {
        assert.equal(mod.isTrustedActor('@IstiN', ['istin']), true);
        assert.equal(mod.isTrustedActor('ALICE', ['alice']), true);
        assert.equal(mod.isTrustedActor('bob', ['ALICE']), false);
        assert.equal(mod.isTrustedActor('', ['alice']), false);
        assert.equal(mod.isTrustedActor(null, ['alice']), false);
        assert.equal(mod.isTrustedActor('alice', []), false);
    });

    test('isTrustedHumanActor: machineAuthor logins are NEVER a human voucher', function () {
        var trusted = ['ai-teammate', 'istin'];
        assert.equal(mod.isTrustedHumanActor('ai-teammate', trusted,
            'ai-teammate,github-actions[bot]'), false,
            'a machine login in the trusted list does not human-voucher');
        assert.equal(mod.isTrustedHumanActor('github-actions[bot]', trusted,
            'ai-teammate,github-actions[bot]'), false);
        assert.equal(mod.isTrustedHumanActor('istin', trusted,
            'ai-teammate,github-actions[bot]'), true);
        assert.equal(mod.isTrustedHumanActor('istin', ['someone-else'],
            ''), false, 'not on the list -> untrusted');
    });

    test('isTrustedHumanActor with an EMPTY trusted list refuses everyone', function () {
        assert.equal(mod.isTrustedHumanActor('istin', [], ''), false);
        assert.equal(mod.isTrustedHumanActor('istin', null, ''), false);
    });
});

suite('trustedActors: latestLabelArmEvent timeline replay (AC2/UT-2)', function () {

    function ev(name, label, login, at) {
        return { event: name, label: { name: label }, actor: { login: login }, created_at: at };
    }

    test('a plain labeled event resolves its actor', function () {
        var feed = [ev('labeled', 'autopilot', 'istin', '2026-01-01T00:00:00Z')];
        var arm = mod.latestLabelArmEvent(JSON.stringify(feed), ['autopilot']);
        assert.equal(arm.login, 'istin');
        assert.equal(arm.label, 'autopilot');
    });

    test('the NEWEST of 2+ label applications wins (R5 collection rule)', function () {
        var feed = [
            ev('labeled', 'autopilot', 'istin', '2026-01-01T00:00:00Z'),
            ev('unlabeled', 'autopilot', 'istin', '2026-01-02T00:00:00Z'),
            ev('labeled', 'autopilot', 'alice', '2026-01-03T00:00:00Z')
        ];
        var arm = mod.latestLabelArmEvent(JSON.stringify(feed), ['autopilot']);
        assert.equal(arm.login, 'alice', 'the re-label by the second actor is the arm event');
    });

    test('trusted -> unlabeled -> UNTRUSTED relabel surfaces the untrusted actor', function () {
        var feed = [
            ev('labeled', 'po_accept', 'owner1', '2026-01-01T00:00:00Z'),
            ev('unlabeled', 'po_accept', 'owner1', '2026-01-02T00:00:00Z'),
            ev('labeled', 'po_accept', 'stranger', '2026-01-03T00:00:00Z')
        ];
        var arm = mod.latestLabelArmEvent(JSON.stringify(feed), ['po_accept']);
        assert.equal(arm.login, 'stranger', 'the replay exposes the latest actor for the refusal');
    });

    test('an UNLABELED-last sequence reads NOT ARMED (null)', function () {
        var feed = [
            ev('labeled', 'autopilot', 'istin', '2026-01-01T00:00:00Z'),
            ev('unlabeled', 'autopilot', 'istin', '2026-01-02T00:00:00Z')
        ];
        assert.equal(mod.latestLabelArmEvent(JSON.stringify(feed), ['autopilot']), null);
    });

    test('other-label noise is ignored; alias labels are matched (2+ case)', function () {
        var feed = [
            ev('labeled', 'blocked', 'someone', '2026-01-01T00:00:00Z'),
            ev('labeled', 'po_accept', 'owner1', '2026-01-02T00:00:00Z'),
            ev('labeled', 'autopilot', 'istin', '2026-01-03T00:00:00Z')
        ];
        var arm = mod.latestLabelArmEvent(JSON.stringify(feed), ['po_accept', 'autopilot']);
        assert.equal(arm.login, 'istin', 'newest across ALL trigger aliases');
        assert.equal(arm.label, 'autopilot');
    });

    test('no usable feed refuses (fail closed)', function () {
        assert.equal(mod.latestLabelArmEvent('not json', ['autopilot']), null);
        assert.equal(mod.latestLabelArmEvent(null, ['autopilot']), null);
        assert.equal(mod.latestLabelArmEvent('[]', ['autopilot']), null);
        assert.equal(mod.latestLabelArmEvent(JSON.stringify([
            ev('labeled', 'other', 'x', '2026-01-01T00:00:00Z')
        ]), ['autopilot']), null);
    });

    test('a labeled event with no readable actor refuses', function () {
        var feed = [{ event: 'labeled', label: { name: 'autopilot' }, created_at: '2026-01-01' }];
        assert.equal(mod.latestLabelArmEvent(JSON.stringify(feed), ['autopilot']), null);
    });

    test('plain-string label spelling is accepted (guestTransplant parity)', function () {
        var feed = [{ event: 'labeled', label: 'po_accept', actor: { login: 'o' } }];
        var arm = mod.latestLabelArmEvent(feed, ['po_accept']);
        assert.equal(arm.login, 'o');
    });
});

suite('trustedActors: decideTrustedActorGate — the workflow assigned gate (AC5/UT-4)', function () {

    var TRUSTED = 'IstiN, alice';
    var MACHINE = 'ai-teammate,github-actions[bot]';

    test('a trusted actor assigning ai-teammate proceeds', function () {
        var d = mod.decideTrustedActorGate({
            eventName: 'issues', action: 'assigned', actor: 'IstiN',
            trustedActorsRaw: TRUSTED, machineIdentitiesRaw: MACHINE
        });
        assert.equal(d.proceed, true);
    });

    test('a MACHINE identity assigning proceeds (machineAuthor union)', function () {
        var d = mod.decideTrustedActorGate({
            eventName: 'issues', action: 'assigned', actor: 'ai-teammate',
            trustedActorsRaw: TRUSTED, machineIdentitiesRaw: MACHINE
        });
        assert.equal(d.proceed, true);
    });

    test('an UNTRUSTED actor is refused with the notice text, fail closed', function () {
        var d = mod.decideTrustedActorGate({
            eventName: 'issues', action: 'assigned', actor: 'mallory',
            trustedActorsRaw: TRUSTED, machineIdentitiesRaw: MACHINE
        });
        assert.equal(d.proceed, false);
        assert.ok(String(d.notice).indexOf('untrusted actor') !== -1);
    });

    test('a missing actor on the assigned path refuses (fail closed)', function () {
        var d = mod.decideTrustedActorGate({
            eventName: 'issues', action: 'assigned', actor: '',
            trustedActorsRaw: TRUSTED, machineIdentitiesRaw: MACHINE
        });
        assert.equal(d.proceed, false);
    });

    test('MALFORMED trusted-actors value refuses even a trusted-named actor', function () {
        var d = mod.decideTrustedActorGate({
            eventName: 'issues', action: 'assigned', actor: 'IstiN',
            trustedActorsRaw: '[broken', machineIdentitiesRaw: MACHINE
        });
        assert.equal(d.proceed, false, 'fail closed: nobody is trusted on malformed config');
    });

    test('UNSET trusted actors value falls back to [repoOwner]', function () {
        var d = mod.decideTrustedActorGate({
            eventName: 'issues', action: 'assigned', actor: 'owner1',
            owner: 'owner1', trustedActorsRaw: '', machineIdentitiesRaw: MACHINE
        });
        assert.equal(d.proceed, true, 'the repo owner is the default trusted actor');
        var d2 = mod.decideTrustedActorGate({
            eventName: 'issues', action: 'assigned', actor: 'stranger',
            owner: 'owner1', trustedActorsRaw: '', machineIdentitiesRaw: MACHINE
        });
        assert.equal(d2.proceed, false);
    });

    test('non-assigned events are not gated (dispatch / labeled stay governed elsewhere)', function () {
        assert.equal(mod.decideTrustedActorGate({
            eventName: 'workflow_dispatch', action: null, actor: 'anyone',
            trustedActorsRaw: TRUSTED, machineIdentitiesRaw: MACHINE
        }).proceed, true);
        assert.equal(mod.decideTrustedActorGate({
            eventName: 'issues', action: 'labeled', actor: 'anyone',
            trustedActorsRaw: TRUSTED, machineIdentitiesRaw: MACHINE
        }).proceed, true);
    });
});

suite('trustedActors: resolveConfiguredTrustedActors (legacy-path gate, gh-1636)', function () {

    test('NOTHING configured → null (the legacy any-human path stays)', function () {
        assert.equal(mod.resolveConfiguredTrustedActors({ env: {}, owner: 'acme' }), null,
            'no owner default here — legacy gates keep their behavior when unconfigured');
        assert.equal(mod.resolveConfiguredTrustedActors({}), null);
        assert.equal(mod.resolveConfiguredTrustedActors(null), null);
    });

    test('env configured → the parsed list (even empty = fail closed)', function () {
        assert.deepEqual(mod.resolveConfiguredTrustedActors({
            env: { FACTORY_TRUSTED_ACTORS: 'alice' } }), ['alice']);
        assert.deepEqual(mod.resolveConfiguredTrustedActors({
            env: { DMTOOLS_TRUSTED_ACTORS: '[]' } }), [],
            'a set-but-empty JSON array is a hard fail-closed []');
    });

    test('jobParams/config knobs apply when env is unset', function () {
        assert.deepEqual(mod.resolveConfiguredTrustedActors({
            env: {}, jobParams: { trustedActors: 'dave' } }), ['dave']);
        assert.deepEqual(mod.resolveConfiguredTrustedActors({
            env: {}, config: { trustedActors: ['erin'] } }), ['erin']);
    });

    test('a MALFORMED knob fails closed to [] with a loud error', function () {
        var errors = [];
        var r = mod.resolveConfiguredTrustedActors({
            env: { FACTORY_TRUSTED_ACTORS: '[oops' },
            error: function (m) { errors.push(String(m)); }
        });
        assert.deepEqual(r, []);
        assert.equal(errors.length, 1);
    });
});
