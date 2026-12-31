/**
 * IT-1..3 — the autopilot flow end-to-end (gh-1636).
 *
 * SM tick simulations at the ruleProcessor boundary: an `autopilot`
 * rule flows from the query through the lane setup (inert-by-default),
 * the ticket loop and the `enroll_autopilot_pr` local action with the
 * REAL transport (autopilotRunner) over mocked I/O; the recognition
 * half is exercised through the REAL githubSource.matchesGuards +
 * machineAuthor.isMachineAuthored predicates. Every behavior's RED
 * lives in its unit suite (test_trustedActors / test_autopilot /
 * test_machineAuthor / test_guestTransplant); THIS suite pins the
 * WIRING — the piece that silently regresses (a renamed dep, a dropped
 * query-label alias, an inert lane) without a dedicated test.
 *
 *   IT-1: same-repo autopilot full lifecycle — enroll (marker +
 *         assignee, the label stays), machine recognition ON, label
 *         removal → recognition OFF immediately.
 *   IT-2: cross-repo fork — the autopilot label alias feeds the SAME
 *         guestTransplant engine (query labels = cfg.labels, the
 *         resolved trustedActors ride into the action).
 *   IT-3: untrusted actor rejection — the enroll lane refuses with
 *         zero steps (and disenrolls a stale enrollment).
 */

var machineAuthor = loadModule('js/common/machineAuthor.js', makeRequire({}), {});
var trustedActors = loadModule('js/common/trustedActors.js',
    makeRequire({ './machineAuthor.js': machineAuthor }), {});
var autopilot = loadModule('js/common/autopilot.js',
    makeRequire({ './machineAuthor.js': machineAuthor, './trustedActors.js': trustedActors }), {});
var autopilotRunner = loadModule('js/sm/autopilotRunner.js',
    makeRequire({
        '../common/autopilot.js': autopilot, '../common/trustedActors.js': trustedActors,
        './probeText.js': loadModule('js/sm/probeText.js', makeRequire({}), {})
    }), {});
// The SM shell loads ALL-REAL through the ordered sandbox loader (the
// test_smAgent SM_EXTRACTED_FILES pattern): every sm sibling is loaded
// in dependency order through ONE shared require, so each hoisted
// sibling require resolves in the same map. No dmtools global is
// touched on the enroll path, and the runtime deps are mocked below.
var machineAuthorReal = function () {
    return loadModule('js/common/machineAuthor.js', makeRequire({}), {});
};
var trustedActorsReal = function () {
    return loadModule('js/common/trustedActors.js', makeRequire({ './machineAuthor.js': machineAuthorReal() }), {});
};
var autopilotReal = function () {
    return loadModule('js/common/autopilot.js', makeRequire({
        './machineAuthor.js': machineAuthorReal(), './trustedActors.js': trustedActorsReal()
    }), {});
};
var guestTransplantReal = function () {
    return loadModule('js/common/guestTransplant.js', makeRequire({
        './machineAuthor.js': machineAuthorReal(), './trustedActors.js': trustedActorsReal()
    }), {});
};
// A memoized recursive loader: every require resolves the REAL file
// relative to the loading file's directory (CommonJS semantics, cycles
// degrade to the in-progress exports like Node). The enroll path touches
// only pure modules at load time; runtime I/O deps are mocked below.
var MODULE_CACHE = {};
function realLoad(path) {
    if (MODULE_CACHE[path]) return MODULE_CACHE[path].exports;
    var dir = path.substring(0, path.lastIndexOf('/'));
    MODULE_CACHE[path] = { exports: {} }; // cycle guard
    function req(id) {
        var raw = (id.charAt(0) === '.') ? (dir + '/' + id) : ('js/' + id);
        var parts = raw.split('/');
        var stack = [];
        for (var i = 0; i < parts.length; i++) {
            if (parts[i] === '..') stack.pop();
            else if (parts[i] === '.' || parts[i] === '') continue;
            else stack.push(parts[i]);
        }
        return realLoad(stack.join('/'));
    }
    var exports = loadModule(path, req, {});
    MODULE_CACHE[path] = { exports: exports };
    return exports;
}
var ruleProcessor = realLoad('js/sm/ruleProcessor.js');
var guestTransplant = realLoad('js/common/guestTransplant.js');
var githubSource = realLoad('js/sm/sources/githubSource.js');

var REPO = { owner: 'acme', repo: 'widget' };
var EVENTS_FEED = JSON.stringify([
    { event: 'labeled', label: { name: 'autopilot' }, actor: { login: 'IstiN' },
      created_at: '2026-01-01T00:00:00Z' }
]);
var EVENTS_FEED_UNTRUSTED = JSON.stringify([
    { event: 'labeled', label: { name: 'autopilot' }, actor: { login: 'stranger' },
      created_at: '2026-01-02T00:00:00Z' }
]);

// The mocked SM shell: everything the enroll path touches EXCEPT the
// real decision/transport modules (those load for real above).
function makeDeps(opts) {
    var o = opts || {};
    var calls = { comments: 0, exec: [], probes: [], posted: [], removedLabels: [], addedLabels: [] };
    var tickets = o.tickets !== undefined ? o.tickets : [{
        key: 'pr-42',
        prNumber: 42,
        labels: o.labels !== undefined ? o.labels : ['autopilot'],
        state: 'OPEN',
        author: 'IstiN',
        branch: 'feature/wip',
        headRepo: 'acme/widget'
    }];
    var deps = {
        jobParams: o.jobParams || {},
        tickMovedPrs: {},
        recordRepoSeen: function () {},
        log: function (m) { calls.logs = (calls.logs || []).concat([String(m)]); },
        warn: function () {},
        error: function (m) { calls.errors = (calls.errors || []).concat([String(m)]); },
        logRuleQuery: function () {},
        syncValidationChecks: function () {},
        stampValidationChecks: function () {},
        queryRuleTickets: function () { return tickets; },
        ruleTargetSelfManagesLabel: function () { return false; },
        firstMatchingLabel: function () { return null; },
        shouldRecoverStaleTriggerLabel: function () { return false; },
        ruleBudgetRemaining: function () { return 99; },
        sweepClosedGuestBranches: function () {},
        verdictMachineLogins: function () { return ['ai-teammate']; },
        buildBranchRefreshDeps: function () { return {}; },
        moveStatus: function () {},
        buildActionDeps: function () {
            return {
                jobParams: deps.jobParams,
                verdictMachineLogins: function () { return ['ai-teammate']; },
                log: function () {},
                warn: function () {},
                error: function () {},
                dry: false,
                exec: function (c) {
                    if (String(c.command).indexOf('/events') !== -1) {
                        calls.probes = (calls.probes || []).concat([c.command]);
                        return { output: o.eventsFeed !== undefined ? o.eventsFeed : EVENTS_FEED };
                    }
                    calls.exec.push(c.command);
                    return { output: '' };
                },
                getPrComments: function () {
                    calls.comments += 1;
                    return JSON.stringify(o.comments || []);
                },
                githubTracker: function () {
                    return {
                        postComment: function (n, body) { calls.posted.push(body); },
                        removeLabel: function (n, l) { calls.removedLabels.push(l); },
                        addLabel: function (n, l) { calls.addedLabels.push(l); }
                    };
                },
                // The REAL binding: the enroll action delegates to the real
                // transport+decision (runnerDeps.tracker = the mock tracker).
                enrollAutopilotPrAction: function (repoInfo, ticket, cfg, logins, trusted) {
                    var runnerDeps = {
                        log: function () {}, warn: function () {}, error: function () {},
                        dry: false,
                        exec: this.exec, getPrComments: this.getPrComments,
                        tracker: this.githubTracker(repoInfo)
                    };
                    return autopilotRunner.enrollAutopilotPrAction(runnerDeps, repoInfo, ticket, cfg, logins, trusted);
                }
            };
        }
    };
    deps.__calls = calls;
    deps.__tickets = tickets;
    return deps;
}

function autopilotRule(queryOverrides) {
    var q = { type: 'pr', labels: ['autopilot'], notLabels: ['agent:skip', 'blocked'] };
    if (queryOverrides) {
        for (var k in queryOverrides) q[k] = queryOverrides[k];
    }
    return {
        description: 'autopilot-enroll (IT)',
        source: 'github',
        autopilot: true,
        query: q,
        localAction: 'enroll_autopilot_pr',
        limit: 5
    };
}

suite('IT-1 — same-repo autopilot full lifecycle', function () {

    test('tick: a trusted arm enrolls the PR (machine marker + assignee, label kept)', function () {
        var deps = makeDeps({});
        var cfg = { smAutopilot: {}, machineAuthor: 'ai-teammate', trustedActors: 'IstiN' };
        var res = ruleProcessor.processRule(deps, autopilotRule(), REPO, 0, null, cfg, '');
        assert.equal(res.processedKeys.length, 1, 'the enroll consumed the slot');
        assert.equal(deps.__calls.comments, 1, 'the marker probe read the PR comments');
        assert.equal(deps.__calls.posted.length, 1, 'the machine marker was stamped');
        assert.ok(deps.__calls.posted[0].indexOf('dmtools-autopilot') !== -1);
        assert.equal(deps.__calls.exec.length, 1, 'the assignee write ran');
        assert.ok(deps.__calls.exec[0].indexOf('/issues/42/assignees') !== -1);
        assert.deepEqual(deps.__calls.addedLabels, [], 'the label STAYS — it is the off switch');
        assert.deepEqual(deps.__calls.removedLabels, []);
    });

    test('recognition: the enrolled PR flows through the prMachineAuthor guards', function () {
        var enrolled = {
            key: 'pr-42', prNumber: 42, author: 'IstiN', branch: 'feature/wip',
            labels: ['autopilot', 'ai_pr_reviewed'], assignees: [{ login: 'ai-teammate' }]
        };
        var item = githubSource.__testOnlyNormalizeItem
            ? githubSource.__testOnlyNormalizeItem(enrolled)
            : enrolled;
        var machineRule = { query: { type: 'pr', labels: ['ai_pr_reviewed'], prMachineAuthor: true } };
        var provider = null;
        assert.equal(githubSource.matchesGuards(item, machineRule, provider,
            'ai-teammate', 'acme', REPO), true,
            'the enrolled PR IS machine-managed: the machine legs drive it');
        assert.equal(machineAuthor.isMachineAuthored(item, 'ai-teammate', 'acme'), true,
            'the review-once lane (notMachine query filter) stops claiming the PR: ' +
            'the author predicate reads the enrollment as machine-managed');
    });

    test('label removal = immediate disenroll (recognition flips OFF on the next query)', function () {
        var unlabelled = {
            key: 'pr-42', prNumber: 42, author: 'IstiN', branch: 'feature/wip',
            labels: ['ai_pr_reviewed'], assignees: [{ login: 'ai-teammate' }]
        };
        var machineRule = { query: { type: 'pr', labels: ['ai_pr_reviewed'], prMachineAuthor: true } };
        assert.equal(githubSource.matchesGuards(unlabelled, machineRule, null,
            'ai-teammate', 'acme', REPO), false,
            'no autopilot label — the machine legs stop immediately');
        assert.equal(machineAuthor.isMachineAuthored(unlabelled, 'ai-teammate', 'acme'), false);
    });

    test('the enroll tick is idempotent (an active machine marker = noop)', function () {
        var markerText = autopilot.autopilotMarkerComment({
            state: 'active', actor: 'IstiN', armedAt: '2026-01-01T00:00:00Z', pr: 42
        });
        var deps = makeDeps({ comments: [{ body: markerText, user: { login: 'ai-teammate' } }] });
        var res = ruleProcessor.processRule(deps, autopilotRule(), REPO, 0, null,
            { smAutopilot: {}, machineAuthor: 'ai-teammate', trustedActors: 'IstiN' }, '');
        assert.equal(res.processedKeys.length, 1);
        assert.equal(deps.__calls.posted.length, 0, 'no second marker');
        assert.equal(deps.__calls.exec.length, 0, 'no second assignee write');
    });

    test('the lane is INERT without smAutopilot (REG-guest113 doctrine)', function () {
        var deps = makeDeps({});
        var res = ruleProcessor.processRule(deps, autopilotRule(), REPO, 0, null,
            { machineAuthor: 'ai-teammate' }, '');
        assert.equal(res.processedKeys.length, 0, 'no action on unconfigured repos');
        assert.equal(deps.__calls.exec.length, 0);
    });
});

suite('IT-2 — cross-repo fork: autopilot feeds the SAME guestTransplant engine', function () {

    test('the trigger-label aliases reach the rule query (cfg.labels)', function () {
        var deps = makeDeps({ tickets: [] });
        var rule = {
            description: 'guest-transplant (IT)', source: 'github', guestTransplant: true,
            query: { type: 'pr', labels: ['po_accept'], crossRepo: true, notMachine: true, draft: false },
            localAction: 'transplant_guest_pr', limit: 1
        };
        ruleProcessor.processRule(deps, rule, REPO, 0, null,
            { smGuestTransplant: { labels: ['po_accept', 'autopilot'] } }, '');
        assert.deepEqual(rule.query.labels, ['po_accept', 'autopilot'],
            'the query now matches BOTH trigger labels');
    });

    test('a trusted autopilot arm on a fork PR transplants via the engine', function () {
        var seq = guestTransplant.transplantSequence({
            cfg: guestTransplant.resolveGuestTransplantConfig({}, {
                smGuestTransplant: { labels: ['po_accept', 'autopilot'] }
            }),
            base: { owner: 'acme', repo: 'widget', baseBranch: 'main' },
            source: {
                prNumber: 77, title: 'External fix', author: 'extcontributor',
                labels: ['autopilot'], headRepo: 'extcontributor/widget-fork',
                draft: false, state: 'OPEN'
            },
            headSha: 'aaa00000000000000000000000000000000000aa',
            armEvent: { login: 'IstiN', createdAt: '2026-01-01T00:00:00Z', label: 'autopilot' },
            trustedActors: ['istin'],
            machineLogins: ['ai-teammate'],
            marker: null,
            branchExists: false,
            openTransplantPr: null
        });
        assert.equal(seq.decision, 'transplant',
            'the fork PR takes the po_accept path under the autopilot alias');
        assert.ok(seq.steps.length > 0);
    });
});

// gh-1636 rework (BLOCKING): the QUERY layer is the first wall — the
// enroll rule must not even SEE a fork head (sameRepo guard), and the
// recognition predicate must not resurrect a refused enrollment.
suite('IT-1b — fork exclusion: the enroll lane never claims a fork head', function () {

    test('the sameRepo query guard drops fork items (and fails closed on missing headRepo)', function () {
        var rule = { query: { type: 'pr', labels: ['autopilot'], sameRepo: true } };
        var fork = {
            key: 'pr-77', prNumber: 77, author: 'extcontributor', branch: 'fix',
            labels: ['autopilot'], headRepo: 'extcontributor/widget-fork'
        };
        var same = {
            key: 'pr-42', prNumber: 42, author: 'IstiN', branch: 'feature/wip',
            labels: ['autopilot'], headRepo: 'acme/widget'
        };
        var unattributable = {
            key: 'pr-78', prNumber: 78, author: 'IstiN', branch: 'feature/x',
            labels: ['autopilot'], headRepo: null
        };
        assert.equal(githubSource.matchesGuards(fork, rule, null, 'ai-teammate', 'acme',
            REPO), false, 'a fork head never matches the enroll query');
        assert.equal(githubSource.matchesGuards(same, rule, null, 'ai-teammate', 'acme',
            REPO), true, 'a same-repo head matches');
        assert.equal(githubSource.matchesGuards(unattributable, rule, null, 'ai-teammate',
            'acme', REPO), false,
            'a head the payload cannot attribute FAILS CLOSED (never enroll blind)');
        assert.equal(githubSource.matchesGuards(fork,
            { query: { type: 'pr', labels: ['autopilot'] } }, null, 'ai-teammate', 'acme',
            REPO), true,
            'without the guard the behavior is unchanged (opt-in query field)');
    });

    test('the recognition never resurrects a fork enrollment (isAutopilotManaged + repo)', function () {
        var forkEnrolled = {
            key: 'pr-77', prNumber: 77, author: 'extcontributor', branch: 'fix',
            labels: ['autopilot'], assignees: [{ login: 'ai-teammate' }],
            headRepo: 'extcontributor/widget-fork'
        };
        assert.equal(githubSource.matchesGuards(forkEnrolled,
            { query: { type: 'pr', labels: ['autopilot'], prMachineAuthor: true } }, null,
            'ai-teammate', 'acme', REPO), false,
            'even with label+machine assignee, a fork head is NOT machine-managed');
    });

    test('a tick over a fork-labeled ticket consumes NOTHING (end to end)', function () {
        var deps = makeDeps({
            tickets: [{
                key: 'pr-77', prNumber: 77, labels: ['autopilot'], state: 'OPEN',
                author: 'extcontributor', branch: 'fix', headRepo: 'extcontributor/widget-fork'
            }]
        });
        var cfg = { smAutopilot: {}, machineAuthor: 'ai-teammate', trustedActors: 'IstiN' };
        var rule = autopilotRule();
        rule.query.sameRepo = true;
        var res = ruleProcessor.processRule(deps, rule, REPO, 0, null, cfg, '');
        assert.equal(res.processedKeys.length, 0, 'the fork PR is not enrolled');
        assert.equal(deps.__calls.exec.length, 0, 'no assignee write');
        assert.equal(deps.__calls.posted.length, 0, 'no marker');
    });
});

suite('IT-3 — untrusted actor rejection', function () {

    test('tick: an untrusted arm is refused with ZERO machine actions', function () {
        var deps = makeDeps({ eventsFeed: EVENTS_FEED_UNTRUSTED });
        var res = ruleProcessor.processRule(deps, autopilotRule(), REPO, 0, null,
            { smAutopilot: {}, machineAuthor: 'ai-teammate', trustedActors: 'IstiN' }, '');
        assert.equal(res.processedKeys.length, 0, 'the refusal does not consume the slot');
        assert.equal(deps.__calls.exec.length, 0, 'no assignee write');
        assert.equal(deps.__calls.posted.length, 0, 'no marker');
        assert.deepEqual(deps.__calls.addedLabels, [], 'no label writes');
    });

    test('tick: an untrusted arm over an EXISTING enrollment disenrolls the PR', function () {
        var markerText = autopilot.autopilotMarkerComment({
            state: 'active', actor: 'IstiN', armedAt: '2026-01-01T00:00:00Z', pr: 42
        });
        var deps = makeDeps({
            eventsFeed: EVENTS_FEED_UNTRUSTED,
            comments: [{ body: markerText, user: { login: 'ai-teammate' } }]
        });
        var res = ruleProcessor.processRule(deps, autopilotRule(), REPO, 0, null,
            { smAutopilot: {}, machineAuthor: 'ai-teammate', trustedActors: 'IstiN' }, '');
        assert.deepEqual(deps.__calls.removedLabels, ['autopilot'],
            'the stale enrollment comes OFF');
        assert.equal(deps.__calls.posted.length, 1, 'the disenroll notice is posted');
        assert.equal(res.processedKeys.length, 1, 'the disenroll steps ran');
        assert.equal(deps.__calls.exec.length, 0, 'never an assignee write');
    });

    test('the workflow assigned-gate refuses an untrusted actor (AC5 parity)', function () {
        var d = trustedActors.decideTrustedActorGate({
            eventName: 'issues', action: 'assigned', actor: 'mallory',
            trustedActorsRaw: 'IstiN', machineIdentitiesRaw: 'ai-teammate'
        });
        assert.equal(d.proceed, false);
        assert.ok(String(d.notice).indexOf('untrusted actor') !== -1);
    });

    test('REG (live pr-2890): bindActionHandlerDeps works even when caller omits m.autopilotRunnerModule', function () {
        var prLifecycle = loadModule('js/sm/prLifecycleActions.js', makeRequire({
            './ciDispatchPriority.js': {},
            '../common/guestTransplant.js': {},
            '../common/issuePlan.js': {},
            '../common/machineAuthor.js': machineAuthor,
            '../common/machineNotice.js': {},
            './mergeTrainActions.js': {},
            '../common/planAdvance.js': {},
            '../common/prTerminalState.js': {},
            '../common/reworkLoopGuard.js': {},
            './autopilotRunner.js': {
                enrollAutopilotPrAction: function () { return true; }
            },
            '../common/trustedActors.js': trustedActors
        }), {});
        var bound = prLifecycle.bindActionHandlerDeps({
            githubTracker: function () { return {}; }
        }, {
            gtDeps: {},
            rvDeps: {},
            pDeps: {},
            wdDeps: {},
            reworkAndVerdictsModule: {},
            verdictAndFailStateModule: {},
            workflowDispatchModule: {},
            mergeAndParkProbesModule: {},
            guestTransplantRunnerModule: {},
            parkAndActorProbesModule: {},
            validationProbesModule: {},
            checkRunCuresModule: {},
            tickOrchestratorModule: {}
            , workflowRunTrackingModule: { hasActiveLegRun: function () { return false; } }
        });
        assert.equal(bound.enrollAutopilotPrAction(REPO, { prNumber: 2890 }, { label: 'autopilot' }, ['ai-teammate'], ['IstiN']), true);
    });
});
