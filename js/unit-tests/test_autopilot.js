/**
 * Unit tests for js/common/autopilot.js (gh-1636).
 *
 * The same-repo `autopilot` takeover — the pure half of the
 * `enroll_autopilot_pr` localAction:
 *   - resolveAutopilotConfig: the knob is INERT unless the project
 *     configures smAutopilot (the REG-guest113 inert-by-default
 *     doctrine carried over from smGuestTransplant).
 *   - autopilotMarkerComment / parseAutopilotMarker: the machine marker
 *     `<!-- dmtools-autopilot: {...} -->` — machineAuthor-authenticated
 *     (a payload field on the PR's own thread proves nothing; the
 *     COMMENT AUTHOR does), newest wins, fail closed.
 *   - autopilotEnrollSequence: the decision core — skip (closed / no
 *     label / no machine identity), refuse (machine / unverified /
 *     untrusted arm actor; a refusal WITH an existing enrollment
 *     DISenrolls the PR), noop (already enrolled), enroll (marker
 *     comment + assignee).
 *   - buildAddAssigneeCommand: the only write transport — byte-pinned.
 *
 * R5 discipline: every collection path carries a 2+ item case.
 */

var machineAuthor = loadModule('js/common/machineAuthor.js', makeRequire({}), {});
var trustedActors = loadModule('js/common/trustedActors.js',
    makeRequire({ './machineAuthor.js': machineAuthor }), {});
var mod = loadModule('js/common/autopilot.js',
    makeRequire({ './machineAuthor.js': machineAuthor, './trustedActors.js': trustedActors }), {});

var ML = ['ai-teammate[bot]'];

function mComment(login, body) {
    return { body: body, user: { login: login } };
}

function baseCfg(overrides) {
    var cfg = mod.resolveAutopilotConfig({}, { smAutopilot: {} });
    if (overrides) {
        for (var k in overrides) cfg[k] = overrides[k];
    }
    return cfg;
}

function baseSource(overrides) {
    var s = {
        prNumber: 42,
        title: 'My WIP feature',
        author: 'IstiN',
        labels: ['autopilot'],
        state: 'OPEN'
    };
    if (overrides) {
        for (var k in overrides) s[k] = overrides[k];
    }
    return s;
}

function baseInput(overrides) {
    var input = {
        cfg: baseCfg(),
        source: baseSource(),
        armEvent: { login: 'IstiN', createdAt: '2026-01-01T00:00:00Z', label: 'autopilot' },
        trustedActors: ['istin'],
        machineLogins: ML,
        assignee: 'ai-teammate',
        marker: null
    };
    if (overrides) {
        for (var k in overrides) input[k] = overrides[k];
    }
    return input;
}

function stepsOf(op, seq) {
    var out = [];
    (seq.steps || []).forEach(function (s) { if (s.op === op) out.push(s); });
    return out;
}

suite('autopilot: config resolution (inert by default)', function () {

    test('no smAutopilot section — the knob resolves to null (rule inert)', function () {
        assert.equal(mod.resolveAutopilotConfig({}, {}), null);
        assert.equal(mod.resolveAutopilotConfig({}, null), null);
        assert.equal(mod.resolveAutopilotConfig(null, null), null);
    });

    test('explicit enabled:false keeps the lane inert', function () {
        assert.equal(mod.resolveAutopilotConfig(
            {}, { smAutopilot: { enabled: false } }), null);
    });

    test('a configured section normalizes with the shipped defaults', function () {
        var cfg = mod.resolveAutopilotConfig({}, { smAutopilot: {} });
        assert.notEqual(cfg, null);
        assert.equal(cfg.label, 'autopilot', 'shipped label default');
    });

    test('the label renames per project', function () {
        var cfg = mod.resolveAutopilotConfig({}, { smAutopilot: { label: 'auto' } });
        assert.equal(cfg.label, 'auto');
    });

    test('jobParams section applies when config omits it', function () {
        var cfg = mod.resolveAutopilotConfig({ smAutopilot: { label: 'jp' } }, {});
        assert.equal(cfg.label, 'jp');
    });
});

suite('autopilot: machine marker (snapshot semantics)', function () {

    test('the marker comment carries the dmtools-autopilot JSON payload', function () {
        var text = mod.autopilotMarkerComment({
            state: 'active', actor: 'IstiN', armedAt: '2026-01-01T00:00:00Z', pr: 42
        });
        assert.ok(text.indexOf('<!-- dmtools-autopilot:') !== -1, 'HTML payload');
        assert.ok(text.indexOf('"state":"active"') !== -1);
        assert.ok(text.indexOf('"actor":"IstiN"') !== -1);
        assert.ok(text.indexOf('"armedAt":"2026-01-01T00:00:00Z"') !== -1);
        assert.ok(text.indexOf('"pr":42') !== -1);
    });

    test('parse round-trips the machine-authored marker', function () {
        var text = mod.autopilotMarkerComment({
            state: 'active', actor: 'IstiN', armedAt: '2026-01-01T00:00:00Z', pr: 42
        });
        var m = mod.parseAutopilotMarker([mComment('ai-teammate[bot]', text)], ML);
        assert.notEqual(m, null);
        assert.equal(m.state, 'active');
        assert.equal(m.actor, 'IstiN');
        assert.equal(m.pr, 42);
    });

    test('a FORGED marker (guest/human authored) is not trusted — fail closed', function () {
        var text = mod.autopilotMarkerComment({ state: 'active', actor: 'IstiN', pr: 42 });
        assert.equal(mod.parseAutopilotMarker([mComment('mallory', text)], ML), null,
            'a payload field on the PR thread proves nothing — the AUTHOR does');
        assert.equal(mod.parseAutopilotMarker([mComment('', text)], ML), null);
        assert.equal(mod.parseAutopilotMarker([{ body: text }], ML), null);
    });

    test('no readable marker / unusable feed reads as NO marker', function () {
        assert.equal(mod.parseAutopilotMarker([], ML), null);
        assert.equal(mod.parseAutopilotMarker(null, ML), null);
        assert.equal(mod.parseAutopilotMarker([mComment('ai-teammate[bot]', 'hello')], ML), null);
        assert.equal(mod.parseAutopilotMarker([mComment('ai-teammate[bot]', 'x')], []), null,
            'an empty machine allowlist trusts no marker');
    });

    test('the NEWEST of 2+ machine markers wins (R5 collection rule)', function () {
        var old = mod.autopilotMarkerComment({ state: 'active', actor: 'a', pr: 42, armedAt: 't1' });
        var fresh = mod.autopilotMarkerComment({ state: 'active', actor: 'b', pr: 42, armedAt: 't2' });
        var m = mod.parseAutopilotMarker([
            mComment('ai-teammate[bot]', old),
            mComment('ai-teammate[bot]', fresh)
        ], ML);
        assert.equal(m.actor, 'b', 'last chronological machine marker wins');
    });
});

suite('autopilot: enrollSequence — the decision core', function () {

    test('a source closed by hand skips', function () {
        var seq = mod.autopilotEnrollSequence(baseInput({
            source: baseSource({ state: 'MERGED' })
        }));
        assert.equal(seq.decision, 'skip');
        assert.equal(seq.reason, 'source-closed');
        assert.equal(seq.steps.length, 0);
    });

    test('a PR without the configured label skips', function () {
        var seq = mod.autopilotEnrollSequence(baseInput({
            source: baseSource({ labels: ['other'] })
        }));
        assert.equal(seq.decision, 'skip');
        assert.equal(seq.reason, 'not-armed');
    });

    test('no readable arm event refuses (fail closed, audit only)', function () {
        var seq = mod.autopilotEnrollSequence(baseInput({ armEvent: null }));
        assert.equal(seq.decision, 'refuse');
        assert.equal(seq.reason, 'actor-unverified');
        assert.equal(seq.steps.length, 0);
    });

    test('a MACHINE actor cannot arm — refused even when listed trusted', function () {
        var seq = mod.autopilotEnrollSequence(baseInput({
            armEvent: { login: 'ai-teammate[bot]' },
            trustedActors: ['ai-teammate']
        }));
        assert.equal(seq.decision, 'refuse');
        assert.equal(seq.reason, 'machine-actor');
        assert.equal(seq.steps.length, 0);
    });

    test('an UNTRUSTED actor is refused with zero steps (gh-1636 AC2)', function () {
        var seq = mod.autopilotEnrollSequence(baseInput({
            armEvent: { login: 'stranger' }
        }));
        assert.equal(seq.decision, 'refuse');
        assert.equal(seq.reason, 'untrusted-actor');
        assert.equal(seq.steps.length, 0, 'do NOT assign, do NOT run CI');
    });

    test('a refusal over an EXISTING enrollment DISENROLLS the PR', function () {
        var marker = { state: 'active', actor: 'IstiN', pr: 42 };
        var seq = mod.autopilotEnrollSequence(baseInput({
            armEvent: { login: 'stranger' },
            marker: marker
        }));
        assert.equal(seq.decision, 'refuse');
        assert.equal(seq.reason, 'untrusted-actor');
        assert.equal(stepsOf('remove_label', seq).length, 1, 'the autopilot label comes off');
        assert.equal(stepsOf('comment', seq).length, 1, 'a disenroll notice is posted');
    });

    test('a trusted actor ENROLLS: marker comment + assignee, no label write', function () {
        var seq = mod.autopilotEnrollSequence(baseInput({}));
        assert.equal(seq.decision, 'enroll');
        assert.equal(stepsOf('comment', seq).length, 1);
        assert.ok(stepsOf('comment', seq)[0].text.indexOf('dmtools-autopilot') !== -1);
        assert.equal(stepsOf('add_assignee', seq).length, 1);
        assert.equal(stepsOf('add_assignee', seq)[0].assignee, 'ai-teammate');
        assert.equal(stepsOf('remove_label', seq).length, 0, 'the label stays — it is the off switch');
    });

    test('the enroll marker records the ARM ACTOR and the arm time', function () {
        var seq = mod.autopilotEnrollSequence(baseInput({
            armEvent: { login: 'IstiN', createdAt: '2026-02-02T10:00:00Z', label: 'autopilot' }
        }));
        var text = stepsOf('comment', seq)[0].text;
        assert.ok(text.indexOf('"actor":"IstiN"') !== -1);
        assert.ok(text.indexOf('"armedAt":"2026-02-02T10:00:00Z"') !== -1);
    });

    test('an ALREADY-enrolled PR (active machine marker) is a no-op', function () {
        var text = mod.autopilotMarkerComment({ state: 'active', actor: 'IstiN', pr: 42 });
        var seq = mod.autopilotEnrollSequence(baseInput({
            marker: mod.parseAutopilotMarker([mComment('ai-teammate[bot]', text)], ML)
        }));
        assert.equal(seq.decision, 'noop');
        assert.equal(seq.reason, 'already-enrolled');
        assert.equal(seq.steps.length, 0);
    });

    test('a FORGED active marker (not machine-authored) does not count as enrolled', function () {
        var text = mod.autopilotMarkerComment({ state: 'active', actor: 'mallory', pr: 42 });
        var seq = mod.autopilotEnrollSequence(baseInput({
            marker: mod.parseAutopilotMarker([mComment('mallory', text)], ML)
        }));
        assert.equal(seq.decision, 'enroll', 'the real enrollment still happens');
    });

    test('no machine identity available — the lane skips (deployment gap, not a refusal)', function () {
        var seq = mod.autopilotEnrollSequence(baseInput({ assignee: null, machineLogins: [] }));
        assert.equal(seq.decision, 'skip');
        assert.equal(seq.reason, 'no-machine-identity');
    });

    test('timeline replay: unlabeled-last (the label was removed) skips the stale enrollment', function () {
        // The wiring probes the timeline: an unlabel-led-last sequence hands
        // armEvent = null and the decision refuses — but the wiring treats a
        // MISSING TIMELINE EVENT after a machine marker as disenrolled state.
        // Here: the arm event is null AND a marker exists -> disenroll notice.
        var text = mod.autopilotMarkerComment({ state: 'active', actor: 'IstiN', pr: 42 });
        var seq = mod.autopilotEnrollSequence(baseInput({
            armEvent: null,
            marker: mod.parseAutopilotMarker([mComment('ai-teammate[bot]', text)], ML)
        }));
        assert.equal(seq.decision, 'refuse');
        assert.equal(stepsOf('remove_label', seq).length, 1, 'label removal = immediate disenroll');
    });
});

suite('autopilot: transport builders (byte-pinned)', function () {

    test('buildAddAssigneeCommand addresses the base repo issues API', function () {
        assert.equal(
            mod.buildAddAssigneeCommand('acme', 'widget', 42, 'ai-teammate'),
            "gh api repos/acme/widget/issues/42/assignees -X POST -f 'assignees[]=ai-teammate'");
    });

    test('the assignee login is injected verbatim (machine logins are trusted config)', function () {
        assert.equal(
            mod.buildAddAssigneeCommand('acme', 'widget', 7, 'github-actions[bot]'),
            "gh api repos/acme/widget/issues/7/assignees -X POST -f 'assignees[]=github-actions[bot]'");
    });

    test('the assignee value is SHELL-SAFE: single-quoted, embedded quotes escaped (gh-1636 rework NIT)', function () {
        // RED for the rework NIT: the value rides inside ONE single-quoted
        // shell word, so a config spelling containing double quotes, $( ),
        // or a semicolon cannot terminate the word and become execution.
        var hostile = "ai'; $(touch /tmp/pwned); #";
        var cmd = mod.buildAddAssigneeCommand('acme', 'widget', 9, hostile);
        assert.ok(cmd.indexOf("-f 'assignees[]=ai'") !== -1,
            'the assignee rides inside a single-quoted shell word: ' + cmd);
        assert.ok(cmd.indexOf("'\\''") !== -1,
            "embedded single quotes are escaped with the '\\'' idiom: " + cmd);
        assert.equal(cmd.indexOf('"assignees[]='), -1,
            'no double-quoted interpolation is left: ' + cmd);
    });
});

// -- gh-1636 rework (BLOCKING): fork heads can NEVER enroll in-place ------
// The enroll decision is same-repo ONLY: a cross-repo fork head labeled
// `autopilot` must SKIP (audit only) so it stays in the guest-transplant
// lane (the Security Gate). The check lives in the pure decision core --
// the query guard (sameRepo) is the first wall, this is the second.
suite('autopilot: fork exclusion — same-repo enrollment only (gh-1636 rework)', function () {

    test('a CROSS-REPO fork head labeled autopilot skips (never enrolls)', function () {
        var seq = mod.autopilotEnrollSequence(baseInput({
            base: { owner: 'acme', repo: 'widget' },
            source: baseSource({ headRepo: 'attacker/widget-fork' })
        }));
        assert.equal(seq.decision, 'skip');
        assert.equal(seq.reason, 'cross-repo-fork');
        assert.equal(seq.steps.length, 0, 'no marker, no assignee, no label write');
    });

    test('the skip is a SKIP, not a refusal (the fork stays in the guest-transplant lane)', function () {
        var seq = mod.autopilotEnrollSequence(baseInput({
            base: { owner: 'acme', repo: 'widget' },
            source: baseSource({ headRepo: 'contributor/widget' })
        }));
        assert.equal(seq.decision, 'skip');
        assert.deepEqual(stepsOf('remove_label', seq), [],
            'no disenroll — a trusted actor may have armed it for po_accept');
    });

    test('a SAME-REPO head enrolls as before (unchanged happy path)', function () {
        var seq = mod.autopilotEnrollSequence(baseInput({
            base: { owner: 'acme', repo: 'widget' },
            source: baseSource({ headRepo: 'acme/widget' })
        }));
        assert.equal(seq.decision, 'enroll');
    });

    test('the head-repo comparison is case-insensitive', function () {
        var seq = mod.autopilotEnrollSequence(baseInput({
            base: { owner: 'Acme', repo: 'Widget' },
            source: baseSource({ headRepo: 'acme/widget' })
        }));
        assert.equal(seq.decision, 'enroll');
        var fork = mod.autopilotEnrollSequence(baseInput({
            base: { owner: 'Acme', repo: 'Widget' },
            source: baseSource({ headRepo: 'ACME/WIDGET-FORK' })
        }));
        assert.equal(fork.decision, 'skip');
    });

    test('a MISSING headRepo with a known base cannot enroll (fail closed at the core)', function () {
        var seq = mod.autopilotEnrollSequence(baseInput({
            base: { owner: 'acme', repo: 'widget' },
            source: baseSource({ headRepo: null })
        }));
        assert.equal(seq.decision, 'skip');
        assert.equal(seq.reason, 'cross-repo-fork',
            'an unattributable head is treated as foreign — the query guard shares the rule');
    });

    test('NO base on the input = legacy wiring (no exclusion, back-compat)', function () {
        var seq = mod.autopilotEnrollSequence(baseInput({
            source: baseSource({ headRepo: 'attacker/widget-fork' })
        }));
        assert.equal(seq.decision, 'enroll',
            'the pure core keeps its legacy shape when the transport omits base — ' +
            'the SM transport ALWAYS passes it (see autopilotRunner)');
    });
});
