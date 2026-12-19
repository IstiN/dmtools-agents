/**
 * Unit tests for js/common/nakedPrReconcile.js (gh-1097).
 *
 * Uses: loadModule(), assert, test(), suite()
 */

function nakedMod() {
    // gh-1585: the module now hoists require('./reworkLoopGuard.js') for the
    // lap-record read — the shim resolves the real pure chain (reworkLoopGuard
    // → machineAuthor/reviewVerdicts) via REAL_COMMON_MODULES.
    return loadModule('js/common/nakedPrReconcile.js', makeRequire({}));
}

function nakedPr(n, labels, ref, body) {
    return { number: n, labels: labels.map(function (l) { return { name: l }; }),
        head: { ref: ref, sha: 'h' + n }, body: body || '' };
}

function nakedDeps(issues, sink, dry, comments) {
    return {
        prComments: function (n) { return (comments || {})[n] || []; },
        bodyLinker: function (b) { var m = /closes #(\d+)/i.exec(b || ''); return m ? +m[1] : null; },
        issueLabels: function (n) { return issues[n] || null; },
        isMachine: function (pr) { return pr.head.ref.indexOf('ai/') === 0; },
        addLabel: function (n, l) { sink.labels.push([n, l]); },
        comment: function (n, b) { sink.comments.push([n, b]); },
        log: function (m) { sink.logs.push(m); },
        dry: dry === true
    };
}

suite('nakedPrReconcile predicates (gh-1097 UT-1..3)', function () {
    test('isNakedPr: no lifecycle labels → naked; any lifecycle → not', function () {
        var m = nakedMod();
        assert.equal(m.isNakedPr([]), true);
        assert.equal(m.isNakedPr(['crap:improved']), true);
        assert.equal(m.isNakedPr(['agent:review']), false);
        assert.equal(m.isNakedPr(['x'], ['x']), false);
    });

    test('gh-1540: a PR carrying only the review in-progress carrier is NOT naked', function () {
        // A review leg stamps ai_reviewing on the PR at leg start; the
        // sweep must not read that PR as label-naked and re-arm agent:review
        // under a LIVE leg — that is exactly the duplicate-arm the gh-1540
        // carrier exists to prevent.
        var m = nakedMod();
        assert.equal(m.isNakedPr(['ai_reviewing']), false);
    });

    test('excluded: blocked/needs-human/validation_failed on PR or issue, human PR', function () {
        var m = nakedMod();
        var machine = { machine: true };
        assert.equal(m.excluded([], ['agent:review'], machine), false);
        assert.equal(m.excluded(['blocked'], [], machine), true);
        assert.equal(m.excluded([], ['needs-human'], machine), true);
        assert.equal(m.excluded(['validation_failed'], [], machine), true);
        assert.equal(m.excluded([], [], { machine: false }), true);
        assert.equal(m.excluded([], [], null), true);
    });

    test('rearmLabelFor mapping table', function () {
        var m = nakedMod();
        assert.equal(m.rearmLabelFor(['agent:review']), 'agent:review');
        assert.equal(m.rearmLabelFor(['status:In Review']), 'agent:review');
        assert.equal(m.rearmLabelFor(['agent:rework']), 'agent:rework');
        assert.equal(m.rearmLabelFor(['status:In Rework']), 'agent:rework');
        assert.equal(m.rearmLabelFor(['status:Done']), null);
        assert.equal(m.rearmLabelFor(null), null);
    });

    test('audit comment carries the stable hidden marker', function () {
        var m = nakedMod();
        var body = m.buildAuditComment(5, 7, 'agent:review', 'abc');
        assert.ok(body.indexOf('<!-- dmtools:naked-pr-rearm {"pr":5,"issue":7,"label":"agent:review","head":"abc"} -->') === 0);
        assert.equal(m.markerHead({ body: body }), 'abc');
        assert.equal(m.markerHead({ body: '<!-- dmtools:naked-pr-rearm {bad} -->' }), null);
        assert.equal(m.markerHead(null), null);
        assert.equal(m.alreadyRearmed([{ body: body }], null), false);
    });

    test('linkedIssueOf: ai/gh-N branch first, then closing keyword', function () {
        var m = nakedMod();
        var linker = nakedDeps({}, {}).bodyLinker;
        assert.equal(m.linkedIssueOf(nakedPr(1, [], 'ai/gh-42'), linker), 42);
        assert.equal(m.linkedIssueOf(nakedPr(1, [], 'feat', 'Closes #9'), linker), 9);
        assert.equal(m.linkedIssueOf({ number: 1, labels: [] }, linker), null);
    });
});

suite('nakedPrReconcile.sweep (gh-1097)', function () {
    var issues = { 1: ['status:In Review'], 2: ['agent:review', 'needs-human'], 3: ['agent:rework'], 4: ['status:Done'] };
    var prs = [
        nakedPr(10, [], 'ai/gh-1'),             // UT-1 armed agent:review
        nakedPr(11, [], 'ai/gh-2'),             // UT-2 needs-human untouched
        nakedPr(12, ['agent:review'], 'ai/gh-1'), // UT-3 labeled untouched
        nakedPr(13, [], 'feature/x', 'Closes #3'), // human-authored excluded
        nakedPr(14, [], 'ai/gh-4'),             // issue not in flow
        nakedPr(15, [], 'ai/gh-99'),            // issue unreadable
        nakedPr(16, [], 'feature/y')            // no linked issue
    ];

    test('only the naked in-flow machine PR is re-armed, one comment', function () {
        var sink = { labels: [], comments: [], logs: [] };
        var plans = nakedMod().sweep(prs, nakedDeps(issues, sink));
        assert.equal(plans.length, 1);
        assert.deepEqual(sink.labels, [[10, 'agent:review']]);
        assert.equal(sink.comments.length, 1);
        assert.equal(sink.comments[0][0], 10);
    });

    test('dry run plans and logs but writes nothing; empty input is a no-op', function () {
        var sink = { labels: [], comments: [], logs: [] };
        var m = nakedMod();
        assert.equal(m.sweep(prs, nakedDeps(issues, sink, true)).length, 1);
        assert.equal(sink.labels.length + sink.comments.length, 0);
        assert.ok(sink.logs[0].indexOf('[DRY]') !== -1);
        assert.equal(m.sweep(null, nakedDeps(issues, sink)).length, 0);
    });

    test('same head already re-armed → untouched; new head → re-armed', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var same = { 10: [{ body: m.buildAuditComment(10, 1, 'agent:review', 'h10') }] };
        assert.equal(m.sweep(prs, nakedDeps(issues, sink, false, same)).length, 0);
        assert.equal(sink.labels.length, 0);
        assert.ok(sink.logs[0].indexOf('already re-armed on head h10') !== -1);
        var old = { 10: [{ body: m.buildAuditComment(10, 1, 'agent:review', 'old') }] };
        assert.equal(m.sweep(prs, nakedDeps(issues, sink, false, old)).length, 1);
        assert.deepEqual(sink.labels, [[10, 'agent:review']]);
    });
});

// ── gh-1387 comment-reduction (L2): consume-explained re-arm short tail ────
suite('consume-explained re-arm (gh-1387 L2)', function () {
    var HEAD = '85b6e8d4a2cedad6f9fa8a184d24793d01c129c4';
    function consumeBody(head, path) {
        return '<!-- dmtools:rework-consume ' + JSON.stringify({ path: path || 'cross-anchor', head: head, at: '2026-11-06T07:14:17.465Z' }) +
            ' -->\n🏷️ agent:rework consumed';
    }

    test('consumeMarkerHead parses the head out of gh-840 markers only', function () {
        var m = nakedMod();
        assert.equal(m.consumeMarkerHead({ body: consumeBody(HEAD) }), HEAD);
        assert.equal(m.consumeMarkerHead({ body: '<!-- dmtools:naked-pr-rearm {"head":"' + HEAD + '"} -->' }), null);
        assert.equal(m.consumeMarkerHead({ body: 'no marker' }), null);
        assert.equal(m.consumeMarkerHead({ body: '<!-- dmtools:rework-consume {broken' }), null);
    });

    test('isConsumeExplained: same-head consume marker explains the nakedness', function () {
        var m = nakedMod();
        assert.equal(m.isConsumeExplained([{ body: consumeBody(HEAD) }], HEAD), true);
        assert.equal(m.isConsumeExplained([{ body: consumeBody('4d6053bfd33f56f0471fec8d4210e56a561d4d39') }], HEAD), false,
            'different head is NOT this strip story');
        assert.equal(m.isConsumeExplained([], HEAD), false);
        assert.equal(m.isConsumeExplained([{ body: consumeBody(HEAD) }], null), false);
    });

    test('buildAuditComment: marker identical in both variants; tail differs', function () {
        var m = nakedMod();
        var full = m.buildAuditComment(1387, 1369, 'agent:review', HEAD, false);
        var short = m.buildAuditComment(1387, 1369, 'agent:review', HEAD, true);
        var markerOf = function (b) { return b.split('-->')[0]; };
        assert.equal(markerOf(full), markerOf(short), 'dedup anchor + parser payload byte-identical');
        assert.ok(full.indexOf('Naked-PR reconciliation (gh-1097)') !== -1);
        assert.ok(short.indexOf('Naked-PR reconciliation') === -1, 'no repeated consumption story');
        assert.ok(short.indexOf('gh-840') !== -1 && short.indexOf('re-armed `agent:review`') !== -1);
        var legacy = m.buildAuditComment(1387, 1369, 'agent:review', HEAD);
        assert.equal(legacy, full, '4-arg call keeps the legacy full tail');
    });

    test('applyPlan posts the SHORT body when the comments carry a same-head consume marker', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var deps = nakedDeps({ 1369: ['agent:review'] }, sink, false, {
            10: [{ body: consumeBody('h10') }]
        });
        m.sweep([{ number: 10, labels: [], head: { ref: 'ai/gh-1369', sha: 'h10' }, body: 'closes #1369' }], deps);
        assert.equal(sink.comments.length, 1);
        assert.ok(sink.comments[0][1].indexOf('gh-840') !== -1, 'short explained tail used');
        assert.ok(sink.comments[0][1].indexOf('Naked-PR reconciliation') === -1);
    });

    test('applyPlan keeps the full body without a same-head consume marker (direct applyPlan, partial deps)', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var deps = nakedDeps({ 1369: ['agent:review'] }, sink, false, {
            10: [{ body: consumeBody('4d6053bfd33f56f0471fec8d4210e56a561d4d39') }]
        });
        m.sweep([{ number: 10, labels: [], head: { ref: 'ai/gh-1369', sha: 'h10' }, body: 'closes #1369' }], deps);
        assert.equal(sink.comments.length, 1);
        assert.ok(sink.comments[0][1].indexOf('Naked-PR reconciliation (gh-1097)') !== -1, 'full tail kept');
        var sink2 = { labels: [], comments: [], logs: [] };
        var partial = nakedDeps({ 1369: ['agent:review'] }, sink2, false);
        delete partial.prComments;
        m.applyPlan({ pr: 10, issue: 1369, label: 'agent:review', head: 'h10' }, partial);
        assert.deepEqual(sink2.labels, [[10, 'agent:review']]);
        assert.ok(sink2.comments[0][1].indexOf('Naked-PR reconciliation (gh-1097)') !== -1,
            'no prComments dep → fail open to the full tail');
    });

    // gh-1392 review thread 4: sweep → notYetRearmed already fetches the PR
    // comments for the same-head dedup, then applyPlan fetched the identical
    // list again for isConsumeExplained — two identical API reads per
    // re-armed PR. The already-read list must be shared (one fetch per plan).
    test('sweep shares ONE prComments fetch per applied plan', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var deps = nakedDeps({ 1369: ['agent:review'] }, sink, false, {
            10: [{ body: consumeBody('h10') }]
        });
        var fetches = 0;
        var orig = deps.prComments;
        deps.prComments = function (n) { fetches++; return orig(n); };
        m.sweep([{ number: 10, labels: [], head: { ref: 'ai/gh-1369', sha: 'h10' }, body: 'closes #1369' }], deps);
        assert.equal(sink.comments.length, 1, 'plan still applied');
        assert.ok(sink.comments[0][1].indexOf('gh-840') !== -1, 'explained tail still derived from the same list');
        assert.equal(fetches, 1,
            'two identical API reads per re-arm is the finding — the dedup read and the explained-tail read must share one fetch');
    });
});

// ── gh-1585: the rework arm carries a PR-side work-signal gate ────────────
// The incident: four consecutive sweep rearms of agent:rework on heads with
// ZERO open review threads and green gates — each arm dispatched a no-op
// rework leg (~140k tokens). The gate: arm ⇔ unresolvedThreads > 0 OR
// headHasRedGates; skip ⇔ threads 0 AND gates green/pending/absent; plus a
// belt-and-suspenders same-head no-op-lap-record skip. The REVIEW arm path
// is untouched (a stale issue label usually produces the correct action).
suite('rework arm evidence gate (gh-1585)', function () {
    var guardReal = loadModule('js/common/reworkLoopGuard.js', makeRequire({}));

    // Markers built through the real machinery — the test declares no
    // marker-literal copies either.
    function lapBody(head, pushed, resolved) {
        return guardReal.buildLapMarker(head, pushed, resolved, null, '2026-12-05T01:56:00.000Z');
    }

    function reworkPr() {
        return nakedPr(10, [], 'ai/gh-3'); // head sha 'h10'
    }

    function gatedDeps(sink, openThreads, headChecks) {
        var d = nakedDeps({ 3: ['agent:rework'] }, sink);
        d.openThreads = openThreads;
        d.headChecks = headChecks;
        // gh-1585 rework lap: production wires the machine-login allowlist
        // (verdictMachineLogins) — tests default to the same shape.
        d.lapAuthorLogins = ['ai-teammate'];
        return d;
    }

    function greenChecks() {
        return [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }];
    }

    test('AC1 incident shape: threads 0, gates success → the sweep does NOT arm', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var deps = gatedDeps(sink, function () { return 0; }, function () { return greenChecks(); });
        var plans = m.sweep([reworkPr()], deps);
        assert.equal(plans.length, 0, 'a converged PR is not re-armed');
        assert.equal(sink.labels.length, 0, 'no label lands');
        assert.equal(sink.comments.length, 0, 'skips are silent — no PR comment');
        assert.ok(sink.logs.some(function (l) { return l.indexOf('rework arm skipped') !== -1; }),
            'the skip is logged (log-only, never a PR comment)');
        assert.ok(sink.logs.some(function (l) { return l.indexOf('1 naked PR(s) skipped') !== -1; }),
            'the sweep summary counts the skip');
    });

    test('AC2: threads > 0, gates success → arms agent:rework', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var deps = gatedDeps(sink, function () { return 2; }, function () { return greenChecks(); });
        var plans = m.sweep([reworkPr()], deps);
        assert.equal(plans.length, 1);
        assert.deepEqual(sink.labels, [[10, 'agent:rework']]);
        assert.equal(sink.comments.length, 1);
    });

    test('AC3: threads 0, one failed check on the current head → arms', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var deps = gatedDeps(sink, function () { return 0; }, function () {
            return [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' },
                    { name: 'gate', status: 'COMPLETED', conclusion: 'FAILURE' }];
        });
        var plans = m.sweep([reworkPr()], deps);
        assert.equal(plans.length, 1, 'red gates are gate-fix work even with no threads');
        assert.deepEqual(sink.labels, [[10, 'agent:rework']]);
    });

    test('AC3b: TIMED_OUT counts as red; lowercase conclusions normalize', function () {
        var m = nakedMod();
        assert.equal(m.hasRedGates([{ conclusion: 'timed_out' }]), true);
        assert.equal(m.hasRedGates([{ conclusion: 'failure' }]), true);
        assert.equal(m.hasRedGates([{ conclusion: 'SUCCESS' }]), false);
        assert.equal(m.hasRedGates([{ conclusion: 'SKIPPED' }]), false);
        assert.equal(m.hasRedGates([{ conclusion: null, status: 'IN_PROGRESS' }]), false);
        assert.equal(m.hasRedGates([]), false, 'empty rollup = neutral, not red');
        assert.equal(m.hasRedGates(null), false, 'no check data = neutral, not red');
        assert.equal(m.hasRedGates(undefined), false);
    });

    test('AC4: threads 0, checks pending → does not arm (wait for conclusions)', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var deps = gatedDeps(sink, function () { return 0; }, function () {
            return [{ name: 'ci', status: 'IN_PROGRESS', conclusion: null }];
        });
        assert.equal(m.sweep([reworkPr()], deps).length, 0);
        assert.equal(sink.labels.length, 0);
    });

    test('AC5: threads 0, no check data at all → threads-only decision → no arm', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var nullProbe = gatedDeps(sink, function () { return 0; }, function () { return null; });
        assert.equal(m.sweep([reworkPr()], nullProbe).length, 0, 'null rollup (probe failure/absent)');
        var emptyProbe = gatedDeps(sink, function () { return 0; }, function () { return []; });
        assert.equal(m.sweep([reworkPr()], emptyProbe).length, 0, 'empty rollup (no checks on the head)');
        // gh-1585 rework lap: an embeder that wires openThreads but NO
        // headChecks dep degrades to the same threads-only skip — the
        // headChecks probe is optional (typeof-guarded), missing = absent
        // gates, never an arm and never a throw.
        var noChecksDep = nakedDeps({ 3: ['agent:rework'] }, sink);
        noChecksDep.openThreads = function () { return 0; }; // no headChecks key at all
        assert.equal(m.sweep([reworkPr()], noChecksDep).length, 0,
            'missing headChecks dep = absent gates → skip');
        assert.ok(sink.logs.some(function (l) {
            return l.indexOf('head gates absent') !== -1;
        }), 'the skip reason names the absent gate signal');
    });

    test('NIT: a canceled-only rollup logs "not red", not "green" — the word must match the signal', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var deps = gatedDeps(sink, function () { return 0; }, function () {
            return [{ name: 'ci', status: 'COMPLETED', conclusion: 'CANCELED' }];
        });
        assert.equal(m.sweep([reworkPr()], deps).length, 0, 'still not red → still skips');
        assert.ok(sink.logs.some(function (l) { return l.indexOf('head gates not red') !== -1; }),
            'nothing concluded SUCCESS — "green" would be a lie in the ops log');
        assert.ok(!sink.logs.some(function (l) { return l.indexOf('head gates green') !== -1; }),
            'the misleading word is gone');
    });

    test('AC6: a closed no-op lap record on the CURRENT head skips despite census disagreement', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var deps = gatedDeps(sink, function () { return 3; }, function () {
            return [{ conclusion: 'FAILURE' }];
        });
        deps.prComments = function () {
            return [{ author: { login: 'ai-teammate' }, body: lapBody('h10', 0, 0) }];
        };
        assert.equal(m.sweep([reworkPr()], deps).length, 0,
            'the lap record outranks the (mocked, disagreeing) census');
        assert.equal(sink.labels.length, 0);
    });

    test('AC6d: a non-machine-authored lap marker does NOT skip — the allowlist gates the read', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var deps = gatedDeps(sink, function () { return 3; }, function () {
            return [{ conclusion: 'FAILURE' }];
        });
        deps.prComments = function () {
            // drive-by marker: valid shape, wrong author — must be ignored
            return [{ author: { login: 'drive-by-user' }, body: lapBody('h10', 0, 0) }];
        };
        assert.equal(m.sweep([reworkPr()], deps).length, 1,
            'the lap-record skip is machine-evidence-only — a stranger cannot stall the heal');
        assert.deepEqual(sink.labels, [[10, 'agent:rework']]);
    });

    test('AC6e: an empty or missing allowlist never suppresses — positive evidence doctrine', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var emptyAllow = gatedDeps(sink, function () { return 3; }, function () {
            return [{ conclusion: 'FAILURE' }];
        });
        emptyAllow.lapAuthorLogins = [];
        emptyAllow.prComments = function () {
            return [{ author: { login: 'ai-teammate' }, body: lapBody('h10', 0, 0) }];
        };
        assert.equal(m.sweep([reworkPr()], emptyAllow).length, 1,
            'empty allowlist = no positive evidence — sibling lap consumers bail the same way');

        var sink2 = { labels: [], comments: [], logs: [] };
        var noKnob = gatedDeps(sink2, function () { return 3; }, function () {
            return [{ conclusion: 'FAILURE' }];
        });
        delete noKnob.lapAuthorLogins;
        noKnob.prComments = function () {
            return [{ author: { login: 'ai-teammate' }, body: lapBody('h10', 0, 0) }];
        };
        assert.equal(m.sweep([reworkPr()], noKnob).length, 1,
            'missing knob = the caller did not vouch for any author — no suppression');
    });

    test('AC6b: a progress lap does not skip by itself — the census decides', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var progress = gatedDeps(sink, function () { return 2; }, function () { return greenChecks(); });
        progress.prComments = function () {
            return [{ author: { login: 'ai-teammate' }, body: lapBody('h10', 1, 0) }];
        };
        assert.equal(m.sweep([reworkPr()], progress).length, 1,
            'pushed:1 = progress lap; the record is not a skip signal — threads > 0 arms');

        var sink2 = { labels: [], comments: [], logs: [] };
        var quiet = gatedDeps(sink2, function () { return 0; }, function () { return greenChecks(); });
        quiet.prComments = function () {
            return [{ author: { login: 'ai-teammate' }, body: lapBody('h10', 1, 0) }];
        };
        assert.equal(m.sweep([reworkPr()], quiet).length, 0,
            'progress lap + threads 0 + green: the record forces nothing, the gate still skips');
    });

    test('AC6c: a different-head no-op lap does NOT skip — the gate signal is head-keyed', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var otherHead = gatedDeps(sink, function () { return 3; }, function () {
            return [{ conclusion: 'FAILURE' }];
        });
        otherHead.prComments = function () {
            return [{ author: { login: 'ai-teammate' }, body: lapBody('older-head', 0, 0) }];
        };
        assert.equal(m.sweep([reworkPr()], otherHead).length, 1,
            'a no-op lap on ANOTHER head is irrelevant — threads > 0 and red gates arm');
    });

    test('isNopLapRecorded: machine-allowlisted, head-keyed, parsed via reworkLoopGuard machinery', function () {
        var m = nakedMod();
        var machine = [{ author: { login: 'ai-teammate' }, body: lapBody('h10', 0, 0) }];
        var stranger = [{ author: { login: 'drive-by-user' }, body: lapBody('h10', 0, 0) }];
        assert.equal(m.isNopLapRecorded(machine, 'h10', ['ai-teammate']), true);
        assert.equal(m.isNopLapRecorded(stranger, 'h10', ['ai-teammate']), false,
            'non-machine author is filtered by the allowlist');
        assert.equal(m.isNopLapRecorded(machine, 'h10', []), false, 'empty allowlist never suppresses');
        assert.equal(m.isNopLapRecorded(machine, 'h10'), false, 'missing allowlist never suppresses');
        assert.equal(m.isNopLapRecorded([{ author: { login: 'ai-teammate' }, body: lapBody('h10', 0, 2) }], 'h10', ['ai-teammate']),
            false, 'resolved 2 = not a no-op');
        assert.equal(m.isNopLapRecorded(machine, 'other', ['ai-teammate']), false);
        assert.equal(m.isNopLapRecorded([], 'h10', ['ai-teammate']), false);
        assert.equal(m.isNopLapRecorded(machine, null, ['ai-teammate']), false);
    });

    test('AC7: review arm path is UNTOUCHED — arms agent:review with zero threads', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var d = nakedDeps({ 1: ['status:In Review'] }, sink);
        d.openThreads = function () { return 0; };
        d.headChecks = function () { return greenChecks(); };
        var plans = m.sweep([nakedPr(10, [], 'ai/gh-1')], d);
        assert.equal(plans.length, 1, 'the gate applies to the rework arm only');
        assert.deepEqual(sink.labels, [[10, 'agent:review']]);
    });

    test('unknown census (-1) + green gates → legacy arm; positive-evidence doctrine', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var deps = gatedDeps(sink, function () { return -1; }, function () { return greenChecks(); });
        assert.equal(m.sweep([reworkPr()], deps).length, 1,
            'unknown evidence never suppresses the legacy arm (escalationIsFalsePositive parity)');
    });

    test('backward compat: no evidence deps at all → arms (legacy behavior)', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var deps = nakedDeps({ 3: ['status:In Rework'] }, sink); // no openThreads/headChecks
        var plans = m.sweep([reworkPr()], deps);
        assert.equal(plans.length, 1);
        assert.deepEqual(sink.labels, [[10, 'agent:rework']]);
    });

    test('direct applyPlan is gated too: rework + no work signals → false, no label', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var deps = nakedDeps({ 3: ['agent:rework'] }, sink);
        deps.openThreads = function () { return 0; };
        deps.headChecks = function () { return greenChecks(); };
        deps.prComments = function () { return []; };
        var applied = m.applyPlan({ pr: 10, issue: 3, label: 'agent:rework', head: 'h10' }, deps);
        assert.equal(applied, false, 'skipped plans report not-applied');
        assert.equal(sink.labels.length, 0);
        assert.equal(sink.comments.length, 0);
        assert.ok(sink.logs.some(function (l) { return l.indexOf('rework arm skipped') !== -1; }));
    });

    test('applyPlan returns true for an applied plan and for legacy rework arms', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var deps = nakedDeps({ 3: ['agent:rework'] }, sink);
        deps.prComments = function () { return []; };
        assert.equal(m.applyPlan({ pr: 10, issue: 3, label: 'agent:rework', head: 'h10' }, deps), true);
        assert.deepEqual(sink.labels, [[10, 'agent:rework']]);
    });

    test('the skipped plan still shares ONE prComments fetch (dedup read reuse)', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var deps = gatedDeps(sink, function () { return 0; }, function () { return greenChecks(); });
        var fetches = 0;
        deps.prComments = function () { fetches++; return []; };
        m.sweep([reworkPr()], deps);
        assert.equal(fetches, 1, 'the lap-record read reuses the dedup fetch — no extra API read');
    });

    test('CI-first review gate (live fa #2804): fresh unreviewed PR skips agent:review re-arm until reviewed once', function () {
        var m = nakedMod();
        var sink = { labels: [], comments: [], logs: [] };
        var d = nakedDeps({ 1: ['status:In Review'] }, sink);
        d.lapAuthorLogins = ['ai-teammate'];
        assert.equal(m.sweep([nakedPr(10, [], 'ai/gh-1')], d).length, 0,
            'no prior review verdict marker -> validate-fresh owns the PR first');
        assert.equal(sink.labels.length, 0);
        assert.ok(sink.logs.some(function (l) { return l.indexOf('agent:review arm skipped') !== -1; }));

        var sink2 = { labels: [], comments: [], logs: [] };
        var verdictComment = {
            author: { login: 'ai-teammate' },
            body: '<!-- dmtools:review-verdict {"head":"old","verdict":"REQUEST_CHANGES","blocking":1,"important":0,"suggestions":0,"nits":0,"digest":0,"at":"2026-12-19T16:00:00Z","source":"pr_review.json"} -->\n🤖 Automated review record.'
        };
        var d2 = nakedDeps({ 1: ['status:In Review'] }, sink2, false, { 10: [verdictComment] });
        d2.lapAuthorLogins = ['ai-teammate'];
        assert.equal(m.sweep([nakedPr(10, [], 'ai/gh-1')], d2).length, 1,
            'post-strip recovery on a previously reviewed PR still re-arms agent:review');
        assert.deepEqual(sink2.labels, [[10, 'agent:review']]);
        assert.equal(m.applyPlan({ pr: 10, issue: 1, label: 'custom:label', head: 'h10' }, d2), true);
    });
});
