/**
 * Unit tests for js/common/dispatchLatch.js — the dispatcher-side
 * recent-dispatch visibility latch (pr-2603 sibling-lane race closure):
 *
 *   - latch semantics — note → within-grace HIT (single-use: the entry is
 *     pruned, so the latch suppresses exactly one sibling per real
 *     dispatch) → expiry is a miss; prune; reset; the 90s default.
 *   - the dispatchVisibilityGraceMs knob — dispatchGraceMsOf (default 90s,
 *     0 = off, deepMerge-safe overrides, invalid values fall back).
 *   - the dispatch-site integration — workflowDispatch.triggerWorkflow with
 *     the run-list probes BLIND (the pr-2603 world: a run dispatched 2s ago
 *     is invisible to every status listing): first arm dispatches, the
 *     sibling arm within the grace skips with the grace log, expiry and
 *     knob-off proceed, different branches never collide, dry-run arms
 *     nothing. All timing is injected nowMs / pre-seeded latch entries —
 *     no sleeps.
 *
 * The integration harness loads workflowDispatch.js with the REAL sibling
 * modules (configLoader, forkDispatch, dispatchInputs, workflowRunTracking,
 * triggerFailures, validationLiveness, prTerminalState, labelList,
 * workflowRuns, branchLegGuard) and stubs only the transport edges: the
 * scm module (empty run lists = probes blind; the trigger spy) and
 * buildEncodedConfig (context-pack encoding, covered by its own suite).
 * The latch instance is loaded ONCE and shared into workflowDispatch's
 * require map, so the site wiring and these assertions see the same Map —
 * the production contract (one latch instance per engine).
 */

'use strict';

/* global loadModule, makeRequire, suite, test, assert */

var latch = loadModule('js/common/dispatchLatch.js', makeRequire({}), {});

// ── ── latch semantics (D1) ──────────────────────────────────────────────────

suite('dispatchLatch key + defaults (pr-2603)', function () {
    test('key is workflowFile|branch — the branchLegGuard shape', function () {
        assert.equal(latch.dispatchLatchKey('ai-teammate.yml', 'ai/gh-1226'),
            'ai-teammate.yml|ai/gh-1226', 'workflowFile and branch join on |');
    });

    test('a falsy branch yields null — no-branch carriers stay inert', function () {
        assert.equal(latch.dispatchLatchKey('ai-teammate.yml', ''), null, 'empty branch');
        assert.equal(latch.dispatchLatchKey('ai-teammate.yml', null), null, 'null branch');
        assert.equal(latch.dispatchLatchKey('ai-teammate.yml', undefined), null, 'undefined branch');
    });

    test('DEFAULT_GRACE_MS is the 90s visibility window', function () {
        assert.equal(latch.DEFAULT_GRACE_MS, 90000, 'the pr-2603 default grace');
    });
});

suite('dispatchLatch note → HIT → single-use → expiry', function () {
    test('noteDispatch + isWithinGrace: inside the window is a HIT', function () {
        latch.reset();
        var key = 'wf.yml|b';
        latch.noteDispatch(key, 1000);
        assert.equal(latch.isWithinGrace(key, 1000, 90000), true, 'age 0 is a HIT');
    });

    test('a HIT prunes the entry — single-use: the latch suppresses exactly one sibling', function () {
        latch.reset();
        var key = 'wf.yml|b';
        latch.noteDispatch(key, 1000);
        assert.equal(latch.isWithinGrace(key, 2000, 90000), true, 'first sibling is suppressed');
        assert.equal(latch.isWithinGrace(key, 2001, 90000), false,
            'the entry is consumed — a later same-tick arm proceeds (the concurrency backstop owns it)');
        latch.noteDispatch(key, 3000);
        assert.equal(latch.isWithinGrace(key, 3001, 90000), true,
            'a NEW dispatch re-arms the latch');
    });

    test('expiry is a miss: age >= graceMs leaves the window', function () {
        latch.reset();
        var key = 'wf.yml|b';
        latch.noteDispatch(key, 1000);
        assert.equal(latch.isWithinGrace(key, 1000 + 89999, 90000), true, 'just inside the window');
        latch.noteDispatch(key, 1000); // the HIT above consumed the entry — re-arm for the boundary
        assert.equal(latch.isWithinGrace(key, 1000 + 90000, 90000), false,
            'age === graceMs is expiry, not a HIT');
    });

    test('an unknown key is a miss (never latched)', function () {
        latch.reset();
        assert.equal(latch.isWithinGrace('never-noted|b', 5000, 90000), false);
    });

    test('graceMs <= 0 is always a miss — the knob-off contract', function () {
        latch.reset();
        var key = 'wf.yml|b';
        latch.noteDispatch(key, 1000);
        assert.equal(latch.isWithinGrace(key, 1001, 0), false, '0 disables');
        assert.equal(latch.isWithinGrace(key, 1001, -1), false, 'negative disables');
    });

    test('noteDispatch overwrites — the newest dispatch epoch owns the window', function () {
        latch.reset();
        var key = 'wf.yml|b';
        latch.noteDispatch(key, 1000);
        latch.noteDispatch(key, 100000);
        assert.equal(latch.isWithinGrace(key, 1000 + 90000, 90000), false,
            'the first epoch aged out — the second owns the key now');
        assert.equal(latch.isWithinGrace(key, 100000 + 1, 90000), true);
    });

    test('noteDispatch with a falsy key is inert', function () {
        latch.reset();
        latch.noteDispatch(null, 1000);
        assert.equal(latch.isWithinGrace(null, 1001, 90000), false);
    });
});

suite('dispatchLatch prune + reset', function () {
    test('prune drops expired entries and keeps fresh ones', function () {
        latch.reset();
        var stale = 'wf.yml|stale', fresh = 'wf.yml|fresh';
        latch.noteDispatch(stale, 0);
        latch.noteDispatch(fresh, 1000);
        latch.prune(1000, 500);
        assert.equal(latch.isWithinGrace(stale, 1000, 500), false,
            'the expired entry was dropped');
        assert.equal(latch.isWithinGrace(fresh, 1000, 500), true,
            'the fresh entry survived the prune');
    });

    test('prune drops entries exactly at the window edge', function () {
        latch.reset();
        latch.noteDispatch('wf.yml|edge', 0);
        latch.prune(500, 500);
        assert.equal(latch.isWithinGrace('wf.yml|edge', 500, 500), false,
            'age === graceMs is pruned');
    });

    test('reset clears everything (test seam — a fresh tick engine in production)', function () {
        latch.reset();
        latch.noteDispatch('wf.yml|a', 1000);
        latch.noteDispatch('wf.yml|b', 1000);
        latch.reset();
        assert.equal(latch.isWithinGrace('wf.yml|a', 1001, 90000), false);
        assert.equal(latch.isWithinGrace('wf.yml|b', 1001, 90000), false);
    });
});

// ── ── dispatch-site integration (D2) ────────────────────────────────────────

var capturedTriggers = [];
var fakeScm = {
    createScm: function () {
        return {
            // The pr-2603 world: the status fan-out sees NOTHING — a run
            // dispatched seconds ago is invisible to every listing.
            listWorkflowRuns: function () { return '[]'; },
            triggerWorkflow: function (owner, repo, workflowFile, inputs, ref) {
                capturedTriggers.push({ owner: owner, repo: repo, workflowFile: workflowFile,
                    inputs: JSON.parse(inputs), ref: ref });
                return 'ok';
            }
        };
    }
};
var fakeBuildEncoded = {
    resolveConfigFile: function () { return 'cfg-encoded.json'; },
    resolveProjectKey: function () { return 'proj-key'; },
    buildEncodedConfig: function () { return '{"encoded":true}'; },
    resolveTicketInputJql: function () { return 'jql-placeholder'; }
};

var legRunVocabReal = loadModule('js/common/legRunVocab.js', makeRequire({}), {});
var labelListReal = loadModule('js/common/labelList.js', makeRequire({}), {});
var prTerminalReal = loadModule('js/common/prTerminalState.js', makeRequire({}), {});
var lvReal = loadModule('js/common/validationLiveness.js', makeRequire({}), {});
var workflowRunsReal = loadModule('js/common/workflowRuns.js', makeRequire({}), {});
var branchLegGuardReal = loadModule('js/common/branchLegGuard.js',
    makeRequire({ './legRunVocab.js': legRunVocabReal }), {});
var configJsReal = loadModule('js/config.js', makeRequire({}), {});
var configLoaderReal = loadModule('js/configLoader.js',
    makeRequire({ './config.js': configJsReal }), {});
var triggerFailuresReal = loadModule('js/common/triggerFailures.js', makeRequire({}), {});
var forkDispatchReal = loadModule('js/common/forkDispatch.js',
    makeRequire({ './validationLiveness.js': lvReal }), {});
var prTerminalDispatch = loadModule('js/common/prTerminalState.js', makeRequire({}), {});
var dispatchInputsReal = loadModule('js/sm/dispatchInputs.js',
    makeRequire({ '../common/buildEncodedConfig.js': fakeBuildEncoded }), {});
var wRunTrackingReal = loadModule('js/sm/workflowRunTracking.js', makeRequire({
    '../common/branchLegGuard.js': branchLegGuardReal,
    '../common/labelList.js': labelListReal,
    '../common/prTerminalState.js': prTerminalReal,
    '../common/scm.js': fakeScm,
    '../common/workflowRuns.js': workflowRunsReal
}), {});
var wd = loadModule('js/sm/workflowDispatch.js', makeRequire({
    '../common/buildEncodedConfig.js': fakeBuildEncoded,
    '../configLoader.js': configLoaderReal,
    '../config.js': configJsReal,
    '../common/forkDispatch.js': forkDispatchReal,
    '../common/labelList.js': labelListReal,
    '../common/prTerminalState.js': prTerminalDispatch,
    './dispatchInputs.js': dispatchInputsReal,
    '../common/scm.js': fakeScm,
    '../common/triggerFailures.js': triggerFailuresReal,
    '../common/validationLiveness.js': lvReal,
    '../common/dispatchLatch.js': latch,   // the SHARED instance — site wiring + assertions see one Map
    './workflowRunTracking.js': wRunTrackingReal
}), {});

var REPO = { owner: 'acme', repo: 'widgets' };
var BASE_CFG = { git: { baseBranch: 'main' } };

// Both latch layers start empty per test: the grace Map (the shared latch
// instance) AND workflowDispatch's own gh-1540 in-tick latch — the module
// instance persists across tests in this harness, and a leaked branch::leg
// recording would pre-empt the grace at the wrong layer.
function resetLatches() {
    latch.reset();
    wd.resetInTickDispatchLatch();
}

function makeDeps(dry) {
    var logs = [];
    return {
        deps: {
            log: function (m) { logs.push(m); },
            warn: function (m) { logs.push(m); },
            error: function (m) { logs.push(m); },
            dry: !!dry
        },
        logs: logs
    };
}

// Two sibling lanes on the SAME branch with DIFFERENT leg inputs — the
// gh-1540 in-tick latch (branch::leg) cannot see the collision; only the
// workflowFile|branch grace can.
var REVIEW_RULE = { id: 'review-on-label', workflowRef: 'main', inputs: { leg: 'review', branch: '{branch}' } };
var REWORK_RULE = { id: 'rework-on-label', workflowRef: 'main', inputs: { leg: 'rework', branch: '{branch}' } };

function arm(deps, rule, ticketKey, branch, cfg) {
    return wd.triggerWorkflow(deps, REPO, ticketKey, rule, cfg || BASE_CFG, null,
        { branch: branch, issueNumber: 1226, prNumber: 1227 }, {});
}

suite('dispatch site: sibling-lane grace (pr-2603 world, probes blind)', function () {
    test('first arm dispatches, the sibling arm within the grace skips with the grace log', function () {
        resetLatches();
        capturedTriggers.length = 0;
        var d1 = makeDeps(false);
        assert.equal(arm(d1.deps, REVIEW_RULE, 'issue-anchored', 'ai/gh-1226'), true,
            'the first arm dispatches (nothing noted yet)');
        assert.equal(capturedTriggers.length, 1, 'exactly one dispatch so far');

        var d2 = makeDeps(false);
        assert.equal(arm(d2.deps, REWORK_RULE, 'pr-anchored', 'ai/gh-1226'), false,
            'the sibling arm within the grace is skipped');
        assert.equal(capturedTriggers.length, 1, 'no twin dispatch');
        var graceLines = d2.logs.filter(function (l) {
            return l.indexOf('⏭️') !== -1 && l.indexOf('visibility grace') !== -1;
        });
        assert.equal(graceLines.length, 1, 'the skip names the grace reason once');
        assert.ok(graceLines[0].indexOf('pr-anchored') !== -1, 'the log names the ticket');
        assert.ok(graceLines[0].indexOf('ai/gh-1226') !== -1, 'the log names the branch');
        assert.ok(graceLines[0].indexOf('90s') !== -1, 'the log names the window length');
        assert.ok(graceLines[0].indexOf('sibling-lane race guard') !== -1,
            'the log names the race guard');
        assert.ok(!d2.logs.some(function (l) { return l.indexOf('in-tick dispatch latch') !== -1; }),
            'the gh-1540 latch (branch::leg) did NOT fire — the grace is the layer that caught it');
    });

    test('single-use: the arm after a consumed grace HIT proceeds (the backstop owns it)', function () {
        resetLatches();
        capturedTriggers.length = 0;
        var d1 = makeDeps(false);
        arm(d1.deps, REVIEW_RULE, 'issue-anchored', 'ai/gh-1226');
        var d2 = makeDeps(false);
        assert.equal(arm(d2.deps, REWORK_RULE, 'pr-anchored', 'ai/gh-1226'), false,
            'second arm: grace HIT (consumes the entry)');
        var d3 = makeDeps(false);
        assert.equal(arm(d3.deps, REWORK_RULE, 'third-arm', 'ai/gh-1226'), true,
            'the entry is single-use — the next arm proceeds into the cancel backstop');
        assert.equal(capturedTriggers.length, 2, 'first + third arm dispatched');
    });

    test('grace expiry (injected nowMs): the dispatch proceeds', function () {
        resetLatches();
        capturedTriggers.length = 0;
        // Seed the latch through its own API with an epoch OUTSIDE the window
        // relative to the site's Date.now() clock — the expiry contract
        // without a sleep.
        latch.noteDispatch(latch.dispatchLatchKey('ai-teammate.yml', 'ai/gh-1226'),
            Date.now() - latch.DEFAULT_GRACE_MS - 1);
        var d = makeDeps(false);
        assert.equal(arm(d.deps, REWORK_RULE, 'pr-anchored', 'ai/gh-1226'), true,
            'an expired entry is a miss — the dispatch proceeds');
        assert.equal(capturedTriggers.length, 1);
    });

    test('knob 0 disables the latch: the dispatch proceeds immediately', function () {
        resetLatches();
        capturedTriggers.length = 0;
        var offCfg = { git: { baseBranch: 'main' }, sm: { dispatchVisibilityGraceMs: 0 } };
        var d1 = makeDeps(false);
        assert.equal(arm(d1.deps, REVIEW_RULE, 'issue-anchored', 'ai/gh-1226', offCfg), true);
        var d2 = makeDeps(false);
        assert.equal(arm(d2.deps, REWORK_RULE, 'pr-anchored', 'ai/gh-1226', offCfg), true,
            'knob 0 — the sibling dispatches immediately');
        assert.equal(capturedTriggers.length, 2);
        assert.ok(!d2.logs.some(function (l) { return l.indexOf('visibility grace') !== -1; }),
            'no grace skip-log under knob 0');
    });

    test('a configured override narrows the window (deepMerge-safe knob)', function () {
        resetLatches();
        capturedTriggers.length = 0;
        var cfg = { git: { baseBranch: 'main' }, sm: { dispatchVisibilityGraceMs: 5000 } };
        latch.noteDispatch(latch.dispatchLatchKey('ai-teammate.yml', 'ai/gh-1226'), Date.now() - 4000);
        var d1 = makeDeps(false);
        assert.equal(arm(d1.deps, REWORK_RULE, 'pr-anchored', 'ai/gh-1226', cfg), false,
            '4s < 5s override — still within the narrowed window');
        assert.ok(d1.logs.some(function (l) { return l.indexOf('5s') !== -1; }),
            'the log renders the override window in seconds');
        resetLatches();
        latch.noteDispatch(latch.dispatchLatchKey('ai-teammate.yml', 'ai/gh-1226'), Date.now() - 5001);
        var d2 = makeDeps(false);
        assert.equal(arm(d2.deps, REWORK_RULE, 'pr-anchored', 'ai/gh-1226', cfg), true,
            'past the override window — dispatch proceeds');
    });

    test('different branches do NOT collide (same workflowFile)', function () {
        resetLatches();
        capturedTriggers.length = 0;
        var d1 = makeDeps(false);
        assert.equal(arm(d1.deps, REVIEW_RULE, 'issue-anchored', 'ai/gh-1226'), true);
        var d2 = makeDeps(false);
        assert.equal(arm(d2.deps, REVIEW_RULE, 'issue-anchored', 'ai/gh-9999'), true,
            'another branch — never suppressed');
        assert.equal(capturedTriggers.length, 2, 'both branches dispatched');
    });

    test('a dispatch on another workflowFile never collides with this one', function () {
        resetLatches();
        capturedTriggers.length = 0;
        var d1 = makeDeps(false);
        assert.equal(arm(d1.deps, REVIEW_RULE, 'issue-anchored', 'ai/gh-1226'), true);
        // a different leg value too — the gh-1540 branch::leg latch must not
        // be the catcher here; only the workflowFile dimension of the grace
        // key decides this arm.
        var other = { id: 'other-leg', workflowRef: 'main', workflowFile: 'other.yml', inputs: { leg: 'kicker', branch: '{branch}' } };
        var d2 = makeDeps(false);
        assert.equal(arm(d2.deps, other, 'issue-anchored', 'ai/gh-1226'), true,
            'the key is workflowFile|branch — another workflow is a different key');
    });

    test('dry-run dispatches arm nothing', function () {
        resetLatches();
        capturedTriggers.length = 0;
        var d1 = makeDeps(true);
        assert.equal(arm(d1.deps, REVIEW_RULE, 'issue-anchored', 'ai/gh-1226'), undefined,
            'dry mode dispatches nothing (existing contract)');
        assert.equal(capturedTriggers.length, 0);
        var d2 = makeDeps(false);
        assert.equal(arm(d2.deps, REWORK_RULE, 'pr-anchored', 'ai/gh-1226'), true,
            'the dry arm never noted — the real dispatch proceeds');
    });

    test('no-branch items bypass the latch entirely', function () {
        resetLatches();
        capturedTriggers.length = 0;
        var d1 = makeDeps(false);
        assert.equal(wd.triggerWorkflow(d1.deps, REPO, 'P-1', REVIEW_RULE, BASE_CFG, null,
            { issueNumber: 1226 }, {}), true, 'a branchless item dispatches');
        var d2 = makeDeps(false);
        assert.equal(wd.triggerWorkflow(d2.deps, REPO, 'P-2', REWORK_RULE, BASE_CFG, null,
            { issueNumber: 1226 }, {}), true, 'the second branchless item dispatches too');
        assert.equal(capturedTriggers.length, 2);
    });
});

suite('dispatchVisibilityGraceMs knob resolution (latch graceMsOf)', function () {
    function graceMsOf(cfg) { return latch.graceMsOf(cfg); }

    test('missing config / missing sm section → the 90s default', function () {
        assert.equal(graceMsOf(undefined), 90000);
        assert.equal(graceMsOf({}), 90000);
        assert.equal(graceMsOf({ git: { baseBranch: 'main' } }), 90000);
        assert.equal(graceMsOf({ sm: {} }), 90000);
    });

    test('0 = off; a numeric override wins', function () {
        assert.equal(graceMsOf({ sm: { dispatchVisibilityGraceMs: 0 } }), 0, 'explicit number 0 = off');
        assert.equal(graceMsOf({ sm: { dispatchVisibilityGraceMs: 5000 } }), 5000);
    });

    test('string overrides coerce (jobParamPatch JSON is stringly)', function () {
        assert.equal(graceMsOf({ sm: { dispatchVisibilityGraceMs: '0' } }), 0, 'numeric string 0 = off');
        assert.equal(graceMsOf({ sm: { dispatchVisibilityGraceMs: '60000' } }), 60000);
    });

    test('the falsy-but-not-undefined family falls back to the default (fail-safe, pr-1580 r2)', function () {
        // Number(null) / Number('') / Number(false) are all 0 — the guard-OFF
        // value — so a plain Number() coercion silently disables the race
        // guard on the most plausible unset spellings. Only an honest number
        // or numeric string is honored; everything else is the default.
        assert.equal(graceMsOf({ sm: { dispatchVisibilityGraceMs: null } }), 90000, 'null is unset, not off');
        assert.equal(graceMsOf({ sm: { dispatchVisibilityGraceMs: '' } }), 90000, "'' is unset, not off");
        assert.equal(graceMsOf({ sm: { dispatchVisibilityGraceMs: false } }), 90000, 'false is unset, not off');
        assert.equal(graceMsOf({ sm: { dispatchVisibilityGraceMs: true } }), 90000, 'booleans are never honored');
    });

    test('invalid values fall back to the default (fail-safe: the guard stays ON)', function () {
        assert.equal(graceMsOf({ sm: { dispatchVisibilityGraceMs: -5 } }), 90000, 'negative is unset, not off');
        assert.equal(graceMsOf({ sm: { dispatchVisibilityGraceMs: 'abc' } }), 90000);
        assert.equal(graceMsOf({ sm: { dispatchVisibilityGraceMs: NaN } }), 90000);
    });

    test('the DEFAULTS knob ships with the config loader (deepMerge-safe override)', function () {
        assert.equal(configLoaderReal.DEFAULTS.sm.dispatchVisibilityGraceMs, 90000,
            'configLoader.DEFAULTS.sm.dispatchVisibilityGraceMs defaults to 90s');
        var merged = configLoaderReal.deepMerge(
            { sm: { workflowRef: '', dispatchVisibilityGraceMs: 90000 } },
            { sm: { dispatchVisibilityGraceMs: 0 } });
        assert.equal(merged.sm.dispatchVisibilityGraceMs, 0,
            'a project sm section overrides the knob WITHOUT losing the sm siblings (deepMerge recursion)');
        assert.equal(merged.sm.workflowRef, '', 'the sibling key survived the merge');
    });
});
