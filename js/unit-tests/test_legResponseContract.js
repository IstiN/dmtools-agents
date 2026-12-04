/**
 * Unit tests for js/common/legResponseContract.js — the stage-0 dev-leg
 * response contract (PR-body-source gate).
 *
 * Uses: loadModule(), makeRequire(), assert, test(), suite(), file_read().
 */

function loadLegResponseContract() {
    return loadModule('js/common/legResponseContract.js', makeRequire({}));
}

// A body comfortably over the default minimum (200 trimmed chars).
function validBody() {
    var line = '### What changed\n- Parser rewrite: the tokenizer now keeps the source offsets\n';
    var body = line;
    while (body.trim().length < 240) {
        body += '- Follow-up: covered by the unit suite added with this change.\n';
    }
    return body;
}

suite('legResponseContract.validateResponseForPr > absent/empty/whitespace', function () {

    test('undefined body rejects with the missing-or-empty reason', function () {
        var mod = loadLegResponseContract();
        var result = mod.validateResponseForPr(undefined, {});
        assert.equal(result.ok, false);
        assert.equal(result.reason, 'response.md missing or empty');
        assert.equal(result.stats.chars, 0);
    });

    test('null body rejects with the missing-or-empty reason', function () {
        var mod = loadLegResponseContract();
        var result = mod.validateResponseForPr(null, {});
        assert.equal(result.ok, false);
        assert.equal(result.reason, 'response.md missing or empty');
    });

    test('empty string body rejects', function () {
        var mod = loadLegResponseContract();
        var result = mod.validateResponseForPr('', {});
        assert.equal(result.ok, false);
        assert.equal(result.reason, 'response.md missing or empty');
    });

    test('whitespace-only body rejects (spaces, newlines, tabs)', function () {
        var mod = loadLegResponseContract();
        ['   ', '\n\n', ' \t \n '].forEach(function (blank) {
            var result = mod.validateResponseForPr(blank, {});
            assert.equal(result.ok, false, 'blank variant must reject: ' + JSON.stringify(blank));
            assert.equal(result.reason, 'response.md missing or empty');
            assert.equal(result.stats.chars, 0);
        });
    });

});

suite('legResponseContract.validateResponseForPr > minimum length boundary', function () {

    test('a body below the default minimum (200) rejects', function () {
        var mod = loadLegResponseContract();
        var result = mod.validateResponseForPr('### What changed\n- short fix\n', {});
        assert.equal(result.ok, false);
        assert.equal(result.reason, 'response below minimum length');
        assert.equal(result.stats.chars, result.stats.chars > 0 ? result.stats.chars : 0);
        assert.ok(result.stats.chars < 200, 'stats.chars reflects the trimmed body size');
    });

    test('exactly minBodyChars trimmed chars passes', function () {
        var mod = loadLegResponseContract();
        var body = new Array(201).join('x'); // 200 chars
        assert.equal(body.length, 200);
        var result = mod.validateResponseForPr(body, { minBodyChars: 200 });
        assert.equal(result.ok, true);
        assert.equal(result.stats.chars, 200);
    });

    test('one char below minBodyChars rejects', function () {
        var mod = loadLegResponseContract();
        var body = new Array(200).join('x'); // 199 chars
        var result = mod.validateResponseForPr(body, { minBodyChars: 200 });
        assert.equal(result.ok, false);
        assert.equal(result.reason, 'response below minimum length');
        assert.equal(result.stats.chars, 199);
    });

    test('surrounding whitespace counts via the trimmed body', function () {
        var mod = loadLegResponseContract();
        var core = new Array(201).join('y'); // 200 chars
        var result = mod.validateResponseForPr('  \n' + core + '\n  ', { minBodyChars: 200 });
        assert.equal(result.ok, true);
        assert.equal(result.stats.chars, 200);
    });

    test('a custom minBodyChars knob moves the boundary', function () {
        var mod = loadLegResponseContract();
        assert.equal(mod.validateResponseForPr('12345', { minBodyChars: 5 }).ok, true);
        assert.equal(mod.validateResponseForPr('1234', { minBodyChars: 5 }).ok, false);
    });

});

suite('legResponseContract.validateResponseForPr > default placeholder body', function () {

    test('the pullRequest.js defaultBody text rejects', function () {
        var mod = loadLegResponseContract();
        var result = mod.validateResponseForPr('Development changes.', { minBodyChars: 0 });
        assert.equal(result.ok, false);
        assert.equal(result.reason, 'default placeholder body');
        assert.equal(result.stats.chars, 20);
    });

    test('the placeholder surrounded by whitespace still rejects', function () {
        var mod = loadLegResponseContract();
        var result = mod.validateResponseForPr('\n  Development changes.  \n', { minBodyChars: 0 });
        assert.equal(result.ok, false);
        assert.equal(result.reason, 'default placeholder body');
    });

    test('at the default knob the placeholder rejects via minimum length first', function () {
        var mod = loadLegResponseContract();
        var result = mod.validateResponseForPr('Development changes.', {});
        assert.equal(result.ok, false);
        assert.ok(result.reason === 'response below minimum length' || result.reason === 'default placeholder body',
            'the placeholder must never validate as ok, got: ' + result.reason);
    });

    test('a body merely CONTAINING the placeholder text is not a placeholder', function () {
        var mod = loadLegResponseContract();
        var body = validBody() + '\nDevelopment changes.\n';
        var result = mod.validateResponseForPr(body, {});
        assert.equal(result.ok, true);
    });

});

suite('legResponseContract.validateResponseForPr > valid bodies', function () {

    test('a real summary over the default minimum passes with stats', function () {
        var mod = loadLegResponseContract();
        var body = validBody();
        var result = mod.validateResponseForPr(body, {});
        assert.equal(result.ok, true);
        assert.equal(result.reason, '');
        assert.equal(result.stats.chars, body.trim().length);
    });

    test('the result is JSON-safe', function () {
        var mod = loadLegResponseContract();
        var round = JSON.parse(JSON.stringify(mod.validateResponseForPr(validBody(), {})));
        assert.equal(round.ok, true);
        assert.equal(round.stats.chars > 0, true);
        var rejected = JSON.parse(JSON.stringify(mod.validateResponseForPr('', {})));
        assert.equal(rejected.ok, false);
        assert.equal(rejected.reason, 'response.md missing or empty');
    });

});

suite('legResponseContract.contractSettingsOf > knob defaults + tolerance', function () {

    test('no knob → shadow / 200', function () {
        var mod = loadLegResponseContract();
        assert.deepEqual(mod.contractSettingsOf({}), { mode: 'shadow', minBodyChars: 200 });
    });

    test('missing customParams → shadow / 200', function () {
        var mod = loadLegResponseContract();
        assert.deepEqual(mod.contractSettingsOf(undefined), { mode: 'shadow', minBodyChars: 200 });
        assert.deepEqual(mod.contractSettingsOf(null), { mode: 'shadow', minBodyChars: 200 });
    });

    test('an explicit knob is respected', function () {
        var mod = loadLegResponseContract();
        assert.deepEqual(
            mod.contractSettingsOf({ legResponseContract: { mode: 'enforce', minBodyChars: 50 } }),
            { mode: 'enforce', minBodyChars: 50 });
    });

    test('a partial knob only overrides what it carries', function () {
        var mod = loadLegResponseContract();
        assert.deepEqual(
            mod.contractSettingsOf({ legResponseContract: { mode: 'enforce' } }),
            { mode: 'enforce', minBodyChars: 200 });
        assert.deepEqual(
            mod.contractSettingsOf({ legResponseContract: { minBodyChars: 10 } }),
            { mode: 'shadow', minBodyChars: 10 });
    });

    test('a broken knob degrades to the safe defaults', function () {
        var mod = loadLegResponseContract();
        assert.deepEqual(mod.contractSettingsOf({ legResponseContract: 'enforce' }),
            { mode: 'shadow', minBodyChars: 200 });
        assert.deepEqual(mod.contractSettingsOf({ legResponseContract: { mode: 7, minBodyChars: -3 } }),
            { mode: 'shadow', minBodyChars: 200 });
        assert.deepEqual(mod.contractSettingsOf({ legResponseContract: { minBodyChars: NaN } }),
            { mode: 'shadow', minBodyChars: 200 });
    });

});

suite('legResponseDecision > shadow vs enforce', function () {

    test('enforce mode turns a rejection into a failing decision', function () {
        var mod = loadLegResponseContract();
        var decision = mod.legResponseDecision('too short', { legResponseContract: { mode: 'enforce' } });
        assert.equal(decision.ok, false);
        assert.equal(decision.enforce, true);
        assert.equal(decision.shadow, false);
        assert.equal(decision.mode, 'enforce');
        assert.equal(decision.reason, 'response below minimum length');
    });

    test('shadow mode (default) turns a rejection into a warn-only decision', function () {
        var mod = loadLegResponseContract();
        var decision = mod.legResponseDecision('too short', {});
        assert.equal(decision.ok, false);
        assert.equal(decision.enforce, false);
        assert.equal(decision.shadow, true);
        assert.equal(decision.mode, 'shadow');
    });

    test('an unknown mode is warn-only, never enforce', function () {
        var mod = loadLegResponseContract();
        ['off', 'disabled', '', 'ENFORCE'].forEach(function (mode) {
            var decision = mod.legResponseDecision('', { legResponseContract: { mode: mode } });
            assert.equal(decision.enforce, false, 'mode ' + JSON.stringify(mode) + ' must not enforce');
            assert.equal(decision.shadow, true);
        });
    });

    test('a valid body is ok in BOTH modes (no enforce, no shadow)', function () {
        var mod = loadLegResponseContract();
        [{}, { legResponseContract: { mode: 'enforce' } }].forEach(function (customParams) {
            var decision = mod.legResponseDecision(validBody(), customParams);
            assert.equal(decision.ok, true);
            assert.equal(decision.enforce, false);
            assert.equal(decision.shadow, false);
        });
    });

    test('the greppable markers never drift', function () {
        var mod = loadLegResponseContract();
        assert.equal(mod.REJECTED_MARKER, 'RESPONSE-CONTRACT-REJECTED:');
        assert.equal(mod.SHADOW_MARKER, 'RESPONSE-CONTRACT-SHADOW:');
    });

});

suite('legResponseContract > config wiring (both dev configs)', function () {

    test('story_development.json ships the knob at the safe default', function () {
        var config = JSON.parse(file_read({ path: 'story_development.json' }));
        var knob = config.params.customParams.legResponseContract;
        assert.deepEqual(knob, { mode: 'shadow', minBodyChars: 200 });
    });

    test('bug_development.json ships the knob at the safe default', function () {
        var config = JSON.parse(file_read({ path: 'bug_development.json' }));
        var knob = config.params.customParams.legResponseContract;
        assert.deepEqual(knob, { mode: 'shadow', minBodyChars: 200 });
    });

    test('the shipped knob is deepMerge-patchable per repo (mode-only override)', function () {
        var mod = loadLegResponseContract();
        var decision = mod.legResponseDecision('short', {
            legResponseContract: { mode: 'enforce' }
        });
        assert.equal(decision.enforce, true);
        assert.equal(decision.reason, 'response below minimum length');
    });

});

suite('legResponseContract > loader-map wiring', function () {

    test('the module resolves through the runner REAL_COMMON_MODULES map', function () {
        var mod = loadModule('js/common/legResponseContract.js', makeRequire({}));
        assert.equal(typeof mod.validateResponseForPr, 'function');
        assert.equal(typeof mod.legResponseDecision, 'function');
        assert.equal(typeof mod.contractSettingsOf, 'function');
    });

});

suite('legResponseContract.gateResponseForPr > dev post-action seam', function () {

    function fakeMarkup() {
        return {
            forTicket: function (key) {
                return {
                    h: function (lvl, t) { return '<h' + lvl + '>' + t + '</h' + lvl + '>'; },
                    bold: function (t) { return '**' + t + '**'; }
                };
            }
        };
    }

    test('a valid body returns null — no marker, no seams touched', function () {
        var mod = loadLegResponseContract();
        var seamsTouched = 0;
        var marker = mod.gateResponseForPr(validBody(), {}, {
            ticketKey: 'T-1',
            markup: fakeMarkup(),
            postComment: function () { seamsTouched++; }
        });
        assert.equal(marker, null);
        assert.equal(seamsTouched, 0);
    });

    test('shadow rejection returns the marker string and posts nothing', function () {
        var mod = loadLegResponseContract();
        var seamsTouched = 0;
        var marker = mod.gateResponseForPr('done.', {}, {
            ticketKey: 'T-2',
            markup: fakeMarkup(),
            postComment: function () { seamsTouched++; }
        });
        assert.equal(marker, 'RESPONSE-CONTRACT-SHADOW: response below minimum length');
        assert.equal(seamsTouched, 0);
    });

    test('enforce throws the marked error with the greppable message', function () {
        var mod = loadLegResponseContract();
        var caught = null;
        try {
            mod.gateResponseForPr('', { legResponseContract: { mode: 'enforce' } }, { ticketKey: 'T-3' });
        } catch (e) { caught = e; }
        assert.ok(caught, 'enforce must throw');
        assert.equal(caught.legResponseInvalid, true);
        assert.contains(caught.message, 'RESPONSE-CONTRACT-REJECTED: response.md missing or empty');
        assert.contains(caught.message, 'T-3');
    });

    test('enforce posts the rejection comment through the seams before throwing', function () {
        var mod = loadLegResponseContract();
        var posted = [];
        var caught = null;
        try {
            mod.gateResponseForPr('done.', { legResponseContract: { mode: 'enforce' } }, {
                ticketKey: 'T-4',
                markup: fakeMarkup(),
                postComment: function (body) { posted.push(body); }
            });
        } catch (e) { caught = e; }
        assert.ok(caught && caught.legResponseInvalid, 'the throw still fires');
        assert.equal(posted.length, 1, 'exactly one violation comment');
        assert.contains(posted[0], 'Dev-Leg Response Contract Violation');
        assert.contains(posted[0], 'RESPONSE-CONTRACT-REJECTED: response below minimum length');
    });

    test('a broken tracker seam does not mask the enforce throw', function () {
        var mod = loadLegResponseContract();
        var caught = null;
        try {
            mod.gateResponseForPr('done.', { legResponseContract: { mode: 'enforce' } }, {
                ticketKey: 'T-5',
                markup: fakeMarkup(),
                postComment: function () { throw new Error('tracker down'); }
            });
        } catch (e) { caught = e; }
        assert.ok(caught && caught.legResponseInvalid, 'the marked error must win over the seam failure');
    });

    test('rejectionCommentOf composes the markup body with the marker', function () {
        var mod = loadLegResponseContract();
        var body = mod.rejectionCommentOf(fakeMarkup(), 'T-6', 'default placeholder body');
        assert.contains(body, '<h3>');
        assert.contains(body, '**RESPONSE-CONTRACT-REJECTED: default placeholder body**');
        assert.contains(body, 'No pull request was created');
    });

});
