/* Integration tests: the merge-train lifecycle through the SM localAction
 * handlers (gh-1632, IT-1..4) — assemble → validate → merge → settle, red
 * train combined rework, orphan recovery, human eviction, stuck dissolution
 * + tuple cooldown.
 *
 * Uses: loadModule(), makeRequire(), assert, test(), suite()
 */

var itMachineAuthorMod = loadModule('js/common/machineAuthor.js', makeRequire({}), {});
var itTrustedActorsMod = loadModule('js/common/trustedActors.js', makeRequire({ './machineAuthor.js': itMachineAuthorMod }), {});
var itGuestTransplantMod = loadModule('js/common/guestTransplant.js', makeRequire({ './machineAuthor.js': itMachineAuthorMod, './trustedActors.js': itTrustedActorsMod }), {});
var itCrs = loadModule('js/common/checkRunStamp.js', makeRequire({
    '../factory/token_usage.js': loadModule('js/factory/token_usage.js', makeRequire({}), {})
}), {});
var itMergeTrainMod = loadModule('js/sm/mergeTrain.js', makeRequire({
    '../common/guestTransplant.js': itGuestTransplantMod,
'./mergeTrainNaming.js': loadModule('js/sm/mergeTrainNaming.js', makeRequire({}), {}),
    '../common/machineAuthor.js': itMachineAuthorMod,
    '../common/checkRunStamp.js': itCrs
}), {});
var itMta = loadModule('js/sm/mergeTrainActions.js', makeRequire({
    './mergeTrain.js': itMergeTrainMod,
    '../common/mcpParse.js': loadModule('js/common/mcpParse.js', makeRequire({}), {}),
    '../common/machineAuthor.js': itMachineAuthorMod,
    '../common/prTerminalState.js': loadModule('js/common/prTerminalState.js', makeRequire({}), {}),
    '../factory/token_usage.js': loadModule('js/factory/token_usage.js', makeRequire({}), {})
}), {});

var IT_REPO = { owner: 'o', repo: 'r' };

function itPrItem(n, labels, extra) {
    var p = {
        number: n,
        labels: (labels || []).map(function (l) { return { name: l }; }),
        state: 'OPEN',
        draft: false
    };
    Object.keys(extra || {}).forEach(function (k) { p[k] = extra[k]; });
    return p;
}

function itManifestBody(members) {
    return itMergeTrainMod.buildTrainPrBody(members);
}

function itFixture(o) {
    var f = {
        commands: [],
        labels: [],
        removed: [],
        comments: [],
        closedPrs: [],
        closedIssues: [],
        logs: []
    };
    f.deps = {
        dry: false,
        jobParams: o.jobParams || {},
        log: function () { f.logs.push(Array.prototype.join.call(arguments, ' ')); },
        warn: function () { f.logs.push('WARN ' + Array.prototype.join.call(arguments, ' ')); },
        error: function () { f.logs.push('ERR ' + Array.prototype.join.call(arguments, ' ')); },
        exec: function (c) {
            f.commands.push(c.command);
            var rs = o.execResponses || [];
            for (var i = 0; i < rs.length; i++) {
                if (c.command.indexOf(rs[i].match) !== -1) {
                    if (rs[i].throw) throw new Error(rs[i].throw);
                    return rs[i].out || '';
                }
            }
            return '';
        },
        githubTracker: function () {
            return {
                addLabel: function (n, l) { f.labels.push(n + ':' + l); },
                removeLabel: function (n, l) { f.removed.push(n + ':' + l); },
                postComment: function (n, b) { f.comments.push({ n: n, body: b }); }
            };
        },
        getPr: function (r, n) { return JSON.stringify((o.prByNumber || {})[n] || { state: 'OPEN' }); },
        listOpenPrs: function () { return JSON.stringify(o.prList || []); },
        fetchPrCommentList: function (r, n) { return (o.commentsByPr || {})[n] || []; },
        closeIssue: function (r, n, comment) {
            f.closedIssues.push(n);
            if (comment) f.comments.push({ n: n, body: comment });
        },
        closePr: function (r, n, comment) {
            f.closedPrs.push(n);
            if (comment) f.comments.push({ n: n, body: comment });
        },
        dropOpenPrsCache: function () { f.cacheDropped = true; }
    };
    return f;
}

function itRule(id) {
    return { id: id, localAction: id.replace(/-(\w)/g, function (m, c) { return '_' + c; }), source: 'github' };
}

var IT_MEMBERS = [
    { pr: 10, issue: 5, sha: 'aaa1111111', branch: 'ai/gh-10' },
    { pr: 11, issue: 6, sha: 'bbb2222222', branch: 'ai/gh-11' },
    { pr: 13, issue: 8, sha: 'ccc3333333', branch: 'ai/gh-13' }
];

suite('IT-1 (gh-1632): assemble → merge → settle (green train landing)', function () {

    test('assembly folds 3 approved PRs oldest-first onto ai/train-10-* with the freeze labels', function () {
        var f = itFixture({
            prList: [
                itPrItem(13, ['pr_approved'], { branch: 'ai/gh-13' }),
                itPrItem(10, ['pr_approved'], { branch: 'ai/gh-10' }),
                itPrItem(11, ['pr_approved'], { branch: 'ai/gh-11' })
            ],
            prByNumber: {
                10: { number: 10, state: 'OPEN', head: { ref: 'ai/gh-10', sha: 'aaa1111111' }, base: { ref: 'main' }, body: 'Closes #5' },
                11: { number: 11, state: 'OPEN', head: { ref: 'ai/gh-11', sha: 'bbb2222222' }, base: { ref: 'main' }, body: 'Closes #6' },
                13: { number: 13, state: 'OPEN', head: { ref: 'ai/gh-13', sha: 'ccc3333333' }, base: { ref: 'main' }, body: 'Closes #8' }
            },
            execResponses: [
                { match: "/branches/'main' --jq", out: '1c700c714016dc7775d265dbbc84e317f8096ce8' },
                { match: '/git/refs -X POST', out: '{"ref":"refs/heads/ai/train-10-1c700c7"}' },
                { match: '/merges -X POST', out: '{"sha":"folded"}' },
                { match: '/pulls -X POST', out: '{"number":50}' }
            ]
        });
        var processed = [];
        itMta.handleAssembleMergeTrainAction(f.deps, itRule('assemble-merge-train'), {}, IT_REPO, { key: 'pr-10', prNumber: 10 }, 'pr-10', processed);
        assert.deepEqual(processed, ['pr-10']);
        assert.equal(f.labels.filter(function (l) { return l.indexOf(':in_merge_train') !== -1; }).length, 3,
            'every folded member frozen');
        assert.equal(f.removed.length, 0, 'pr_approved never stripped at assembly');
        var trainLabels = f.labels.filter(function (l) { return l.indexOf('50:') === 0; }).sort().join(',');
        assert.contains(trainLabels, '50:merge_train');
        assert.contains(trainLabels, '50:pr_approved');
        assert.contains(trainLabels, '50:ai_pr_reviewed');
        var prCmd = f.commands.filter(function (c) { return c.indexOf('/pulls -X POST') !== -1; })[0];
        assert.ok(prCmd.indexOf('ai/train-10-1c700c7') !== -1);
        assert.ok(prCmd.indexOf('Closes #5') !== -1);
        assert.ok(f.cacheDropped, 'the open-PR cache is dropped so the same tick sees the train');
    });

    test('≤1 eligible approved PR is a no-op (AC1: the single-PR fast path is untouched)', function () {
        var f = itFixture({
            prList: [itPrItem(10, ['pr_approved'], { branch: 'ai/gh-10' })],
            prByNumber: { 10: { number: 10, state: 'OPEN', head: { ref: 'ai/gh-10', sha: 'aaa1111111' }, base: { ref: 'main' } } },
            execResponses: [{ match: "/branches/'main' --jq", out: 'abc' }]
        });
        var processed = [];
        itMta.handleAssembleMergeTrainAction(f.deps, itRule('assemble-merge-train'), {}, IT_REPO, { key: 'pr-10' }, 'pr-10', processed);
        assert.deepEqual(processed, [], 'nothing processed');
        assert.equal(f.commands.filter(function (c) { return c.indexOf('-X POST') !== -1; }).length, 0,
            'no branch cut, no PR opened');
        assert.equal(f.labels.length, 0);
    });

    test('settlement on merge: members closed with the train comment, issues closed, branches deleted', function () {
        var f = itFixture({
            prByNumber: {
                50: {
                    number: 50, state: 'MERGED', merged: true,
                    merge_commit_sha: 'feedc0defeedc0de',
                    head: { ref: 'ai/train-10-1c700c7' },
                    body: itManifestBody(IT_MEMBERS)
                },
                10: { number: 10, state: 'OPEN', head: { ref: 'ai/gh-10', sha: 'aaa1111111' },
                    labels: [{ name: 'pr_approved' }, { name: 'in_merge_train' }] },
                11: { number: 11, state: 'OPEN', head: { ref: 'ai/gh-11', sha: 'bbb2222222' },
                    labels: [{ name: 'pr_approved' }, { name: 'in_merge_train' }] },
                13: { number: 13, state: 'OPEN', head: { ref: 'ai/gh-13', sha: 'ccc3333333' },
                    labels: [{ name: 'pr_approved' }, { name: 'in_merge_train' }] }
            }
        });
        var ticket = { prNumber: 50, labels: [{ name: 'merge_train' }, { name: 'pr_approved' }] };
        var outcome = itMta.settleMergedTrainForOutcome(f.deps, IT_REPO, ticket, 'merged');
        assert.equal(outcome, 'merged');
        assert.deepEqual(f.closedPrs.sort(), [10, 11, 13]);
        var closeComments = f.comments.filter(function (c) { return c.n !== 50; });
        assert.ok(closeComments.every(function (c) { return c.body.indexOf('Merged via train PR #50') !== -1; }));
        assert.contains(closeComments[0].body, 'feedc0de');
        assert.deepEqual(f.closedIssues.sort(), [5, 6, 8], 'linked issues closed (Done)');
        assert.deepEqual(f.removed.sort(), ['10:in_merge_train', '11:in_merge_train', '13:in_merge_train']);
        var del = f.commands.filter(function (c) { return c.indexOf('-X DELETE') !== -1; });
        assert.equal(del.length, 4, '3 member branches + the train branch');
    });

    test('a non-train merge outcome never settles (solo merge unchanged)', function () {
        var f = itFixture({});
        var ticket = { prNumber: 10, labels: [{ name: 'pr_approved' }] };
        itMta.settleMergedTrainForOutcome(f.deps, IT_REPO, ticket, 'merged');
        assert.deepEqual(f.closedPrs, [], 'no member closes on a solo merge');
        assert.equal(f.commands.length, 0);
    });

    test('a red train does NOT settle — the combined rework loop owns it (AC5)', function () {
        var f = itFixture({
            prByNumber: { 50: { number: 50, state: 'OPEN', body: itManifestBody(IT_MEMBERS) } }
        });
        var ticket = { prNumber: 50, labels: [{ name: 'merge_train' }] };
        itMta.settleMergedTrainForOutcome(f.deps, IT_REPO, ticket, 'failed');
        assert.deepEqual(f.closedPrs, [], 'members stay frozen through a red train');
        assert.deepEqual(f.removed, []);
    });
});

suite('IT-3 (gh-1632): orphan freeze recovery mid-flight', function () {

    test('a frozen PR no open train lists is stripped + commented; manifest members stay frozen', function () {
        var f = itFixture({
            prList: [
                itPrItem(10, ['pr_approved', 'in_merge_train'], { branch: 'ai/gh-10' }),
                itPrItem(99, ['in_merge_train'], { branch: 'ai/gh-99' }),
                itPrItem(50, ['merge_train', 'pr_approved', 'ai_pr_reviewed'], { branch: 'ai/train-10-x' })
            ],
            prByNumber: {
                50: { number: 50, state: 'OPEN', head: { ref: 'ai/train-10-x' }, body: itManifestBody([{ pr: 10, issue: 5, sha: 'aaa1111111', branch: 'ai/gh-10' }]) }
            }
        });
        var processed = [];
        itMta.handleSweepOrphanInMergeTrainAction(f.deps, itRule('sweep-orphan-in-merge-train'), {}, IT_REPO, { key: 'pr-99' }, 'pr-99', processed);
        assert.deepEqual(f.removed, ['99:in_merge_train'], 'only the orphan is stripped');
        assert.ok(f.comments.some(function (c) { return c.n === 99; }));
        assert.ok(!f.comments.some(function (c) { return c.n === 10; }), 'the in-train member is untouched');
        assert.deepEqual(processed, ['pr-99']);
    });

    test('zero orphans: the sweep is a quiet no-op', function () {
        var f = itFixture({
            prList: [
                itPrItem(10, ['in_merge_train'], { branch: 'ai/gh-10' }),
                itPrItem(50, ['merge_train', 'pr_approved', 'ai_pr_reviewed'], { branch: 'ai/train-10-x' })
            ],
            prByNumber: { 50: { number: 50, state: 'OPEN', head: { ref: 'ai/train-10-x' }, body: itManifestBody([{ pr: 10, issue: 5, sha: 'aaa1111111', branch: 'ai/gh-10' }]) } }
        });
        var processed = [];
        itMta.handleSweepOrphanInMergeTrainAction(f.deps, itRule('sweep-orphan-in-merge-train'), {}, IT_REPO, { key: 'pr-10' }, 'pr-10', processed);
        assert.deepEqual(processed, []);
        assert.deepEqual(f.removed, []);
    });
});

suite('IT-2 (gh-1632): human eviction reconciles the train (AC4)', function () {

    test('a member a human blocked evicts → the train dissolves, members unfrozen (pr_approved kept)', function () {
        var f = itFixture({
            prList: [
                itPrItem(10, ['pr_approved', 'in_merge_train'], { branch: 'ai/gh-10' }),
                itPrItem(11, ['pr_approved', 'in_merge_train', 'blocked'], { branch: 'ai/gh-11' }),
                itPrItem(50, ['merge_train', 'pr_approved', 'ai_pr_reviewed'], { branch: 'ai/train-10-1c700c7' })
            ],
            prByNumber: {
                50: { number: 50, state: 'OPEN', head: { ref: 'ai/train-10-1c700c7' }, body: itManifestBody(IT_MEMBERS.slice(0, 2)) },
                10: { number: 10, state: 'OPEN', head: { ref: 'ai/gh-10', sha: 'aaa1111111' }, labels: [{ name: 'pr_approved' }, { name: 'in_merge_train' }] },
                11: { number: 11, state: 'OPEN', head: { ref: 'ai/gh-11', sha: 'bbb2222222' }, labels: [{ name: 'pr_approved' }, { name: 'in_merge_train' }, { name: 'blocked' }] }
            }
        });
        var processed = [];
        itMta.handleReconcileTrainMembersAction(f.deps, itRule('reconcile-train-members'), {}, IT_REPO, { key: 'pr-10' }, 'pr-10', processed);
        assert.deepEqual(processed, ['pr-10']);
        assert.deepEqual(f.closedPrs, [50], 'the train PR is closed for a rebuild');
        assert.deepEqual(f.removed.sort(), ['10:in_merge_train', '11:in_merge_train']);
        var cd = f.comments.filter(function (c) { return c.body.indexOf(itMergeTrainMod.COLDOWN_MARKER) !== -1; });
        assert.equal(cd.length, 0, 'a rebuild stamps NO cooldown (only stuck dissolutions do)');
    });

    test('a human push on a member (head moved) evicts it the same way', function () {
        var f = itFixture({
            prList: [
                itPrItem(10, ['pr_approved', 'in_merge_train'], { branch: 'ai/gh-10' }),
                itPrItem(50, ['merge_train', 'pr_approved', 'ai_pr_reviewed'], { branch: 'ai/train-10-1c700c7' })
            ],
            prByNumber: {
                50: { number: 50, state: 'OPEN', head: { ref: 'ai/train-10-1c700c7' }, body: itManifestBody([{ pr: 10, issue: 5, sha: 'aaa1111111', branch: 'ai/gh-10' }]) },
                10: { number: 10, state: 'OPEN', head: { ref: 'ai/gh-10', sha: '9999999' }, labels: [{ name: 'pr_approved' }, { name: 'in_merge_train' }] }
            }
        });
        var processed = [];
        itMta.handleReconcileTrainMembersAction(f.deps, itRule('reconcile-train-members'), {}, IT_REPO, { key: 'pr-10' }, 'pr-10', processed);
        assert.deepEqual(processed, ['pr-10']);
        assert.deepEqual(f.closedPrs, [50]);
    });

    test('a clean manifest keeps the train (no eviction, no closure)', function () {
        var f = itFixture({
            prList: [
                itPrItem(10, ['pr_approved', 'in_merge_train'], { branch: 'ai/gh-10' }),
                itPrItem(50, ['merge_train', 'pr_approved', 'ai_pr_reviewed'], { branch: 'ai/train-10-1c700c7' })
            ],
            prByNumber: {
                50: { number: 50, state: 'OPEN', head: { ref: 'ai/train-10-1c700c7' }, body: itManifestBody([{ pr: 10, issue: 5, sha: 'aaa1111111', branch: 'ai/gh-10' }]) },
                10: { number: 10, state: 'OPEN', head: { ref: 'ai/gh-10', sha: 'aaa1111111' }, labels: [{ name: 'pr_approved' }, { name: 'in_merge_train' }] }
            }
        });
        var processed = [];
        itMta.handleReconcileTrainMembersAction(f.deps, itRule('reconcile-train-members'), {}, IT_REPO, { key: 'pr-10' }, 'pr-10', processed);
        assert.deepEqual(processed, []);
        assert.deepEqual(f.closedPrs, []);
        assert.deepEqual(f.removed, []);
    });
});

suite('IT-4 (gh-1632): stuck-train dissolution + tuple cooldown', function () {

    test('a stuck train (validation_failed + rework-loop-escalated) dissolves with a cooldown stamp', function () {
        var f = itFixture({
            prList: [
                itPrItem(50, ['merge_train', 'pr_approved', 'validation_failed', 'rework-loop-escalated'], { branch: 'ai/train-10-1c700c7' }),
                itPrItem(10, ['pr_approved', 'in_merge_train'], { branch: 'ai/gh-10' }),
                itPrItem(11, ['pr_approved', 'in_merge_train'], { branch: 'ai/gh-11' })
            ],
            prByNumber: {
                50: { number: 50, state: 'OPEN', head: { ref: 'ai/train-10-1c700c7' }, body: itManifestBody(IT_MEMBERS.slice(0, 2)) }
            }
        });
        var processed = [];
        itMta.handleDissolveStuckTrainAction(f.deps, itRule('dissolve-stuck-train'), {}, IT_REPO, { key: 'pr-50' }, 'pr-50', processed);
        assert.deepEqual(processed, ['pr-50']);
        assert.deepEqual(f.closedPrs, [50]);
        assert.deepEqual(f.removed.sort(), ['10:in_merge_train', '11:in_merge_train']);
        assert.equal(f.labels.join(',').indexOf('pr_approved'), -1, 'pr_approved stays sticky through dissolution');
        var cd = f.comments.filter(function (c) { return c.body.indexOf(itMergeTrainMod.COLDOWN_MARKER) !== -1; });
        assert.equal(cd.length, 1);
        assert.equal(cd[0].n, 10, 'the cooldown lands on the oldest member');
        assert.contains(cd[0].body, '10,11');
        var del = f.commands.filter(function (c) { return c.indexOf('-X DELETE') !== -1; });
        assert.equal(del.length, 1, 'only the train branch is deleted');
    });

    test('handleDissolveStuckTrainAction refuses to dissolve a healthy fresh train PR (action-time belt)', function () {
        var f = itFixture({
            prList: [
                itPrItem(50, ['merge_train', 'pr_approved', 'ai_pr_reviewed'], { branch: 'ai/train-10-1c700c7' }),
                itPrItem(10, ['pr_approved', 'in_merge_train'], { branch: 'ai/gh-10' }),
                itPrItem(11, ['pr_approved', 'in_merge_train'], { branch: 'ai/gh-11' })
            ],
            prByNumber: {
                50: { number: 50, state: 'OPEN', labels: [{ name: 'merge_train' }, { name: 'pr_approved' }], head: { ref: 'ai/train-10-1c700c7' }, body: itManifestBody(IT_MEMBERS.slice(0, 2)) }
            }
        });
        var processed = [];
        itMta.handleDissolveStuckTrainAction(f.deps, itRule('dissolve-stuck-train'), {}, IT_REPO, { key: 'pr-50' }, 'pr-50', processed);
        assert.deepEqual(processed, [], 'healthy train is never dissolved');
        assert.deepEqual(f.closedPrs, []);
        assert.deepEqual(f.removed, []);
    });

    test('the cooled-down identical tuple does NOT immediately re-train', function () {
        var f = itFixture({
            prList: [
                itPrItem(10, ['pr_approved'], { branch: 'ai/gh-10' }),
                itPrItem(11, ['pr_approved'], { branch: 'ai/gh-11' })
            ],
            prByNumber: {
                10: { number: 10, state: 'OPEN', head: { ref: 'ai/gh-10', sha: 'aaa1111111' }, base: { ref: 'main' } },
                11: { number: 11, state: 'OPEN', head: { ref: 'ai/gh-11', sha: 'bbb2222222' }, base: { ref: 'main' } }
            },
            commentsByPr: {
                10: [{ body: itMergeTrainMod.cooldownMarkerLine('10,11', new Date().toISOString()) + ' — the merge train #50 (stuck train) was dissolved', user: { login: 'dmtools-factory-bot[bot]' } }]
            },
            execResponses: [{ match: "/branches/'main' --jq", out: '1c700c7' }],
            jobParams: { machineAuthor: 'ai-teammate,dmtools-factory-bot' }
        });
        var processed = [];
        itMta.handleAssembleMergeTrainAction(f.deps, itRule('assemble-merge-train'), {}, IT_REPO, { key: 'pr-10' }, 'pr-10', processed);
        assert.deepEqual(processed, [], 'cooled-down tuple never re-assembles inside the window');
        assert.equal(f.labels.length, 0);
    });

    test('a DIFFERENT tuple re-assembles freely (cooldown is per member set)', function () {
        var f = itFixture({
            prList: [
                itPrItem(10, ['pr_approved'], { branch: 'ai/gh-10' }),
                itPrItem(12, ['pr_approved'], { branch: 'ai/gh-12' })
            ],
            prByNumber: {
                10: { number: 10, state: 'OPEN', head: { ref: 'ai/gh-10', sha: 'aaa1111111' }, base: { ref: 'main' } },
                12: { number: 12, state: 'OPEN', head: { ref: 'ai/gh-12', sha: 'ddd4444444' }, base: { ref: 'main' } }
            },
            commentsByPr: {
                10: [{ body: itMergeTrainMod.cooldownMarkerLine('10,11', new Date().toISOString()), user: { login: 'machine' } }]
            },
            jobParams: { machineAuthor: 'machine' },
            execResponses: [
                { match: "/branches/'main' --jq", out: '1c700c7' },
                { match: '/git/refs -X POST', out: '{"ref":"refs/heads/ai/train-10-1c700c7"}' },
                { match: '/merges -X POST', out: '{"sha":"folded"}' },
                { match: '/pulls -X POST', out: '{"number":51}' }
            ]
        });
        var processed = [];
        itMta.handleAssembleMergeTrainAction(f.deps, itRule('assemble-merge-train'), {}, IT_REPO, { key: 'pr-10' }, 'pr-10', processed);
        assert.deepEqual(processed, ['pr-10'], 'a different member set re-trains immediately');
        assert.ok(f.labels.indexOf('10:in_merge_train') !== -1);
        assert.ok(f.labels.indexOf('12:in_merge_train') !== -1);
    });
});


suite('IT-6 (gh-1632 owner): the mergeBot settlement adapter', function () {

    test('settleMergedTrainForMergeBot: non-train PRs are a no-op', function () {
        assert.equal(itMta.settleMergedTrainForMergeBot(
            { owner: 'o', name: 'r', jobParams: {} },
            { number: 1, labels: [{ name: 'pr_approved' }] }), false,
            'a non-train merged PR never triggers settlement');
        assert.equal(itMta.settleMergedTrainForMergeBot(
            { owner: 'o', name: 'r', jobParams: {} }, null), false,
            'no PR payload → no settlement');
        // a run without say: the fault warn degrades silently, never throws
        var r = itMta.settleMergedTrainForMergeBot(
            { owner: 'o', name: 'r', jobParams: {} },
            { number: 50, labels: [{ name: 'merge_train' }], body: 'x' });
        assert.equal(r, true);
    });

    test('settleMergedTrainForMergeBot: a globals fault is surfaced via say, never thrown', function () {
        var mtaThrowing = loadModule('js/sm/mergeTrainActions.js', makeRequire({
            './mergeTrain.js': loadModule('js/sm/mergeTrain.js', makeRequire({}), {}),
            './mergeTrainNaming.js': loadModule('js/sm/mergeTrainNaming.js', makeRequire({}), {}),
            '../common/mcpParse.js': loadModule('js/common/mcpParse.js', makeRequire({}), {}),
            '../common/machineAuthor.js': loadModule('js/common/machineAuthor.js', makeRequire({}), {}),
            '../common/prTerminalState.js': loadModule('js/common/prTerminalState.js', makeRequire({}), {}),
            '../factory/token_usage.js': loadModule('js/factory/token_usage.js', makeRequire({}), {}),
            '../common/guestTransplant.js': loadModule('js/common/guestTransplant.js', makeRequire({
                './machineAuthor.js': loadModule('js/common/machineAuthor.js', makeRequire({}), {}),
                './trustedActors.js': loadModule('js/common/trustedActors.js', makeRequire({
                    './machineAuthor.js': loadModule('js/common/machineAuthor.js', makeRequire({}), {})
                }), {})
            }), {})
        }), {
            github_get_pr: function () { throw new Error('api down'); }
        });
        var said = [];
        var r = mtaThrowing.settleMergedTrainForMergeBot(
            { owner: 'o', name: 'r', jobParams: {}, say: function (m) { said.push(m); } },
            { number: 50, labels: [{ name: 'merge_train' }], body: 'x' });
        assert.equal(r, true, 'the carrier PR enters settlement');
        assert.ok(said.some(function (m) {
            return m.indexOf('merge-train settlement failed') !== -1 ||
                m.indexOf('settlement (merge bot) fault') !== -1;
        }), 'the fault surfaces through run.say — never thrown into the merge flow');
    });

    test('githubGlobalsIo: the shape settlement consumes (log fallback + passthrough)', function () {
        var io = itMta.githubGlobalsIo({ machineAuthor: 'm' }, undefined);
        assert.equal(io.dry, false);
        assert.deepEqual(io.jobParams, { machineAuthor: 'm' });
        assert.equal(typeof io.log, 'function');
        io.log('quiet fallback'); // no say → silent no-op
        assert.deepEqual(io.fetchPrCommentList(), []);
        var heard = [];
        var io2 = itMta.githubGlobalsIo({}, function (m) { heard.push(m); });
        io2.log('heard');
        assert.deepEqual(heard, ['heard']);
    });
});
