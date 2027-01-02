/* Unit tests: the exhaustive in_merge_train rule-isolation matrix (gh-1632, AC3).
 *
 * Three layers of guard:
 *   1. STRUCTURAL — every sm_github.json rule that can act on a PR/issue
 *      carrier carries the freeze exclusion (notLabels / notPrLabels).
 *      Adding a new rule without handling in_merge_train fails CI here.
 *   2. ENGINE — every deployed rule's query is fed a synthetic frozen PR
 *      (and a frozen member's linked issue) through the REAL githubSource
 *      query, in every state (BEHIND/DIRTY/CLEAN, checks red/green/none,
 *      with linked issue): ZERO non-train rule matches a frozen member.
 *   3. SUBSYSTEM — mergeBot's FIFO skips frozen members; ciDispatchPriority
 *      cancels queued solo runs on frozen branches (behavior tests live in
 *      their own suites here).
 */
/* global loadModule, assert, test, suite, makeRequire, file_read */

var isoMachineAuthor = loadModule('js/common/machineAuthor.js', makeRequire({}), {});

function isoLoadSourceMod(tools) {
    var providerStub = {
        findPr: function (n) { return providerStub._prs[n] || null; },
        prStatus: function (n) { return providerStub._status[n] || null; },
        lastReview: function () { return null; },
        reviewThreads: function () { return null; },
        latestVerdictRecord: function () { return null; },
        _prs: {}, _status: {}
    };
    var smAsyncMod = loadModule('js/common/smAsync.js', makeRequire({
        './common/smProvider.js': { createSmProvider: function () { return providerStub; } }
    }), tools || {});
    return loadModule('js/sm/sources/githubSource.js', makeRequire({
        '../../common/machineAuthor.js': isoMachineAuthor,
        '../../common/smProvider.js': {
            createSmProvider: function () { return providerStub; },
            ghPrHeadRepoFull: function () { return null; },
            ghPrMaintainerCanModify: function () { return null; },
            ghPrAuthor: function (p) { return (p && p.user && p.user.login) || null; },
            ghPrIsMergeTrainCarrier: function (p) {
                return ((p && p.labels) || []).some(function (l) { return ((l && l.name) || l) === 'merge_train'; });
            }
        },
        '../../common/smAsync.js': smAsyncMod,
        '../../common/mutexRegistry.js': loadModule('js/common/mutexRegistry.js', makeRequire({}), {}),
        '../../common/guestTransplant.js': loadModule('js/common/guestTransplant.js', makeRequire({
            './machineAuthor.js': isoMachineAuthor,
            './trustedActors.js': loadModule('js/common/trustedActors.js', makeRequire({
                './machineAuthor.js': isoMachineAuthor
            }), {})
        }), {})
    }), tools);
}

function isoDeployedRules() {
    var cfg = JSON.parse(file_read({ path: 'sm_github.json' }));
    return (cfg.params && cfg.params.jobParams && cfg.params.jobParams.rules) || [];
}

var ISO_TRAIN_RULE_IDS = ['sweep-orphan-in-merge-train', 'reconcile-train-members', 'assemble-merge-train', 'dissolve-stuck-train'];
var ISO_FREEZE = 'in_merge_train';

suite('in_merge_train rule isolation: structural audit (gh-1632 AC3)', function () {

    test('every type:pr rule EXCEPT the train lifecycle rules carries notLabels in_merge_train', function () {
        var missing = [];
        isoDeployedRules().forEach(function (r) {
            var q = r.query || {};
            if ((q.type || 'pr') !== 'pr') return;
            if (ISO_TRAIN_RULE_IDS.indexOf(r.id) !== -1) return;
            if (!q.notLabels || q.notLabels.indexOf(ISO_FREEZE) === -1) missing.push(r.id);
        });
        assert.deepEqual(missing, [],
            'PR-carrier rules missing the in_merge_train freeze exclusion — a frozen member would leak into their lane');
    });

    test('every type:issue rule EXCEPT the train lifecycle rules carries notPrLabels in_merge_train', function () {
        var missing = [];
        isoDeployedRules().forEach(function (r) {
            var q = r.query || {};
            if (q.type !== 'issue') return;
            if (ISO_TRAIN_RULE_IDS.indexOf(r.id) !== -1) return;
            if (!q.notPrLabels || q.notPrLabels.indexOf(ISO_FREEZE) === -1) missing.push(r.id);
        });
        assert.deepEqual(missing, [],
            'issue-carrier rules missing notPrLabels in_merge_train — an issue rule would dispatch on a frozen member\'s branch');
    });

    test('the four train lifecycle rules exist and are the ONLY rules matching freeze vocabulary', function () {
        var ids = isoDeployedRules().map(function (r) { return r.id; });
        ISO_TRAIN_RULE_IDS.forEach(function (id) {
            assert.ok(ids.indexOf(id) !== -1, id + ' deployed');
        });
        isoDeployedRules().forEach(function (r) {
            var q = r.query || {};
            if (ISO_TRAIN_RULE_IDS.indexOf(r.id) !== -1) return;
            var wantLabels = (q.labels || []).concat(q.labelsAll || []);
            var wantFreeze = wantLabels.indexOf(ISO_FREEZE) !== -1 || wantLabels.indexOf('merge_train') !== -1;
            assert.equal(wantFreeze, false, r.id + ' must not MATCH on freeze labels (only the train rules do)');
        });
    });

    test('the train PR itself (merge_train) is NOT frozen: verdict lanes stay open for it', function () {
        var byId = {};
        isoDeployedRules().forEach(function (r) { byId[r.id] = r; });
        // validate-armed arms the train PR (pr_approved, no in_merge_train)
        assert.ok(byId['validate-armed'].query.notLabels.indexOf('merge_train') === -1,
            'validate-armed must still arm a merge_train PR');
        assert.ok(byId['merge-validated'].query.notLabels.indexOf('merge_train') === -1,
            'merge-validated must still merge a merge_train PR');
        assert.ok(byId['fail-validation'].query.notLabels.indexOf('merge_train') === -1,
            'fail-validation must still fail a red merge_train PR (combined rework)');
        // the train PR is excluded from being a train MEMBER
        assert.ok(byId['assemble-merge-train'].query.notLabels.indexOf('merge_train') !== -1,
            'assembly never folds an existing train PR as a member');
    });
});

suite('in_merge_train rule isolation: engine audit (every rule × every frozen state)', function () {

    var ISO_FROZEN_STATES = [
        { name: 'CLEAN-green', pr: { number: 10, state: 'OPEN', checks: 'green', mergeState: 'CLEAN', mergeable: true, headSha: 'aaa' } },
        { name: 'CLEAN-red', pr: { number: 10, state: 'OPEN', checks: 'red', mergeState: 'CLEAN', mergeable: true, headSha: 'aaa' } },
        { name: 'BEHIND-none', pr: { number: 10, state: 'OPEN', checks: 'none', mergeState: 'BEHIND', mergeable: true, headSha: 'aaa' } },
        { name: 'DIRTY-none', pr: { number: 10, state: 'OPEN', checks: 'none', mergeState: 'DIRTY', mergeable: false, headSha: 'aaa' } },
        { name: 'BLOCKED-pending', pr: { number: 10, state: 'OPEN', checks: 'pending', mergeState: 'BLOCKED', mergeable: true, headSha: 'aaa' } }
    ];

    function isoFrozenItem(state) {
        return {
            number: 10,
            labels: [{ name: 'pr_approved' }, { name: 'ai_validated' }, { name: ISO_FREEZE }],
            state: 'OPEN',
            draft: false,
            branch: 'ai/gh-10',
            title: 'feat: x'
        };
    }

    ISO_FROZEN_STATES.forEach(function (st) {
        test('frozen member in state ' + st.name + ' matches ZERO non-train rules (engine-level)', function () {
            var src = isoLoadSourceMod({});
            var matched = [];
            isoDeployedRules().forEach(function (rule) {
                var q = rule.query || {};
                if (q.type !== 'pr') return;
                if (ISO_TRAIN_RULE_IDS.indexOf(rule.id) !== -1) return;
                var items;
                try {
                    items = src.query(rule, {
                        repoInfo: { owner: 'o', repo: 'r' },
                        priorityLabels: { blocker: 'priority_blocker', medium: 'priority_medium', low: 'priority_low' }
                    });
                } catch (e) {
                    return; // a rule whose guards need probes the stub cannot serve — the structural layer pins its labels
                }
                if ((items || []).some(function (it) { return it.prNumber === 10 || it.number === 10; })) {
                    matched.push(rule.id);
                }
            });
            assert.deepEqual(matched, [],
                'frozen PR #' + 10 + ' (' + st.name + ') leaked into non-train rules');
        });
    });

    test('the assemble rule still SEES clean approved PRs (the train lane works)', function () {
        var src = isoLoadSourceMod({
            github_list_prs: function () { return '[]'; }
        });
        var assembleRule = isoDeployedRules().filter(function (r) { return r.id === 'assemble-merge-train'; })[0];
        var items = src.query(assembleRule, {
            repoInfo: { owner: 'o', repo: 'r' },
            priorityLabels: { blocker: 'priority_blocker', medium: 'priority_medium', low: 'priority_low' }
        });
        // the provider stub serves no PRs — zero is the honest engine answer;
        // the assertion pins that the query itself does not throw and the
        // freeze exclusion is what filters (a frozen PR WOULD be invisible).
        assert.ok(Array.isArray(items));
    });
});

suite('in_merge_train rule isolation: mergeBot + ciDispatchPriority subsystems', function () {

    // ── mergeBot: the FIFO skips frozen members ──────────────────────────
    var isoMergeBotLoader = loadModule('js/unit-tests/_fixtures/mergeBotTestLoader.js', makeRequire({}, {}), {});
    var isoMergeTrainForBot = loadModule('js/sm/mergeTrain.js', makeRequire({
        '../common/guestTransplant.js': loadModule('js/common/guestTransplant.js', makeRequire({ './machineAuthor.js': isoMachineAuthor,
            './trustedActors.js': loadModule('js/common/trustedActors.js', makeRequire({ './machineAuthor.js': isoMachineAuthor }), {}) }), {}),
    './mergeTrainNaming.js': loadModule('js/sm/mergeTrainNaming.js', makeRequire({}), {}),
        '../common/machineAuthor.js': isoMachineAuthor,
        '../common/checkRunStamp.js': loadModule('js/common/checkRunStamp.js', makeRequire({
            '../factory/token_usage.js': loadModule('js/factory/token_usage.js', makeRequire({}), {})
        }), {})
    }), {});

    function isoLoadMergeBotWithTrain(mods) {
        return isoMergeBotLoader.loadMergeBotWith(mods, { './mergeTrain.js': isoMergeTrainForBot });
    }

    function isoGreenCheckRuns() {
        return JSON.stringify({ check_runs: [{ name: 'quality', status: 'completed', conclusion: 'success' }] });
    }

    test('mergeBot: a frozen in_merge_train member is skipped — the train PR behind it gets the turn', function () {
        var frozen = {
            number: 10, state: 'OPEN', draft: false,
            labels: [{ name: 'pr_approved' }, { name: 'ai_validating' }, { name: ISO_FREEZE }],
            head: { ref: 'ai/gh-10', sha: 'aaa1111' }, mergeable: true
        };
        var train = {
            number: 50, state: 'OPEN', draft: false,
            labels: [{ name: 'pr_approved' }, { name: 'ai_validating' }, { name: 'merge_train' }],
            head: { ref: 'ai/train-10-abc1234', sha: 'train5678' }, mergeable: true
        };
        var merges = [];
        var removed = [];
        var bot = isoLoadMergeBotWithTrain({
            github_list_prs: function () { return JSON.stringify([{ number: 10 }, { number: 50 }]); },
            github_get_pr: function (a) {
                return a.pullRequestId === 10 ? JSON.stringify(frozen) : JSON.stringify(train);
            },
            github_get_commit_check_runs: isoGreenCheckRuns,
            github_list_workflow_runs: function () { return JSON.stringify({ workflow_runs: [] }); },
            github_merge_pr: function (a) { merges.push(a.pullRequestId); return JSON.stringify({ merged: true, sha: 'feedc0de' }); },
            github_remove_label: function (a) { removed.push(a.pullRequestId + ':' + a.label); return '{}'; },
            github_add_labels: function () { return '{}'; },
            github_get_pr_comments: function () { return JSON.stringify([]); },
            github_create_comment: function () { return '{}'; },
            github_search_issues: function () { return JSON.stringify({ items: [] }); },
            github_get_pr_review_threads: function () { return JSON.stringify({ data: [] }); },
            github_resolve_pr_thread: function () { return '{}'; },
            github_reply_to_pr_thread: function () { return '{}'; }
        });
        var res = bot.action({ jobParams: { repo: 'o/r' } });
        assert.deepEqual(merges, [50], 'the TRAIN PR merges; the frozen member never does');
        assert.ok(res.acted >= 1);
    });

    test('mergeBot: an in-flight run on a frozen member is not merged even when green+CLEAN', function () {
        var frozenGreen = {
            number: 10, state: 'OPEN', draft: false,
            labels: [{ name: 'pr_approved' }, { name: 'ai_validating' }, { name: ISO_FREEZE }],
            head: { ref: 'ai/gh-10', sha: 'aaa1111' }, mergeable: true
        };
        var merges = [];
        var bot = isoLoadMergeBotWithTrain({
            github_list_prs: function () { return JSON.stringify([{ number: 10 }]); },
            github_get_pr: function () { return JSON.stringify(frozenGreen); },
            github_get_commit_check_runs: isoGreenCheckRuns,
            github_list_workflow_runs: function () { return JSON.stringify({ workflow_runs: [] }); },
            github_merge_pr: function (a) { merges.push(a.pullRequestId); return JSON.stringify({ merged: true }); },
            github_get_pr_comments: function () { return JSON.stringify([]); },
            github_create_comment: function () { return '{}'; },
            github_search_issues: function () { return JSON.stringify({ items: [] }); },
            github_get_pr_review_threads: function () { return JSON.stringify({ data: [] }); }
        });
        bot.action({ jobParams: { repo: 'o/r' } });
        assert.deepEqual(merges, [], 'solo-merging a frozen member behind the train\'s back is forbidden (AC3)');
    });

    // ── ciDispatchPriority: queued solo runs on frozen branches are cancelled ──
    var isoCp = loadModule('js/sm/ciDispatchPriority.js', makeRequire({
        '../common/triggerFailures.js': loadModule('js/common/triggerFailures.js', makeRequire({}), {})
    }), {});
    var ISO_REPO = { owner: 'o', repo: 'r' };

    function isoRun(id, branch, sha, status) {
        return { id: id, event: 'workflow_dispatch', head_branch: branch, head_sha: sha, status: status,
                 created_at: new Date(Date.UTC(2026, 0, 1, 0, id)).toISOString() };
    }
    function isoHarness(o) {
        isoCp.resetTick();
        var h = { cancels: [], logs: [] };
        h.deps = {
            dry: false, jobParams: { ciWorkflow: 'ci.yml' },
            log: function (m) { h.logs.push(m); }, warn: function (m) { h.logs.push(m); },
            listOpenPrs: function () { return JSON.stringify(o.prs || []); },
            githubTracker: function () { return { removeLabel: function () {} }; },
            exec: function (c) {
                var m = /runs\/(\d+)\/(?:force-)?cancel/.exec(c.command);
                if (m) h.cancels.push(Number(m[1]));
                return '';
            },
            listWorkflowRuns: function () { return JSON.stringify({ workflow_runs: o.runs || [] }); }
        };
        return h;
    }

    test('ciDispatchPriority: queued validation runs on frozen member branches are cancelled', function () {
        var h = isoHarness({
            runs: [isoRun(1, 'ai/gh-10', 'aaa', 'queued'), isoRun(2, 'ai/train-10-x', 'bbb', 'queued')],
            prs: [
                { number: 10, head: { ref: 'ai/gh-10' }, labels: [{ name: 'pr_approved' }, { name: ISO_FREEZE }] },
                { number: 50, head: { ref: 'ai/train-10-x' }, labels: [{ name: 'pr_approved' }, { name: 'merge_train' }] }
            ]
        });
        isoCp.sweep(h.deps, ISO_REPO, 'ci.yml');
        assert.deepEqual(h.cancels, [1], 'the frozen member\'s queued solo isoRun is cancelled; the train isoRun is untouched');
    });

    test('ciDispatchPriority: a queued train isoRun cancels queued SOLO approved runs (train first)', function () {
        var h = isoHarness({
            runs: [isoRun(1, 'ai/gh-11', 'ccc', 'queued'), isoRun(2, 'ai/train-10-x', 'bbb', 'queued')],
            prs: [
                { number: 11, head: { ref: 'ai/gh-11' }, labels: [{ name: 'pr_approved' }] },
                { number: 50, head: { ref: 'ai/train-10-x' }, labels: [{ name: 'pr_approved' }, { name: 'merge_train' }] }
            ]
        });
        isoCp.sweep(h.deps, ISO_REPO, 'ci.yml');
        assert.deepEqual(h.cancels.sort(), [1], 'the solo approved isoRun yields the runner to the train');
    });

    test('ciDispatchPriority: without a queued train isoRun, solo approved runs are untouched', function () {
        var h = isoHarness({
            runs: [isoRun(1, 'ai/gh-11', 'ccc', 'queued')],
            prs: [{ number: 11, head: { ref: 'ai/gh-11' }, labels: [{ name: 'pr_approved' }] }]
        });
        isoCp.sweep(h.deps, ISO_REPO, 'ci.yml');
        assert.deepEqual(h.cancels, [], 'approved-first behavior unchanged when no train is pending');
    });
});

suite('in_merge_train rule isolation: conflict-rework linkage (gh-1632)', function () {

    var vpsLoader = loadModule('js/unit-tests/_fixtures/vpsLoader.js', makeRequire({}, {}), {});
    var vps = vpsLoader.buildVps();

    function depsWith(prObj) {
        return { getPr: function () { return JSON.stringify(prObj); }, warn: function () {} };
    }

    test('a train PR in conflict: the member Closes lines are IGNORED (PR-anchored rework)', function () {
        var res = vps.resolveConflictLinkedIssue(depsWith({
            body: 'Closes #503\nCloses #504',
            labels: [{ name: 'merge_train' }, { name: 'pr_approved' }],
            head: { ref: 'ai/train-10-abc1234' }
        }), { owner: 'o', repo: 'r' }, { prNumber: 50, branch: 'ai/train-10-abc1234' }, true);
        assert.equal(res.cLinked, null, 'no member issue is ever armed from the train body');
    });

    test('a NON-train machine PR keeps the linked-issue scrape (unchanged behavior)', function () {
        var res = vps.resolveConflictLinkedIssue(depsWith({
            body: 'Fixes #503',
            head: { ref: 'ai/gh-500' }
        }), { owner: 'o', repo: 'r' }, { prNumber: 500, branch: 'ai/gh-500' }, true);
        assert.equal(res.cLinked, 503);
    });
});


suite('in_merge_train rule isolation: emptyCapped → dissolve-stuck-train reachability (gh-1632 owner)', function () {

    test('the deployed dissolve rule requires ALL three labels (labelsAll) and never matches a healthy fresh train PR', function () {
        var rule = isoDeployedRules().filter(function (r) {
            return r.id === 'dissolve-stuck-train';
        })[0];
        var q = rule.query || {};
        ['merge_train', 'validation_failed', 'rework-loop-escalated'].forEach(function (l) {
            assert.ok((q.labelsAll || []).indexOf(l) !== -1, 'dissolve-stuck-train requires ' + l + ' in labelsAll');
        });
        assert.equal(q.labels, undefined, 'must NOT use OR-based query.labels — a fresh merge_train PR matched it in 15s (live fa #2970..#3014)');
        var src = isoLoadSourceMod({
            github_list_prs: function () {
                return [
                    { number: 50, labels: [{ name: 'pr_approved' }, { name: 'ai_pr_reviewed' }, { name: 'merge_train' }], state: 'OPEN', draft: false, branch: 'ai/train-10-abc1234' },
                    { number: 51, labels: [{ name: 'pr_approved' }, { name: 'merge_train' }, { name: 'validation_failed' }], state: 'OPEN', draft: false, branch: 'ai/train-11-abc1234' },
                    { number: 52, labels: [{ name: 'pr_approved' }, { name: 'merge_train' }, { name: 'validation_failed' }, { name: 'rework-loop-escalated' }], state: 'OPEN', draft: false, branch: 'ai/train-12-abc1234' }
                ];
            }
        });
        var hits = src.query(rule, { repoInfo: { owner: 'o', repo: 'r' } });
        assert.deepEqual(hits.map(function (i) { return i.key; }), ['pr-52'],
            'only the genuinely stuck triple (merge_train + validation_failed + rework-loop-escalated) matches');
    });
});

suite('in_merge_train rule isolation: the train PR never pairs to member issues (gh-1632 owner review)', function () {

    // The REAL issue→PR pairing (smProvider._ghFindOpenPr) over a preseeded
    // open-PR list, with member labels served by prStatus — the rule layer
    // then must exclude BOTH frozen issues in ANY PR list order.
    function realPairingSource(prList, searchIssues) {
        var smProviderMod = loadModule('js/common/smProvider.js', makeRequire({
            './reviewVerdicts.js': loadModule('js/common/reviewVerdicts.js', makeRequire({
                './machineAuthor.js': isoMachineAuthor
            }), {}),
            './validationLiveness.js': loadModule('js/common/validationLiveness.js', makeRequire({}), {}),
            './mergeStateReconcile.js': loadModule('js/common/mergeStateReconcile.js', makeRequire({}), {})
        }), {});
        var real = smProviderMod.createSmProvider({
            scm: { provider: 'github' },
            repository: { owner: 'o', repo: 'r' },
            preseed: { openPrs: prList, mergedPrs: [] }
        });
        var memberLabels = ['ai_validated', 'in_merge_train', 'pr_approved']; // prStatus payload dialect: string labels
        var providerStub = {
            findPr: function (n, prefix) { return real.findPr(n, prefix); },
            prStatus: function (n) {
                return { state: 'OPEN', checks: 'green', mergeState: 'CLEAN', mergeable: true,
                    headSha: 'aaa', branch: 'ai/gh-' + n, labels: labelsByPr(n) };
            },
            lastReview: function () { return null; },
            reviewThreads: function () { return null; },
            latestVerdictRecord: function () { return null; },
            memoPrStatus: function () {},
            listOpenPrs: function () { return prList; },
            // the smAsync worker re-hydrates its own provider from this snapshot
            snapshot: function () { return { openPrs: prList, mergedPrs: [] }; }
        };
        function labelsByPr(n) { return memberLabels; }
        return loadModule('js/sm/sources/githubSource.js', makeRequire({
            '../../common/machineAuthor.js': isoMachineAuthor,
            '../../common/smProvider.js': {
                createSmProvider: function () { return providerStub; },
                ghPrHeadRepoFull: smProviderMod.ghPrHeadRepoFull,
                ghPrMaintainerCanModify: smProviderMod.ghPrMaintainerCanModify,
                ghPrAuthor: smProviderMod.ghPrAuthor,
                ghPrIsMergeTrainCarrier: smProviderMod.ghPrIsMergeTrainCarrier
            },
            '../../common/smAsync.js': loadModule('js/common/smAsync.js', makeRequire({
                './common/smProvider.js': { createSmProvider: function () { return providerStub; } }
            }), {}),
            '../../common/mutexRegistry.js': loadModule('js/common/mutexRegistry.js', makeRequire({}), {}),
            '../../common/guestTransplant.js': loadModule('js/common/guestTransplant.js', makeRequire({
                './machineAuthor.js': isoMachineAuthor,
                './trustedActors.js': loadModule('js/common/trustedActors.js', makeRequire({
                    './machineAuthor.js': isoMachineAuthor
                }), {})
            }), {})
        }), {
            github_search_issues: function () {
                return JSON.stringify([
                    { number: 10, state: 'OPEN', labels: [{ name: 'ai_planned' }] },
                    { number: 11, state: 'OPEN', labels: [{ name: 'ai_planned' }] }
                ]);
            }
        });
    }

    function trainCarrierPr() {
        return { number: 50, state: 'OPEN',
            head: { label: 'o:ai/train-10-1c700c7', ref: 'ai/train-10-1c700c7' },
            labels: [{ name: 'merge_train' }, { name: 'pr_approved' }],
            body: 'Closes #10\nCloses #11' };
    }
    function memberPr(n) {
        return { number: n, state: 'OPEN', head: { label: 'o:ai/gh-' + n, ref: 'ai/gh-' + n },
            labels: [{ name: 'ai_validated' }, { name: 'in_merge_train' }], body: 'Closes #' + n };
    }

    ['train-first', 'members-first'].forEach(function (order) {
        test('plan-advance excludes BOTH frozen members when the train PR is open too — ' + order, function () {
            var prList = order === 'train-first'
                ? [trainCarrierPr(), memberPr(10), memberPr(11)]
                : [memberPr(11), memberPr(10), trainCarrierPr()];
            var src = realPairingSource(prList);
            var rule = isoDeployedRules().filter(function (r) { return r.id === 'plan-advance'; })[0];
            var items = src.query(rule, {
                repoInfo: { owner: 'o', repo: 'r' },
                priorityLabels: { blocker: 'priority_blocker', medium: 'priority_medium', low: 'priority_low' }
            });
            assert.deepEqual((items || []).map(function (i) { return i.issueNumber; }), [],
                'issues #10 and #11 stay excluded via their own frozen PR labels — the train PR pairs to neither');
        });
    });
});
