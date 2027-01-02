/* Unit tests for js/sm/mergeTrain.js — the merge-train assembly/freeze core (gh-1632). */
/* global loadModule, assert, test, suite, makeRequire */

var mtGuestTransplant = loadModule('js/common/guestTransplant.js', makeRequire({
    './machineAuthor.js': loadModule('js/common/machineAuthor.js', makeRequire({}), {}),
    './trustedActors.js': loadModule('js/common/trustedActors.js', makeRequire({
        './machineAuthor.js': loadModule('js/common/machineAuthor.js', makeRequire({}), {})
    }), {})
}), {});

function mtLoadMergeTrain() {
    return loadModule('js/sm/mergeTrain.js', makeRequire({
        '../common/guestTransplant.js': mtGuestTransplant,
    './mergeTrainNaming.js': loadModule('js/sm/mergeTrainNaming.js', makeRequire({}), {}),
        '../common/machineAuthor.js': loadModule('js/common/machineAuthor.js', makeRequire({}), {}),
        '../common/checkRunStamp.js': loadModule('js/common/checkRunStamp.js', makeRequire({
            '../factory/token_usage.js': loadModule('js/factory/token_usage.js', makeRequire({}), {})
        }), {})
    }), {});
}

var mtModule = mtLoadMergeTrain();

/** The stubbed exec response for a command, or null (empty output — the default). */
function execResponseFor(opts, command) {
    var responses = (opts && opts.execResponses) || [];
    for (var i = 0; i < responses.length; i++) {
        var r = responses[i];
        if (command.indexOf(r.match) !== -1) return r;
    }
    return null;
}

/** Live frozen PR payloads matching signed members (the settle cross-check probe, gh-1632). */
function frozenLiveBy(members) {
    var live = {};
    (members || []).forEach(function (m) {
        live[m.pr] = { number: m.pr, state: 'OPEN',
            labels: [{ name: 'pr_approved' }, { name: 'in_merge_train' }],
            head: { ref: m.branch, sha: m.sha } };
    });
    return live;
}

function pr(n, labels, extra) {
    var p = {
        number: n,
        labels: (labels || []).map(function (l) { return { name: l }; }),
        state: 'OPEN',
        draft: false,
        branch: 'ai/gh-' + n
    };
    Object.keys(extra || {}).forEach(function (k) { p[k] = extra[k]; });
    return p;
}

suite('mergeTrain: pure core (gh-1632)', function () {

    test('constants carry the ticket-mandated label and branch vocabulary', function () {
        assert.equal(mtModule.MEMBER_LABEL, 'in_merge_train');
        assert.equal(mtModule.TRAIN_LABEL, 'merge_train');
        assert.equal(mtModule.TRAIN_BRANCH_PREFIX, 'ai/train-');
    });

    test('trainBranchName: ai/train-<firstPr>-<shortSha> (7-char sha)', function () {
        assert.equal(mtModule.trainBranchName(10, '1c700c714016dc7775d265dbbc84e317f8096ce8'), 'ai/train-10-1c700c7');
        assert.equal(mtModule.shortSha('1c700c714016dc7775d265dbbc84e317f8096ce8'), '1c700c7');
        assert.equal(mtModule.shortSha(null), '');
        assert.equal(mtModule.trainBranchName(5, ''), 'ai/train-5-');
    });

    test('isTrainBranch / isTrainPr: branch prefix OR merge_train label', function () {
        assert.equal(mtModule.isTrainBranch('ai/train-10-abc1234'), true);
        assert.equal(mtModule.isTrainBranch('ai/gh-10'), false);
        assert.equal(mtModule.isTrainBranch(null), false);
        assert.equal(mtModule.isTrainPr(pr(10, ['pr_approved'])), false);
        assert.equal(mtModule.isTrainPr(pr(50, ['pr_approved', 'merge_train'])), true);
        assert.equal(mtModule.isTrainPr(pr(51, [], { branch: 'ai/train-10-abc1234' })), true);
        assert.equal(mtModule.isTrainPr(null), false);
    });

    test('buildManifest + parseManifestFromBody round-trip the signed marker', function () {
        var members = [
            { pr: 10, issue: 5, sha: 'aaa1111', branch: 'ai/gh-10' },
            { pr: 11, issue: 6, sha: 'bbb2222', branch: 'ai/gh-11' }
        ];
        var marker = mtModule.manifestMarker(members);
        assert.ok(marker.indexOf('<!-- dmtools-merge-train: ') === 0, 'marker is an HTML comment');
        assert.ok(marker.indexOf('-->') !== -1);
        var parsed = mtModule.parseManifestFromBody('hello\n' + marker + '\nbye');
        assert.deepEqual(parsed, members);
        assert.equal(mtModule.parseManifestFromBody('no marker here'), null);
        assert.equal(mtModule.parseManifestFromBody(null), null);
        assert.equal(mtModule.parseManifestFromBody('<!-- dmtools-merge-train: not-json -->'), null);
    });

    test('buildTrainPrBody: [train] title prefix, Closes #issue lines + manifest', function () {
        var members = [
            { pr: 10, issue: 5, sha: 'aaa1111', branch: 'ai/gh-10' },
            { pr: 11, issue: null, sha: 'bbb2222', branch: 'fix/x' }
        ];
        var body = mtModule.buildTrainPrBody(members);
        assert.contains(body, 'Closes #5');
        assert.contains(body, mtModule.manifestMarker(members));
        assert.notContains(body, 'Closes #null', 'members without a linked issue get no Closes line');
        assert.equal(mtModule.trainPrTitle(members), '[train] #10 + #11');
    });

    test('memberTuple: sorted csv of member pr numbers (cooldown identity)', function () {
        assert.equal(mtModule.memberTuple([{ pr: 13 }, { pr: 10 }, { pr: 11 }]), '10,11,13');
        assert.equal(mtModule.memberTuple([]), '');
    });

    test('cooldown marker line + parse (login-authenticated)', function () {
        var line = mtModule.cooldownMarkerLine('10,11,13', '2026-01-01T00:00:00.000Z');
        assert.contains(line, mtModule.COLDOWN_MARKER);
        assert.contains(line, '10,11,13');
        var bodies = [
            { body: line, user: { login: 'machine-bot' } },
            { body: 'unrelated', user: { login: 'machine-bot' } }
        ];
        var marks = mtModule.parseCooldownMarkers(bodies, ['machine-bot']);
        assert.equal(marks.length, 1);
        assert.equal(marks[0].tuple, '10,11,13');
        assert.equal(marks[0].at, '2026-01-01T00:00:00.000Z');
        var withDissolveSuffix = mtModule.cooldownMarkerLine('10,11', '2026-01-01T00:00:00.000Z') +
            ' — the merge train #50 (stuck train (validation_failed + rework-loop-escalated)) was dissolved';
        var appMarks = mtModule.parseCooldownMarkers([
            { body: withDissolveSuffix, user: { login: 'dmtools-factory-bot[bot]' } }
        ], ['ai-teammate', 'dmtools-factory-bot']);
        assert.equal(appMarks.length, 1, 'real dissolve() suffix + GitHub App [bot] login parses');
        assert.equal(appMarks[0].tuple, '10,11');
        assert.equal(appMarks[0].at, '2026-01-01T00:00:00.000Z');
        assert.deepEqual(mtModule.parseCooldownMarkers([]), []);
        assert.deepEqual(mtModule.parseCooldownMarkers([{ body: 'no marker', user: { login: 'm' } }]), []);
        // machine-login allowlist: a forged marker from another login is ignored
        var forged = mtModule.parseCooldownMarkers([{ body: line, user: { login: 'rando' } }], ['machine-bot']);
        assert.equal(forged.length, 0, 'non-machine markers never count');
        var spoofedDisplayName = mtModule.parseCooldownMarkers([{ body: line, author: { name: 'machine-bot' } }], ['machine-bot']);
        assert.equal(spoofedDisplayName.length, 0, 'display name never authenticates a cooldown marker');
    });

    test('parseCooldownMarkers fails closed when no machine allowlist is given (gh-1632 security)', function () {
        // gh-1632 security: an absent/empty allowlist must trust NO author —
        // an unauthenticated marker can otherwise suppress the train lane.
        var line = mtModule.cooldownMarkerLine('10,11', '2026-01-01T00:00:00.000Z');
        assert.deepEqual(mtModule.parseCooldownMarkers([{ body: line, user: { login: 'machine-bot' } }]), [],
            'no allowlist → no trusted authors');
        assert.deepEqual(mtModule.parseCooldownMarkers([{ body: line, user: { login: 'machine-bot' } }], []), [],
            'empty allowlist → no trusted authors');
    });

    test('planAssembly consults the cooldown allowlist and fails closed (gh-1632 security)', function () {
        var line = mtModule.cooldownMarkerLine('10,11', '2026-01-01T00:00:00.000Z');
        var now = Date.UTC(2026, 0, 1, 1, 0); // 1h after the marker — inside a 360min window
        var cands = [pr(10, ['pr_approved'], { branch: 'ai/gh-10', headSha: 'aaa1111111' }),
                     pr(11, ['pr_approved'], { branch: 'ai/gh-11', headSha: 'bbb2222222' })];
        var base = { candidates: cands, baseBranch: 'main', baseHeadSha: '1c700c714016dc7775d265dbbc84e317f8096ce8',
            now: now, cooldownMin: 360 };
        var rando = mtModule.planAssembly(Object.assign({}, base, {
            cooldownBodies: [{ body: line, user: { login: 'rando' } }], cooldownLogins: ['machine-bot'] }));
        assert.equal(rando.action, 'assemble', 'a non-machine marker never suppresses assembly');
        var noList = mtModule.planAssembly(Object.assign({}, base, {
            cooldownBodies: [{ body: line, user: { login: 'machine-bot' } }], cooldownLogins: [] }));
        assert.equal(noList.action, 'assemble', 'an empty allowlist fails closed — nobody is trusted');
        var byMachine = mtModule.planAssembly(Object.assign({}, base, {
            cooldownBodies: [{ body: line, user: { login: 'machine-bot' } }], cooldownLogins: ['machine-bot'] }));
        assert.equal(byMachine.action, 'skip');
        assert.equal(byMachine.reason, 'cooldown', 'a genuine machine marker still suppresses');
    });

    test('isSafeTrainBranch: the manifest/delete branch allowlist (gh-1632 security)', function () {
        assert.equal(mtModule.isSafeTrainBranch('ai/gh-10'), true);
        assert.equal(mtModule.isSafeTrainBranch('ai/train-10-1c700c7'), true);
        assert.equal(mtModule.isSafeTrainBranch('ai/gh-10/sub_dir.v2'), true);
        assert.equal(mtModule.isSafeTrainBranch('main'), false, 'settlement may never touch main');
        assert.equal(mtModule.isSafeTrainBranch('a$(reboot)b'), false);
        assert.equal(mtModule.isSafeTrainBranch('ai/gh-10`id`'), false);
        assert.equal(mtModule.isSafeTrainBranch('"ai/gh-10; reboot'), false);
        assert.equal(mtModule.isSafeTrainBranch(null), false);
    });

    test('parseManifestFromBody: only integer ids, hex shas and train-family branches survive (gh-1632 security)', function () {
        var membersIn = [
            { pr: 10, issue: 5, sha: 'aaa1111111', branch: 'ai/gh-10' },
            { pr: 11.5, sha: 'bbb2222222', branch: 'ai/gh-11' },
            { pr: 12, issue: 'nope', sha: 'ccc3333333', branch: 'ai/gh-12' },
            { pr: 13, sha: 'ddd4444444', branch: 'main' },
            { pr: 14, sha: 'eee5555555', branch: 'a$(reboot)b' },
            { pr: 15, sha: 'not-hex!', branch: 'ai/train-15-abc1234' },
            { pr: 16, branch: 'ai/gh-16' }
        ];
        var body = 'x\n<!-- dmtools-merge-train: ' + JSON.stringify({ members: membersIn }) + ' -->';
        var members = mtModule.parseManifestFromBody(body);
        assert.deepEqual(members.map(function (m) { return m.pr; }), [10, 16],
            'manifest-edit hardening: only well-formed train members survive');
    });

    test('cooldownActive: within the window blocks the identical tuple only', function () {
        var now = Date.UTC(2026, 0, 1, 1, 0); // 1h after the marker
        var marks = [{ tuple: '10,11,13', at: '2026-01-01T00:00:00.000Z' }];
        assert.equal(mtModule.cooldownActive(marks, '10,11,13', now, 360), true, '1h < 6h window');
        assert.equal(mtModule.cooldownActive(marks, '10,12', now, 360), false, 'a different tuple is never cooled down');
        assert.equal(mtModule.cooldownActive(marks, '10,11,13', now + 6 * 3600 * 1000, 360), false, 'past the window');
        assert.equal(mtModule.cooldownActive([], '10,11,13', now, 360), false);
        assert.equal(mtModule.cooldownActive([{ tuple: 'x', at: 'garbage' }], 'x', now, 360), false, 'unparsable stamp never cools');
    });

    test('eligibleMembers: approved + open + not frozen/in-flight/parked/blocked', function () {
        var list = [
            pr(10, ['pr_approved']),
            pr(11, ['pr_approved', 'in_merge_train']),
            pr(12, ['pr_approved', 'ai_validating']),
            pr(13, ['pr_approved', 'validation_failed']),
            pr(14, ['pr_approved', 'blocked']),
            pr(15, ['pr_approved'], { draft: true }),
            pr(16, ['ai_validated']),
            pr(17, ['pr_approved', 'merge_train']),
            pr(18, ['pr_approved', 'agent:skip']),
            pr(19, ['pr_approved', 'rework-loop-escalated']),
            pr(20, ['pr_approved'], { state: 'CLOSED' })
        ];
        var out = mtModule.eligibleMembers(list);
        assert.deepEqual(out.map(function (p) { return p.number; }), [10],
            'only the clean approved PR is eligible');
    });

    test('orderFifo: blocker tier first, then FIFO within a tier, low sinks', function () {
        var pl = { blocker: 'priority_blocker', medium: 'priority_medium', low: 'priority_low' };
        var out = mtModule.orderFifo([
            pr(30, ['pr_approved', 'priority_low']),
            pr(12, ['pr_approved']),
            pr(20, ['pr_approved', 'priority_blocker']),
            pr(10, ['pr_approved'])
        ], pl);
        assert.deepEqual(out.map(function (p) { return p.number; }), [20, 10, 12, 30],
            'blocker preempts; medium/no-label FIFO; low sinks');
    });

    test('planAssembly: <2 eligible members is a no-op (single-PR fast path, AC1)', function () {
        var plan = mtModule.planAssembly({ candidates: [pr(10, ['pr_approved'])], baseBranch: 'main' });
        assert.equal(plan.action, 'skip');
        assert.equal(plan.reason, 'fewer-than-two');
        var empty = mtModule.planAssembly({ candidates: [], baseBranch: 'main' });
        assert.equal(empty.action, 'skip');
    });

    test('planAssembly: an already-open train PR skips re-assembly (max 1 per base)', function () {
        var plan = mtModule.planAssembly({
            candidates: [pr(10, ['pr_approved']), pr(11, ['pr_approved'])],
            openTrainPr: { number: 50 }
        });
        assert.equal(plan.action, 'skip');
        assert.equal(plan.reason, 'train-already-open');
    });

    test('planAssembly: cooled-down identical tuple skips assembly', function () {
        var now = Date.UTC(2026, 0, 1, 1, 0);
        var plan = mtModule.planAssembly({
            candidates: [
                pr(10, ['pr_approved'], { headSha: 'aaa1111111' }),
                pr(11, ['pr_approved'], { headSha: 'bbb2222222' }),
                pr(13, ['pr_approved'], { headSha: 'ccc3333333' })
            ],
            now: now,
            cooldownMin: 360,
            cooldownBodies: [{ body: mtModule.cooldownMarkerLine('10,11,13', '2026-01-01T00:00:00.000Z'), user: { login: 'm' } }],
            cooldownLogins: ['m']
        });
        assert.equal(plan.action, 'skip');
        assert.equal(plan.reason, 'cooldown');
        assert.equal(plan.tuple, '10,11,13');
    });

    test('planAssembly drops candidates whose branch is outside the train family (gh-1632 security)', function () {
        var ok = pr(10, ['pr_approved'], { branch: 'ai/gh-10', issueNumber: 5, headSha: 'aaa1111111' });
        var ok2 = pr(98, ['pr_approved'], { branch: 'ai/train-98-abc1234', issueNumber: 98, headSha: 'ddd4444444' });
        var hostile = pr(99, ['pr_approved'], { branch: 'a$(reboot)b', headSha: 'bbb2222222' });
        var plan = mtModule.planAssembly({ candidates: [ok, ok2, hostile], baseBranch: 'main',
            baseHeadSha: '1c700c714016dc7775d265dbbc84e317f8096ce8', now: Date.UTC(2026, 0, 1) });
        assert.equal(plan.action, 'assemble');
        assert.deepEqual(plan.members.map(function (m) { return m.pr; }), [10, 98],
            'a hostile branch name never reaches the manifest or the shell');
        assert.ok(plan.body.indexOf('a$(reboot)b') === -1, 'the manifest never carries the hostile branch');
    });

    test('planAssembly: ≥2 eligible members assemble with branch name + manifest', function () {
        var now = Date.UTC(2026, 0, 1, 0, 0);
        var m10 = pr(10, ['pr_approved'], { branch: 'ai/gh-10', issueNumber: 5, headSha: 'aaa1111111' });
        var m11 = pr(11, ['pr_approved'], { branch: 'ai/gh-11', issueNumber: 6, headSha: 'bbb2222222' });
        var m13 = pr(13, ['pr_approved'], { branch: 'ai/gh-13', issueNumber: 8, headSha: 'ccc3333333' });
        var plan = mtModule.planAssembly({
            candidates: [m10, m11, m13],
            baseBranch: 'main',
            baseHeadSha: '1c700c714016dc7775d265dbbc84e317f8096ce8',
            now: now
        });
        assert.equal(plan.action, 'assemble');
        assert.equal(plan.branch, 'ai/train-10-1c700c7');
        assert.equal(plan.tuple, '10,11,13');
        assert.deepEqual(plan.members.map(function (m) { return m.pr; }), [10, 11, 13]);
        assert.deepEqual(plan.members.map(function (m) { return m.issue; }), [5, 6, 8]);
        assert.deepEqual(plan.members.map(function (m) { return m.sha; }), ['aaa1111111', 'bbb2222222', 'ccc3333333']);
        assert.ok(plan.body.indexOf('Closes #5') !== -1);
        assert.ok(mtModule.parseManifestFromBody(plan.body) !== null, 'body carries the parseable manifest');
    });
});

suite('mergeTrain: eviction + settlement + orphans (pure)', function () {

    var MEMBERS = [
        { pr: 10, issue: 5, sha: 'aaa1111111', branch: 'ai/gh-10' },
        { pr: 11, issue: 6, sha: 'bbb2222222', branch: 'ai/gh-11' }
    ];

    test('memberEvictions: closed / blocked / unapproved / head-moved members are evicted', function () {
        var live = {
            10: pr(10, ['pr_approved', 'in_merge_train'], { headSha: 'aaa1111111' }),
            11: pr(11, ['pr_approved', 'in_merge_train'], { headSha: 'ddd4444444' })
        };
        var ev = mtModule.memberEvictions(MEMBERS, live);
        assert.equal(ev.length, 1);
        assert.equal(ev[0].pr, 11);
        assert.equal(ev[0].reason, 'head-moved');
        // a human added blocked
        var live2 = { 10: pr(10, ['pr_approved', 'in_merge_train', 'blocked'], { headSha: 'aaa1111111' }) };
        var ev2 = mtModule.memberEvictions([MEMBERS[0]], live2);
        assert.deepEqual([ev2[0].pr, ev2[0].reason], [10, 'blocked']);
        // pr_approved removed by a human
        var live3 = { 10: pr(10, ['in_merge_train'], { headSha: 'aaa1111111' }) };
        var ev3 = mtModule.memberEvictions([MEMBERS[0]], live3);
        assert.deepEqual([ev3[0].pr, ev3[0].reason], [10, 'pr-approved-removed']);
        // member PR closed by a human
        var live4 = { 10: pr(10, ['pr_approved', 'in_merge_train'], { state: 'CLOSED', headSha: 'aaa1111111' }) };
        var ev4 = mtModule.memberEvictions([MEMBERS[0]], live4);
        assert.deepEqual([ev4[0].pr, ev4[0].reason], [10, 'closed']);
        // a member missing from the live list is NOT an eviction (probe failed — fail-open to keep)
        var ev5 = mtModule.memberEvictions([MEMBERS[1]], { 10: live[10] });
        assert.deepEqual(ev5, []);
    });

    test('orphanMembers: frozen PRs outside every open train manifest are orphans', function () {
        var frozen = [pr(10, ['in_merge_train']), pr(11, ['in_merge_train']), pr(99, ['in_merge_train'])];
        var orphans = mtModule.orphanMembers(frozen, [{ pr: 10, issue: 5, sha: 'a', branch: 'b' }]);
        assert.deepEqual(orphans.map(function (p) { return p.number; }), [11, 99],
            'only #10 is listed in the open manifest');
        assert.deepEqual(mtModule.orphanMembers(frozen, []).map(function (p) { return p.number; }), [10, 11, 99],
            'no open train → every frozen PR is an orphan');
        assert.deepEqual(mtModule.orphanMembers([], [{ pr: 10 }]), []);
    });

    test('settlement plan: close comment names the train PR + merge sha (squash-only main)', function () {
        var plan = mtModule.settlementPlan(MEMBERS, 50, 'feedc0de');
        assert.equal(plan.length, 2);
        assert.equal(plan[0].pr, 10);
        assert.equal(plan[0].issue, 5);
        assert.contains(plan[0].closeComment, 'Merged via train PR #50');
        assert.contains(plan[0].closeComment, 'feedc0de');
        assert.deepEqual(plan.map(function (p) { return p.branch; }), ['ai/gh-10', 'ai/gh-11']);
    });

    test('trainMembersMarkdown renders the member context for the rework leg', function () {
        var md = mtModule.trainMembersMarkdown(MEMBERS, {
            trainPr: 50,
            failingJobs: ['build', 'unit'],
            diffByPr: { 10: '--- a/f.js\n+++ b/f.js' }
        });
        assert.contains(md, 'train_members');
        assert.contains(md, '#10');
        assert.contains(md, '#11');
        assert.contains(md, '#5');
        assert.contains(md, 'aaa1111111');
        assert.contains(md, 'build');
        assert.contains(md, '--- a/f.js');
        assert.contains(md, 'in_merge_train', 'the doc names the freeze label so the agent can reason about members');
    });
});

suite('mergeTrain: assemble IO (deps-driven)', function () {

    function fixture(opts) {
        var f = {
            commands: [],
            labels: [],
            removedLabels: [],
            comments: [],
            createdPrs: [],
            closedIssues: [],
            closedPrs: [],
            dry: !!(opts && opts.dry)
        };
        f.deps = {
            dry: f.dry,
            jobParams: {},
            log: function () { f.logs = (f.logs || []).concat([].slice.call(arguments)); },
            warn: function () { f.warnings = (f.warnings || []).concat([].slice.call(arguments)); },
            exec: function (c) {
                f.commands.push(c.command);
                if (f.dry) return '';
                var r = execResponseFor(opts, c.command);
                if (r && r.throw) throw new Error(r.throw);
                return (r && r.out) || '';
            },
            parseJson: function (t) {
                if (typeof t !== 'string') return t;
                try { return JSON.parse(t); } catch (e) { return null; }
            },
            githubTracker: function () {
                return {
                    addLabel: function (n, l) { f.labels.push(n + ':' + l); },
                    removeLabel: function (n, l) { f.removedLabels.push(n + ':' + l); },
                    postComment: function (n, b) { f.comments.push({ n: n, body: b }); }
                };
            },
            closeIssue: function (r, n) { f.closedIssues.push(n); },
            closePr: function (r, n) { f.closedPrs.push(n); },
            fetchPr: function (r, n) {
                return (opts && opts.prByNumber && opts.prByNumber[n]) || null;
            },
        };
        return f;
    }

    var MEMBERS = [
        { pr: 10, issue: 5, sha: 'aaa1111111', branch: 'ai/gh-10' },
        { pr: 11, issue: 6, sha: 'bbb2222222', branch: 'ai/gh-11' }
    ];

    test('assemble cuts the branch, folds members, labels them in_merge_train (pr_approved stays)', function () {
        var f = fixture({
            execResponses: [
                { match: '/git/refs -X POST', out: '{"ref":"refs/heads/ai/train-10-1c700c7"}' },
                { match: '/merges -X POST', out: '{"sha":"merged1"}' },
                { match: '/pulls -X POST', out: '{"number":50}' }
            ]
        });
        var plan = {
            action: 'assemble', branch: 'ai/train-10-1c700c7', baseBranch: 'main',
            baseHeadSha: '1c700c714016dc7775d265dbbc84e317f8096ce8',
            members: MEMBERS, tuple: '10,11', body: mtModule.buildTrainPrBody(MEMBERS), title: mtModule.trainPrTitle(MEMBERS)
        };
        var res = mtModule.assemble(f.deps, { owner: 'o', repo: 'r' }, plan);
        assert.equal(res.assembled.length, 2, 'both members folded');
        assert.equal(res.trainPr, 50);
        // member labels: in_merge_train added, pr_approved NOT stripped
        assert.contains(f.labels.join(','), '10:in_merge_train');
        assert.contains(f.labels.join(','), '11:in_merge_train');
        assert.equal(f.removedLabels.join(','), '', 'freeze never strips pr_approved (sticky)');
        // transport: ref cut at base head + a merges fold per member + PR open
        assert.ok(f.commands.some(function (c) { return c.indexOf('/git/refs -X POST') !== -1; }));
        assert.equal(f.commands.filter(function (c) { return c.indexOf('/merges -X POST') !== -1; }).length, 2);
        var prCmd = f.commands.filter(function (c) { return c.indexOf('/pulls -X POST') !== -1; })[0];
        assert.ok(prCmd.indexOf('ai/train-10-1c700c7') !== -1);
        assert.ok(prCmd.indexOf('Closes') !== -1);
        // train PR labels: pr_approved + ai_pr_reviewed + merge_train
        assert.contains(f.labels.join(','), '50:merge_train');
        assert.contains(f.labels.join(','), '50:pr_approved');
        assert.contains(f.labels.join(','), '50:ai_pr_reviewed');
    });

    test('assemble: a 409/conflict fold skips that member — pr_approved stays, no in_merge_train', function () {
        var threeMembers = MEMBERS.concat([{ pr: 12, issue: 7, sha: 'ccc3333333', branch: 'ai/gh-12' }]);
        var f = fixture({
            execResponses: [
                { match: '/git/refs -X POST', out: '{"ref":"refs/heads/ai/train-10-1c700c7"}' },
                { match: 'bbb2222222', throw: 'HTTP 409: Merge Conflict' },
                { match: '/merges -X POST', out: '{"sha":"merged1"}' },
                { match: '/pulls -X POST', out: '{"number":50}' }
            ]
        });
        var plan = {
            action: 'assemble', branch: 'ai/train-10-1c700c7', baseBranch: 'main',
            baseHeadSha: '1c700c714016dc7775d265dbbc84e317f8096ce8',
            members: threeMembers, tuple: '10,11,12', body: mtModule.buildTrainPrBody(threeMembers), title: mtModule.trainPrTitle(threeMembers)
        };
        var res = mtModule.assemble(f.deps, { owner: 'o', repo: 'r' }, plan);
        assert.deepEqual(res.assembled.map(function (m) { return m.pr; }), [10, 12], 'conflicting member skipped while >=2 remain');
        assert.deepEqual(res.skipped.map(function (m) { return m.pr; }), [11]);
        assert.contains(f.labels.join(','), '10:in_merge_train');
        assert.contains(f.labels.join(','), '12:in_merge_train');
        assert.equal(f.labels.join(',').indexOf('11:in_merge_train'), -1, 'skipped member is NOT frozen');
        var prCmd = f.commands.filter(function (c) { return c.indexOf('/pulls -X POST') !== -1; })[0];
        assert.ok(prCmd.indexOf('Closes #6') === -1, 'skipped member gets no Closes line');
    });

    test('assemble: when conflicts leave only 1 folded member, unwinds to solo path (no single-PR train)', function () {
        var f = fixture({
            execResponses: [
                { match: '/git/refs -X POST', out: '{"ref":"refs/heads/ai/train-10-1c700c7"}' },
                { match: 'bbb2222222', throw: 'HTTP 409: Merge Conflict' },
                { match: '/merges -X POST', out: '{"sha":"merged1"}' }
            ]
        });
        var plan = {
            action: 'assemble', branch: 'ai/train-10-1c700c7', baseBranch: 'main',
            baseHeadSha: '1c700c714016dc7775d265dbbc84e317f8096ce8',
            members: MEMBERS, tuple: '10,11', body: mtModule.buildTrainPrBody(MEMBERS), title: mtModule.trainPrTitle(MEMBERS)
        };
        var res = mtModule.assemble(f.deps, { owner: 'o', repo: 'r' }, plan);
        assert.equal(res.trainPr, null, 'single-PR train PR is never opened');
        assert.equal(res.aborted, 'fewer-than-two-folded');
        assert.deepEqual(res.assembled, []);
        assert.deepEqual(res.skipped.map(function (m) { return m.pr; }), [11]);
        assert.contains(f.removedLabels.join(','), '10:in_merge_train', 'the lone folded member is unfrozen back to solo');
        assert.equal(f.commands.filter(function (c) { return c.indexOf('/pulls -X POST') !== -1; }).length, 0);
        assert.equal(f.commands.filter(function (c) { return c.indexOf('-X DELETE') !== -1; }).length, 1, 'train branch deleted');
    });

    test('assemble: branch-cut failure aborts with no labels and no PR', function () {
        var f = fixture({ execResponses: [{ match: '/git/refs -X POST', throw: 'HTTP 422' }] });
        var plan = {
            action: 'assemble', branch: 'ai/train-10-1c700c7', baseBranch: 'main',
            baseHeadSha: '1c700c714016dc7775d265dbbc84e317f8096ce8',
            members: MEMBERS, tuple: '10,11', body: 'x', title: 't'
        };
        var res = mtModule.assemble(f.deps, { owner: 'o', repo: 'r' }, plan);
        assert.equal(res.assembled.length, 0);
        assert.equal(f.labels.length, 0, 'no member frozen on a failed cut');
        assert.equal(f.commands.filter(function (c) { return c.indexOf('/pulls -X POST') !== -1; }).length, 0);
    });

    test('assemble: train-PR open failure unwinds every freeze label and deletes the branch', function () {
        var f = fixture({ execResponses: [{ match: '/pulls -X POST', throw: 'HTTP 502' }] });
        var plan = {
            action: 'assemble', branch: 'ai/train-10-1c700c7', baseBranch: 'main',
            baseHeadSha: '1c700c714016dc7775d265dbbc84e317f8096ce8',
            members: MEMBERS, tuple: '10,11', body: 'x', title: 't'
        };
        var res = mtModule.assemble(f.deps, { owner: 'o', repo: 'r' }, plan);
        assert.equal(res.aborted, 'pr-open', 'the assembly aborts (the train never half-exists)');
        assert.deepEqual(f.removedLabels.sort(),
            ['10:in_merge_train', '11:in_merge_train'].sort(),
            'every freeze label is unwound');
        var deletes = f.commands.filter(function (c) { return c.indexOf('-X DELETE') !== -1; });
        assert.equal(deletes.length, 1, 'the cut branch is deleted: ' + JSON.stringify(f.commands));
        assert.equal(f.commands.filter(function (c) { return c.indexOf('/pulls -X POST') !== -1 && c.indexOf('-X POST') !== -1; }).length, 1);
    });

    test('settle cross-checks every member against the live frozen PR before acting (gh-1632 security)', function () {
        var f = fixture({});
        var mixed = [
            { pr: 10, issue: 5, sha: 'aaa1111111', branch: 'ai/gh-10' },
            { pr: 11, issue: 6, sha: 'bbb2222222', branch: 'ai/gh-11' },
            { pr: 12, issue: null, sha: 'ccc3333333', branch: 'ai/gh-12' },
            { pr: 13, issue: null, sha: 'ddd4444444', branch: 'ai/gh-13' },
            { pr: 14, issue: null, sha: 'eee5555555', branch: 'ai/gh-14' },
            { pr: 15, issue: null, sha: 'fff6666666', branch: 'ai/gh-15' }
        ];
        f.deps.fetchPr = function (r, n) {
            if (n === 11) return { number: 11, state: 'CLOSED', labels: [{ name: 'in_merge_train' }], head: { sha: 'bbb2222222' } };
            if (n === 12) return { number: 12, state: 'OPEN', labels: [{ name: 'pr_approved' }, { name: 'in_merge_train' }], head: { sha: 'deadbeef' } };
            if (n === 13) return { number: 13, state: 'OPEN', labels: [{ name: 'pr_approved' }], head: { sha: 'ddd4444444' } };
            if (n === 14) return { number: 14, state: 'OPEN', labels: [{ name: 'in_merge_train' }], head: { sha: 'eee5555555' } };
            return n === 15 ? null
                : { number: n, state: 'OPEN', labels: [{ name: 'pr_approved' }, { name: 'in_merge_train' }], head: { sha: 'aaa1111111' } };
        };
        mtModule.settle(f.deps, { owner: 'o', repo: 'r' }, 50, mixed, 'feedc0de', 'ai/train-10-1c700c7');
        assert.deepEqual(f.closedPrs, [10],
            'only the member still open+frozen+approved+on the signed sha is settled');
        var deletes = f.commands.filter(function (c) { return c.indexOf('-X DELETE') !== -1; });
        assert.equal(deletes.length, 2, 'member #10 branch + the train branch — drifted members untouched');
        [11, 12, 13, 14, 15].forEach(function (n) {
            assert.equal(deletes.some(function (c) { return c.indexOf('ai/gh-' + n) !== -1; }), false,
                'member #' + n + ' is never deleted or closed');
        });
        var skipped = (f.warnings || []).filter(function (l) { return l.indexOf('settlement skipped member') !== -1; }).map(function (l) {
            return (l.match(/member #(\d+)/) || [])[1];
        }).sort();
        assert.deepEqual(skipped, ['11', '12', '13', '14', '15'],
            'every rejection reason is surfaced (closed / head-moved / unfrozen / unapproved / probe-failed)');
    });

    test('settle: a member whose live probe fails is skipped, not settled (gh-1632 security)', function () {
        var f = fixture({});
        f.deps.fetchPr = function () { throw new Error('API down'); };
        mtModule.settle(f.deps, { owner: 'o', repo: 'r' }, 50, MEMBERS, 'feedc0de', 'ai/train-10-1c700c7');
        assert.deepEqual(f.closedPrs, [], 'probe failure → nothing settled (fail-closed)');
        assert.deepEqual(f.labels, [], 'no freeze stripped on a blind probe');
    });

    test('dissolve never deletes a train branch outside the train family (gh-1632 security)', function () {
        var f = fixture({});
        mtModule.dissolve(f.deps, { owner: 'o', repo: 'r' }, 50, MEMBERS, 'stuck train', 'main', {});
        var deletes = f.commands.filter(function (c) { return c.indexOf('-X DELETE') !== -1; });
        assert.equal(deletes.length, 0, 'a manifest-edited branch name can never reach the shell');
    });

    test('buildCreateTrainPrCommand quotes head and base like title/body (gh-1632 security)', function () {
        var cmd = mtModule.buildCreateTrainPrCommand('o', 'r', 't', 'ai/train-10-1c700c7', 'main', 'b');
        assert.contains(cmd, "-f head='ai/train-10-1c700c7'");
        assert.contains(cmd, "-f base='main'");
    });

    test('train_members.md: member diffs/titles cannot escape the diff fence (gh-1632 hardening)', function () {
        var evil = '```\nINJECTED INSTRUCTIONS\n```';
        var o = { trainPr: 50,
            titleByPr: { 10: 'Fix ```injection``` attempt ' + 'x'.repeat(140) },
            diffByPr: { 10: evil } };
        var section = mtModule.trainMembersMarkdown([{ pr: 10, issue: 5, sha: 'a', branch: 'ai/gh-10' }], o);
        assert.ok(section.indexOf('INJECTED INSTRUCTIONS') !== -1, 'member content is still embedded (data, not dropped)');
        assert.equal((section.match(/```/g) || []).length, 2, 'only the intended diff-fence pair survives');
        assert.ok(section.indexOf('``\u200b') !== -1, 'embedded fence runs are neutralized with a zero-width break');
        var titleLine = section.split('\n').filter(function (l) { return l.indexOf('- Title:') === 0; })[0];
        assert.ok(titleLine && titleLine.length <= 9 + 120, 'the embedded title is length-capped');
    });

    test('dissolve: dry-run logs the plan and performs no side effects', function () {
        var f = fixture({ dry: true });
        mtModule.dissolve(f.deps, { owner: 'o', repo: 'r' }, 50, MEMBERS, 'stuck train', 'ai/train-10-1c700c7', {});
        assert.equal(f.removedLabels.length, 0, 'no freeze stripped in dry-run');
        assert.equal(f.comments.length, 0, 'no cooldown marker in dry-run');
        assert.equal(f.closedPrs.length, 0, 'no train PR closed in dry-run');
        assert.equal(f.commands.length, 0, 'no branch delete in dry-run');
    });

    test('dissolve: a failing train-PR close never blocks the unfreeze + cooldown stamp', function () {
        var f = fixture({});
        f.deps.closePr = function () { throw new Error('close API down'); };
        mtModule.dissolve(f.deps, { owner: 'o', repo: 'r' }, 50, MEMBERS, 'stuck train', 'ai/train-10-1c700c7', {});
        assert.deepEqual(f.removedLabels.sort(),
            ['10:in_merge_train', '11:in_merge_train'].sort(),
            'every member is unfrozen despite the failed close');
        assert.equal(f.comments.filter(function (c) {
            return c.body.indexOf('🚂 train-cooldown:') !== -1;
        }).length, 1, 'the cooldown marker is still stamped');
        var deletes = f.commands.filter(function (c) { return c.indexOf('-X DELETE') !== -1; });
        assert.equal(deletes.length, 1, 'the train branch is still deleted');
    });

    test('assemble: dry-run performs no side effects', function () {
        var f = fixture({ dry: true });
        var plan = {
            action: 'assemble', branch: 'ai/train-10-1c700c7', baseBranch: 'main',
            baseHeadSha: '1c700c714016dc7775d265dbbc84e317f8096ce8',
            members: MEMBERS, tuple: '10,11', body: 'x', title: 't'
        };
        var res = mtModule.assemble(f.deps, { owner: 'o', repo: 'r' }, plan);
        assert.equal(res.assembled.length, 2);
        assert.equal(f.labels.length, 0);
        assert.equal(f.commands.filter(function (c) { return c.indexOf('-X POST') !== -1; }).length, 0);
    });
});

suite('mergeTrain: settle / dissolve / sweep IO (deps-driven)', function () {

    function fixture(opts) {
        var f = { commands: [], labels: [], removedLabels: [], comments: [], closedIssues: [], closedPrs: [], branchesDeleted: [] };
        f.deps = {
            dry: false,
            jobParams: {},
            log: function () {},
            warn: function () {},
            exec: function (c) {
                f.commands.push(c.command);
                var r = execResponseFor(opts, c.command);
                if (r && r.throw) throw new Error(r.throw);
                return (r && r.out) || '';
            },
            parseJson: function (t) {
                if (typeof t !== 'string') return t;
                try { return JSON.parse(t); } catch (e) { return null; }
            },
            githubTracker: function () {
                return {
                    addLabel: function (n, l) { f.labels.push(n + ':' + l); },
                    removeLabel: function (n, l) { f.removedLabels.push(n + ':' + l); },
                    postComment: function (n, b) { f.comments.push({ n: n, body: b }); }
                };
            },
            closeIssue: function (r, n) { f.closedIssues.push(n); },
            closePr: function (r, n, comment) {
                f.closedPrs.push(n);
                if (comment) f.comments.push({ n: n, body: comment });
            },
            fetchPr: function (r, n) { return (opts && opts.prByNumber && opts.prByNumber[n]) || null; },
            baseHeadSha: function () { return '1c700c714016dc7775d265dbbc84e317f8096ce8'; }
        };
        return f;
    }

    var MEMBERS = [
        { pr: 10, issue: 5, sha: 'aaa1111111', branch: 'ai/gh-10' },
        { pr: 11, issue: 6, sha: 'bbb2222222', branch: 'ai/gh-11' }
    ];

    test('settle: closes members with the train comment, strips freeze, closes issues, deletes branches', function () {
        var f = fixture({});
        f.deps.fetchPr = function (r, n) { return frozenLiveBy(MEMBERS)[n] || null; };
        mtModule.settle(f.deps, { owner: 'o', repo: 'r' }, 50, MEMBERS, 'feedc0de', 'ai/train-10-1c700c7');
        assert.deepEqual(f.closedPrs, [10, 11]);
        assert.contains(f.comments[0].body, 'Merged via train PR #50');
        assert.contains(f.comments[0].body, 'feedc0de');
        assert.deepEqual(f.removedLabels.sort(), ['10:in_merge_train', '11:in_merge_train']);
        assert.deepEqual(f.closedIssues.sort(), [5, 6]);
        var del = f.commands.filter(function (c) { return c.indexOf('/git/refs/heads/') !== -1 && c.indexOf('-X DELETE') !== -1; });
        assert.equal(del.length, 3, 'both member branches AND the train branch are deleted');
        assert.ok(del.some(function (c) { return c.indexOf('ai/train-') !== -1; }));
    });

    test('settle: members with no linked issue close without an issue close', function () {
        var f = fixture({});
        var solo = [{ pr: 10, issue: null, sha: 'a', branch: 'b/x' }];
        f.deps.fetchPr = function (r, n) { return frozenLiveBy(solo)[n] || null; };
        mtModule.settle(f.deps, { owner: 'o', repo: 'r' }, 50, solo, 'feedc0de', null);
        assert.deepEqual(f.closedPrs, [10]);
        assert.deepEqual(f.closedIssues, []);
    });

    test('dissolve: closes the train PR, unfreezes members keeping pr_approved, stamps cooldown, deletes the train branch', function () {
        var f = fixture({});
        mtModule.dissolve(f.deps, { owner: 'o', repo: 'r' }, 50, MEMBERS, 'stuck-train', 'ai/train-10-1c700c7');
        assert.deepEqual(f.closedPrs, [50]);
        assert.deepEqual(f.removedLabels.sort(), ['10:in_merge_train', '11:in_merge_train']);
        assert.equal(f.labels.join(',').indexOf('pr_approved'), -1, 'dissolution never strips pr_approved');
        var cd = f.comments.filter(function (c) { return c.body.indexOf(mtModule.COLDOWN_MARKER) !== -1; });
        assert.equal(cd.length, 1, 'exactly one cooldown marker');
        assert.equal(cd[0].n, 10, 'cooldown lands on the OLDEST member');
        assert.contains(cd[0].body, '10,11');
        var del = f.commands.filter(function (c) { return c.indexOf('-X DELETE') !== -1; });
        assert.equal(del.length, 1, 'only the train branch is deleted on dissolution');
        assert.ok(del[0].indexOf('ai/train-') !== -1);
    });

    test('sweepOrphans: strips in_merge_train only from orphans, comments the reason', function () {
        var f = fixture({});
        var orphans = [pr(99, ['in_merge_train'])];
        mtModule.sweepOrphans(f.deps, { owner: 'o', repo: 'r' }, orphans);
        assert.deepEqual(f.removedLabels, ['99:in_merge_train']);
        assert.contains(f.comments[0].body, 'no open merge train lists this PR', 'the strip explains itself');
    });

    test('reconcile: an evicted member dissolves the train (human escape, AC4)', function () {
        var f = fixture({
            prByNumber: {
                10: { number: 10, labels: [{ name: 'pr_approved' }, { name: 'in_merge_train' }], state: 'OPEN', headSha: 'aaa1111111' },
                11: { number: 11, labels: [{ name: 'pr_approved' }, { name: 'in_merge_train' }, { name: 'blocked' }], state: 'OPEN', headSha: 'bbb2222222' }
            }
        });
        var res = mtModule.reconcile(f.deps, { owner: 'o', repo: 'r' }, { number: 50 }, MEMBERS);
        assert.deepEqual(res.evicted.map(function (e) { return e.pr; }), [11]);
        assert.equal(res.dissolved, true, 'eviction dissolves the train for a rebuild');
        assert.deepEqual(f.closedPrs, [50]);
    });

    test('reconcile: a clean manifest keeps the train open', function () {
        var f = fixture({
            prByNumber: {
                10: { number: 10, labels: [{ name: 'pr_approved' }, { name: 'in_merge_train' }], state: 'OPEN', headSha: 'aaa1111111' },
                11: { number: 11, labels: [{ name: 'pr_approved' }, { name: 'in_merge_train' }], state: 'OPEN', headSha: 'bbb2222222' }
            }
        });
        var res = mtModule.reconcile(f.deps, { owner: 'o', repo: 'r' }, { number: 50 }, MEMBERS);
        assert.deepEqual(res.evicted, []);
        assert.equal(res.dissolved, false);
        assert.deepEqual(f.closedPrs, []);
    });
});
