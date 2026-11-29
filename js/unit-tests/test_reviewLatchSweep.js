/**
 * Unit tests for js/common/reviewLatchSweep.js (gh-1555).
 *
 * gh-1555: an external PR (flutter_agent_harness#2469 live incident) sat 8h in
 * review limbo — armed `agent:review` + a STALE `ai_reviewing` carrier whose
 * leg never ran (cancelled run; the stamp/clear both live inside the leg, so
 * a leg killed at the runner level leaks the carrier forever). Every review
 * arming rule skips on the carrier → the PR starves silently.
 *
 * The sweep is the SM-tick expiry: a carrier with NO active leg run on the
 * PR head is stale — clear it from the PR and the linked issue(s) so the
 * next reconcile tick consumes the arm. A live leg always wins (the same
 * branchLegGuard probes the dispatch gate uses).
 *
 * Uses: loadModule(), assert, test(), suite()
 */

function latchMod() {
    var reviewCarrier = loadModule('js/common/reviewCarrier.js', makeRequire({}), {});
    return loadModule('js/common/reviewLatchSweep.js', makeRequire({ './reviewCarrier.js': reviewCarrier }), {});
}

function carrierPr(n, labels, ref, body) {
    return { number: n, labels: labels.map(function (l) { return { name: l }; }),
        head: { ref: ref || 'ai/gh-' + n, sha: 'sha' + n }, body: body || '' };
}

function latchDeps(sink, opts) {
    opts = opts || {};
    return {
        legLive: opts.legLive || function () { return false; },
        removeLabel: function (n, l) { sink.removes.push([n, l]); },
        prComments: function (n) { return (opts.comments || {})[n] || []; },
        comment: function (n, b) { sink.comments.push([n, b]); },
        log: function (m) { sink.logs.push(m); },
        dry: opts.dry === true
    };
}

suite('reviewLatchSweep predicates (gh-1555 UT-1..2)', function () {
    test('carrierPresent: only ai_reviewing counts', function () {
        var m = latchMod();
        assert.equal(m.carrierPresent([]), false);
        assert.equal(m.carrierPresent(['agent:review']), false);
        assert.equal(m.carrierPresent(['ai_pr_reviewed', 'review-round-2']), false);
        assert.equal(m.carrierPresent(['ai_reviewing']), true);
        assert.equal(m.carrierPresent(['agent:review', 'ai_reviewing']), true);
        // label objects (REST payload shape), not bare strings
        assert.equal(m.carrierPresent([{ name: 'ai_reviewing' }]), true);
    });

    test('linkedIssuesOf: branch parse + body parse, deduped', function () {
        var m = latchMod();
        assert.deepEqual(m.linkedIssuesOf(carrierPr(1, ['ai_reviewing'], 'ai/gh-77')), [77]);
        assert.deepEqual(m.linkedIssuesOf(carrierPr(1, ['ai_reviewing'], 'feature/x', 'Closes #88')), [88]);
        assert.deepEqual(m.linkedIssuesOf(carrierPr(1, ['ai_reviewing'], 'ai/gh-77', 'Closes #77')), [77],
            'same issue from both anchors is listed once');
        assert.deepEqual(m.linkedIssuesOf(carrierPr(1, ['ai_reviewing'], 'ai/gh-77', 'Closes #88')), [77, 88],
            'different issues from both anchors are both listed');
        assert.deepEqual(m.linkedIssuesOf(carrierPr(1, ['ai_reviewing'], 'feature/x', 'no ref')), []);
    });
});

suite('reviewLatchSweep markerHead (gh-1555 UT-11..12)', function () {
    function markerBody(json) {
        return { body: '<!-- dmtools:review-latch-sweep ' + json + ' -->' };
    }

    test('valid marker yields its head; non-marker and absent bodies yield null', function () {
        var m = latchMod();
        assert.equal(m.markerHead(markerBody('{"pr":1,"issues":[1],"head":"h1"}')), 'h1');
        assert.equal(m.markerHead({ body: 'plain comment text' }), null);
        assert.equal(m.markerHead({ body: '' }), null);
        assert.equal(m.markerHead({}), null);
        assert.equal(m.markerHead(null), null, 'a null comment never throws');
    });

    test('malformed marker payloads yield null (never throw)', function () {
        var m = latchMod();
        assert.equal(m.markerHead(markerBody('not-json{')), null, 'corrupt JSON');
        assert.equal(m.markerHead(markerBody('null')), null, 'JSON null payload');
        assert.equal(m.markerHead(markerBody('{"pr":1}')), null, 'marker without a head');
        assert.equal(m.markerHead(markerBody('{"pr":1,"head":""}')), null, 'empty head reads as absent');
    });
});

suite('reviewLatchSweep planFor (gh-1555 UT-3..4)', function () {
    test('no carrier → null; live leg → null (the leg owns the carrier)', function () {
        var m = latchMod();
        var sink = { removes: [], comments: [], logs: [] };
        assert.equal(m.planFor(carrierPr(9, ['agent:review']), latchDeps(sink)), null);
        assert.equal(m.planFor(
            carrierPr(9, ['agent:review', 'ai_reviewing']),
            latchDeps(sink, { legLive: function () { return true; } })), null,
            'a live leg run on the head must never be swept');
    });

    test('stale carrier → plan with PR number, head and linked issues', function () {
        var m = latchMod();
        var sink = { removes: [], comments: [], logs: [] };
        var plan = m.planFor(
            carrierPr(2469, ['agent:review', 'ai_reviewing'], 'ai/gh-77'),
            latchDeps(sink));
        assert.equal(plan.pr, 2469);
        assert.equal(plan.head, 'sha2469');
        assert.deepEqual(plan.issues, [77]);
    });
});

suite('reviewLatchSweep applyPlan (gh-1555 UT-5..8)', function () {
    test('clears the carrier from the PR and every linked issue', function () {
        var m = latchMod();
        var sink = { removes: [], comments: [], logs: [] };
        var plan = m.planFor(
            carrierPr(2469, ['agent:review', 'ai_reviewing'], 'ai/gh-77', 'Closes #88'),
            latchDeps(sink));
        m.applyPlan(plan, latchDeps(sink));
        var targets = sink.removes.map(function (r) { return r[0] + ':' + r[1]; });
        assert.deepEqual(targets, ['2469:ai_reviewing', '77:ai_reviewing', '88:ai_reviewing']);
        assert.equal(sink.comments.length, 1, 'exactly one audit comment');
        assert.ok(sink.comments[0][1].indexOf('<!-- dmtools:review-latch-sweep ') === 0,
            'the audit comment carries the machine-readable marker');
    });

    test('a sweep marker for the same head suppresses the comment, not the clear', function () {
        var m = latchMod();
        var sink = { removes: [], comments: [], logs: [] };
        var pr = carrierPr(2469, ['agent:review', 'ai_reviewing']);
        var plan = m.planFor(pr, latchDeps(sink));
        m.applyPlan(plan, latchDeps(sink, {
            comments: { 2469: [{ body: '<!-- dmtools:review-latch-sweep {"pr":2469,"issues":[2469],"head":"sha2469"} -->' }] }
        }));
        assert.equal(sink.removes.length, 2, 'PR + linked issue still lose the stale carrier');
        assert.equal(sink.comments.length, 0, 'no second comment on the same head');
    });

    test('a NEW head (re-stamped by a later leg) comments again', function () {
        var m = latchMod();
        var sink = { removes: [], comments: [], logs: [] };
        var plan = m.planFor(carrierPr(2469, ['ai_reviewing']), latchDeps(sink));
        m.applyPlan(plan, latchDeps(sink, {
            comments: { 2469: [{ body: '<!-- dmtools:review-latch-sweep {"pr":2469,"issues":[2469],"head":"oldsha"} -->' }] }
        }));
        assert.equal(sink.removes.length, 2);
        assert.equal(sink.comments.length, 1, 'different head → fresh audit comment');
    });

    test('dry run performs no writes', function () {
        var m = latchMod();
        var sink = { removes: [], comments: [], logs: [] };
        var plan = m.planFor(carrierPr(2469, ['ai_reviewing']), latchDeps(sink));
        m.applyPlan(plan, latchDeps(sink, { dry: true }));
        assert.equal(sink.removes.length, 0);
        assert.equal(sink.comments.length, 0);
    });
});

suite('reviewLatchSweep sweep (gh-1555 UT-9..10)', function () {
    test('multi-PR tick: stale carrier cleared, live leg and carrier-less PRs untouched', function () {
        var m = latchMod();
        var sink = { removes: [], comments: [], logs: [] };
        var prs = [
            carrierPr(1, ['agent:review']),                       // not reviewing — untouched
            carrierPr(2, ['agent:review', 'ai_reviewing'], 'ai/gh-20'),  // stale — swept
            carrierPr(3, ['ai_reviewing'], 'feature/live'),        // live leg — untouched
            carrierPr(4, ['ai_reviewing'], 'ai/gh-40')             // stale — swept
        ];
        var applied = m.sweep(prs, latchDeps(sink, {
            legLive: function (n) { return n === 3; }
        }));
        assert.deepEqual(applied.map(function (p) { return p.pr; }), [2, 4]);
        assert.deepEqual(sink.removes.map(function (r) { return r[0]; }), [2, 20, 4, 40]);
        assert.equal(sink.comments.length, 2);
        assert.ok(sink.removes.every(function (r) { return r[1] === 'ai_reviewing'; }),
            'only the carrier label is ever removed');
    });

    test('a label-write failure is quiet — the sweep still processes the next PR', function () {
        var m = latchMod();
        var sink = { removes: [], comments: [], logs: [] };
        var attempted = [];
        var applied = m.sweep(
            [carrierPr(1, ['ai_reviewing'], 'ai/gh-10'), carrierPr(2, ['ai_reviewing'], 'ai/gh-20')],
            {
                legLive: function () { return false; },
                removeLabel: function (n, l) {
                    attempted.push(n);
                    if (n === 1) throw new Error('tracker down');
                    sink.removes.push([n, l]);
                },
                prComments: function () { return []; },
                comment: function (n, b) { sink.comments.push([n, b]); },
                log: function () {},
                dry: false
            });
        assert.deepEqual(attempted, [1, 10, 2, 20], 'a failed clear never aborts the sweep');
        assert.deepEqual(applied.map(function (p) { return p.pr; }), [1, 2]);
    });
});
