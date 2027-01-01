/**
 * Node-based test harness for agent unit tests.
 *
 * Mirrors the GraalJS testRunner API so the same test files can be executed
 * in environments where the dmtools JSRunner is not available.
 * Provides: test(), suite(), assert, loadModule(), makeRequire(), trackersMock()
 */

const fs = require('fs');
const path = require('path');

var _results_ = { passed: 0, failed: 0, errors: [] };
var _currentSuite_ = 'default';

function test(name, fn) {
    var fullName = _currentSuite_ + ' > ' + name;
    try {
        fn();
        _results_.passed++;
        console.log('  ✅ ' + fullName);
    } catch (e) {
        _results_.failed++;
        var msg = e.message || String(e);
        _results_.errors.push({ name: fullName, error: msg });
        console.log('  ❌ ' + fullName);
        console.log('     ' + msg);
    }
}

function suite(name, fn) {
    var prev = _currentSuite_;
    _currentSuite_ = name;
    console.log('\n── ' + name + ' ──');
    fn();
    _currentSuite_ = prev;
}

var assert = {
    equal: function(actual, expected, msg) {
        if (actual !== expected) {
            throw new Error(
                (msg ? msg + ': ' : '') +
                'expected ' + JSON.stringify(expected) + ' but got ' + JSON.stringify(actual)
            );
        }
    },
    notEqual: function(actual, unexpected, msg) {
        if (actual === unexpected) {
            throw new Error(
                (msg ? msg + ': ' : '') +
                'expected value to not equal ' + JSON.stringify(unexpected)
            );
        }
    },
    deepEqual: function(actual, expected, msg) {
        var a = JSON.stringify(actual);
        var b = JSON.stringify(expected);
        if (a !== b) {
            throw new Error(
                (msg ? msg + ': ' : '') +
                '\n  expected: ' + b +
                '\n  actual:   ' + a
            );
        }
    },
    ok: function(val, msg) {
        if (!val) {
            throw new Error(msg || ('expected truthy, got: ' + JSON.stringify(val)));
        }
    },
    notOk: function(val, msg) {
        if (val) {
            throw new Error(msg || ('expected falsy, got: ' + JSON.stringify(val)));
        }
    },
    contains: function(str, substr, msg) {
        if (typeof str !== 'string' || str.indexOf(substr) === -1) {
            throw new Error(
                (msg ? msg + ': ' : '') +
                JSON.stringify(str) + ' does not contain ' + JSON.stringify(substr)
            );
        }
    },
    notContains: function(str, substr, msg) {
        if (typeof str === 'string' && str.indexOf(substr) !== -1) {
            throw new Error(
                (msg ? msg + ': ' : '') +
                JSON.stringify(str) + ' should not contain ' + JSON.stringify(substr)
            );
        }
    },
    throws: function(fn, msg) {
        var threw = false;
        try { fn(); } catch (e) { threw = true; }
        if (!threw) {
            throw new Error(msg || 'expected function to throw but it did not');
        }
    },
    doesNotThrow: function(fn, msg) {
        try {
            fn();
        } catch (e) {
            throw new Error(
                (msg ? msg + ': ' : '') +
                'expected function not to throw but it threw: ' + (e && e.message ? e.message : e)
            );
        }
    }
};

// The pack root is derived from this file (js/unit-tests/ -> repo root), so the harness works from
// any cwd and without an `agents/` symlink: a path is tried as given, against the pack root, and
// with a consumer-layout `agents/` prefix stripped.
var PACK_ROOT = path.resolve(__dirname, '..', '..');

function resolveExisting(p, accept) {
    var rel = path.isAbsolute(String(p)) ? String(p) : String(p).replace(/^\.\//, '');
    var stripped = rel.indexOf('agents/') === 0 ? rel.substring('agents/'.length) : rel;
    // Relative paths are pack-root relative first (as the dmtools runner, which runs from the repo
    // root, treats '.'); the caller's cwd is only a fallback.
    var candidates = [
        path.resolve(PACK_ROOT, rel),
        path.resolve(PACK_ROOT, stripped),
        path.resolve(process.cwd(), p),
        path.resolve(process.cwd(), 'agents', rel)
    ];
    for (var i = 0; i < candidates.length; i++) {
        try {
            if (accept(fs.statSync(candidates[i]))) return candidates[i];
        } catch (e) { /* try the next candidate */ }
    }
    return null;
}

function file_read(args) {
    var p = args && args.path ? args.path : args;
    var resolved = resolveExisting(p, function(st) { return st.isFile(); });
    if (!resolved) {
        throw new Error('file_read: file not found: ' + p);
    }
    return fs.readFileSync(resolved, 'utf8');
}

// Java FileTools / dmtools-dart parity: JSON {"entries": [absolute paths, sorted]} for a readable
// directory, null otherwise. Same 'agents/' fallback as file_read.
function file_list(args) {
    var p = args && args.path ? args.path : args;
    var dir = resolveExisting(p, function(st) { return st.isDirectory(); });
    if (!dir) return null;
    return JSON.stringify({ entries: fs.readdirSync(dir).map(function(n) { return path.join(dir, n); }).sort() });
}

var moduleFactoryCache = Object.create(null);

function _codeFingerprint_(s) {
    var n = s.length;
    var h1 = 2166136261;
    var h2 = 1315423911;
    var step = n > 4096 ? Math.floor(n / 1024) : 1;
    for (var i = 0; i < n; i += step) {
        var c = s.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 16777619);
        h2 = Math.imul(h2 ^ (c + i), 2654435761);
    }
    return (h1 >>> 0).toString(36) + '_' + (h2 >>> 0).toString(36) + ':' + n;
}

function _mockScopeFor_(mocks) {
    var src = mocks || {};
    var box = Object.create(null);
    var keys = Object.keys(src);
    for (var i = 0; i < keys.length; i++) box[keys[i]] = src[keys[i]];
    if (!('__dirname' in src)) box.__dirname = undefined;
    return new Proxy(box, {
        has: function(t, k) {
            return typeof k !== 'symbol' && Object.prototype.hasOwnProperty.call(t, k);
        },
        get: function(t, k) {
            return k === Symbol.unscopables ? undefined : t[k];
        },
        set: function(t, k, v) {
            if (Object.prototype.hasOwnProperty.call(t, k) || !(k in global)) t[k] = v;
            else global[k] = v;
            return true;
        }
    });
}

// ONE compiled factory per module file (not per mock-key permutation): `with (_mockScope_)`
// binds per-call mock names dynamically without re-compiling 700+ KB nyc-instrumented
// sources 300+ times across distinct mock bags (~2.5 GB V8 Script/AST heap savings),
// and stores only a short fingerprint instead of retaining raw code strings.
function compiledModuleFactory_(modulePath, code) {
    var normPath = String(modulePath).replace(/^\.\//, '').replace(/^agents\//, '');
    var tag = _codeFingerprint_(code);
    var cached = moduleFactoryCache[normPath];
    if (cached && cached.tag === tag) return cached.factory;
    var body = code.replace(/^((?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*)(['"]use strict['"]\s*;?)/, '$1/* $2 */');
    var factory = eval('(function(module, exports, require, _mockScope_) { with (_mockScope_) {\n' + body + '\n} })');
    moduleFactoryCache[normPath] = { tag: tag, factory: factory };
    return factory;
}

function loadModule(modulePath, requireFn, mocks) {
    var code = file_read(modulePath);
    if (!code || !code.trim()) {
        throw new Error('loadModule: cannot read file: ' + modulePath);
    }

    var factory = compiledModuleFactory_(modulePath, code);
    var _testModule_ = { exports: {} };
    var _testRequire_ = requireFn || function(id) {
        throw new Error('loadModule: require("' + id + '") not provided for ' + modulePath);
    };

    factory(_testModule_, _testModule_.exports, _testRequire_, _mockScopeFor_(mocks));

    return _testModule_.exports;
}

// Pure common modules loaded for real when a test's mock map omits them.
var REAL_COMMON_MODULES = {
    branchSetup: 'js/common/branchSetup.js',
    // gh-1503: preCliDevelopmentSetup now requires the developmentMode knob directly
    // (the adaptive dispatcher resolves modes through it) — pure module, same class
    // as branchSetup below.
    developmentMode: 'js/common/developmentMode.js',
    // gh-1636 rework: the repo-head attribution predicates (autopilot enroll
    // core + githubSource sameRepo guard consume it; keep in sync with
    // testRunner.js's map — the node harness is what CI runs).
    headRepo: 'js/common/headRepo.js',
    jiraWikiToMarkdown: 'js/common/jiraWikiToMarkdown.js',
    // gh-1406: mergeGate now loads the marker grammar (js/common/reviewPoolMarkers.js);
    // suites shim mergeGate's siblings but need the real marker module. The
    // chain is pure end-to-end: reviewPoolMarkers → reviewVerdicts → machineAuthor.
    reviewPoolMarkers: 'js/common/reviewPoolMarkers.js',
    // gh-1406 CRAP-split: the pool schema (tiers/rounds/tuning/skill files)
    // lives in reviewPoolSchema.js; reviewPolicy.js and reviewPool.js load it
    // internally, so suites shim them but still need the real schema module.
    reviewPoolSchema: 'js/common/reviewPoolSchema.js',
    reviewVerdicts: 'js/common/reviewVerdicts.js',
    machineAuthor: 'js/common/machineAuthor.js',
    // gh-1471: the reviewer-pool execution chain (pure end-to-end) — the
    // post action and the pre-cli dispatcher require it; suites shim the
    // collaborators and resolve these for real (same map as testRunner.js).
    // fa #224 probe layer (pure module): smAgent/githubSource/tickOrchestrator/
    // validationCheckSync suites load it for real (pr #1514 review round 1 —
    // the mapping was testRunner.js-only, so the node mirror failed ~725
    // tests with 'module not found: ../common/probeCache.js').
    probeCache: 'js/common/probeCache.js',
    // gh-1632 owner review finding 6: the merge-train settlement split —
    // mergeTrain re-exports it, so suites shimming mergeTrain resolve the
    // sibling for real (pure chain: naming/guestTransplant/checkRunStamp/mcpParse).
    mergeTrainSetlement: 'js/sm/mergeTrainSetlement.js',
    mergeTrainNaming: 'js/sm/mergeTrainNaming.js',
    mergeTrain: 'js/sm/mergeTrain.js',
    // post-merge (gh-1632): guestTransplant + its trustedActors sibling are
    // pure (machineAuthor/reviewVerdicts chain) — the settlement split needs
    // them resolvable from the empty fallback map.
    guestTransplant: 'js/common/guestTransplant.js',
    trustedActors: 'js/common/trustedActors.js',
    // checkRunStamp (shellQuote source) — pure; its one require is token_usage.
    checkRunStamp: 'js/common/checkRunStamp.js',
    mcpParse: 'js/common/mcpParse.js',
    token_usage: 'js/factory/token_usage.js',
    reviewPolicy: 'js/common/reviewPolicy.js',
    findingRegistry: 'js/common/findingRegistry.js',
    reviewSpecClaims: 'js/common/reviewSpecClaims.js',
    reviewFilter: 'js/common/reviewFilter.js',
    reviewPool: 'js/common/reviewPool.js',
    reviewPoolMerge: 'js/common/reviewPoolMerge.js',
    reviewPoolInJob: 'js/common/reviewPoolInJob.js',
    reviewPoolCandidates: 'js/common/reviewPoolCandidates.js',
    reviewPoolAggregate: 'js/common/reviewPoolAggregate.js',
    reviewPoolLegSetup: 'js/common/reviewPoolLegSetup.js',
    reviewPoolPost: 'js/common/reviewPoolPost.js',
    reworkBasePreservation: 'js/common/reworkBasePreservation.js',
    // gh-1585: nakedPrReconcile hoisted a sibling require on reworkLoopGuard
    // (the lap-record read for the rework-arm evidence gate). The chain is
    // pure end-to-end: reworkLoopGuard → machineAuthor + reviewVerdicts —
    // both already resolved for real here. Mirror of the testRunner.js
    // mapping (same failure class as pr #1514's probeCache: a testRunner.js
    // -only entry left the node mirror with ~1300 'module not found' reds).
    reworkLoopGuard: 'js/common/reworkLoopGuard.js',
    // gh-1588 defender v2: tokenBurnReaction hoisted a sibling require on
    // tokenBurnFixability (the two-class classifier, extracted for the
    // module-size ratchet). Pure chain — mirror of the testRunner.js entry
    // (same failure class the comment above warns about).
    tokenBurnFixability: 'js/common/tokenBurnFixability.js',
    // gh-1615 reporter split: tokenUsageNopRows (the no-op zero-token row
    // projection, extracted for the module-size ratchet) — mirror of the
    // testRunner.js entry. Pure chain — no requires. (tokenUsageAnchor is
    // mapped per-suite: its teammateEventDedup chain needs the legRunVocab
    // shim the empty-map fallback here cannot provide.)
    tokenUsageNopRows: 'js/common/tokenUsageNopRows.js',
    gitlabTracker: 'js/common/gitlabTracker.js',
    adoRevisionRetry: 'js/common/adoRevisionRetry.js',
    runAgentPath: 'js/common/runAgentPath.js',
    prContextFiles: 'js/common/prContextFiles.js',
    // gh-1540: the review in-progress carrier helpers (stamp/clear + the
    // pure PR→linked-issue parse) — pure end-to-end: reviewCarrier → config
    // (static label constants, no requires); suites resolve it for real.
    reviewCarrier: 'js/common/reviewCarrier.js',
    config: 'js/config.js',
    wipSquash: 'js/common/wipSquash.js',
    ciClassification: 'js/common/ciClassification.js',
    ciCrapViolations: 'js/common/ciCrapViolations.js',
    // ci-analyst dedup: customParams/dryRun primitives shared by the context
    // pre-action and the issue-filing post action — pure module (the realm's
    // injected `customParams` global rides in as a parameter), loaded for real.
    ciAnalystParams: 'js/common/ciAnalystParams.js',
    // gh-1493: the terminal-signal delivery helpers are pure (no requires);
    // suites shim developBugAndCreatePR's siblings but resolve these for real.
    terminalDelivery: 'js/common/terminalDelivery.js',
    // stage-0 dev-leg response contract: pure PR-body-source gate required by
    // BOTH dev post-actions; suites resolve it for real (integration suites
    // shim it explicitly when they pin the enforce/shadow behavior).
    legResponseContract: 'js/common/legResponseContract.js',
    gitStaging: 'js/common/gitStaging.js',
    agentMemorySync: 'js/common/agentMemorySync.js',
    memoryNoteScanner: 'js/common/memoryNoteScanner.js',
    memoryBranchSync: 'js/sm/memoryBranchSync.js'
};

function makeRequire(moduleMap) {
    return function(id) {
        if (moduleMap[id]) return withModuleCompat(moduleMap[id]);

        var base = id;
        var slash = id.lastIndexOf('/');
        if (slash !== -1) base = id.substring(slash + 1);
        var noExt = base.replace(/\.js$/, '');

        if (moduleMap[base]) return withModuleCompat(moduleMap[base]);
        if (moduleMap[noExt]) return withModuleCompat(moduleMap[noExt]);
        if (moduleMap['./' + base]) return withModuleCompat(moduleMap['./' + base]);

        if (REAL_COMMON_MODULES[noExt]) return loadModule(REAL_COMMON_MODULES[noExt], makeRequire({}));
        throw new Error('makeRequire: module not found: ' + id);
    };
}

/**
 * gh-1244 compat: production modules build their lazy tracker holder from
 * trackersModule.createTrackerHolder() at load time and delegate their
 * token-usage summary to tokenUsageComment.postTokenUsageSafely(). Mocks
 * written before gh-1244 provide only createTracker / postTokenUsageComments;
 * extend them with the canonical semantics so every mock keeps matching the
 * real js/common/trackers.js and js/common/tokenUsageComment.js contracts.
 */
function withModuleCompat(mock) {
    return withTokenUsageCompat(withTrackerHolderCompat(mock));
}

/**
 * tokenUsageComment mock compat (gh-1244): the canonical best-effort wrapper
 * (js/common/tokenUsageComment.js postTokenUsageSafely) — initiator from
 * params/override, customParams from customParamsOf, tracker/config override,
 * failures swallowed with a warning.
 */
function withTokenUsageCompat(mock) {
    if (mock && typeof mock === 'object' && typeof mock.postTokenUsageComments === 'function' &&
        typeof mock.postTokenUsageSafely !== 'function') {
        mock.postTokenUsageSafely = makeTokenUsageSafely(mock);
    }
    return mock;
}

// The best-effort wrapper itself: failures are swallowed with a warning so a
// provider error never fails the calling action (pure option shape above).
function makeTokenUsageSafely(mock) {
    return function (ticketKey, params, overrides) {
        try {
            var options = {
                initiator: (overrides && overrides.initiator) || (params && params.initiator),
                customParams: tokenUsageCustomParamsOf(mock, params)
            };
            mock.postTokenUsageComments(ticketKey, tokenUsageSafelyOverrides(options, overrides));
        } catch (e) {
            console.warn('Failed to post token usage comments:', e);
        }
    };
}

// customParamsOf(params) when the mock provides it, {} otherwise — mirrors
// the real module's customParamsOf(params) for callers without action params.
function tokenUsageCustomParamsOf(mock, params) {
    return typeof mock.customParamsOf === 'function' ? mock.customParamsOf(params) : {};
}

// tracker/config overrides win over the params-derived options (pure).
function tokenUsageSafelyOverrides(options, overrides) {
    if (!overrides) return options;
    if (overrides.tracker) options.tracker = overrides.tracker;
    if (overrides.config) options.config = overrides.config;
    return options;
}

/**
 * gh-1244 compat: production modules build their lazy tracker holder from
 * trackersModule.createTrackerHolder() at load time. Trackers-module mocks
 * written before gh-1244 provide only createTracker; extend them with the
 * canonical holder semantics (lazy create via the mock's own createTracker,
 * cached instance, reset on re-init) so every mock keeps matching the real
 * js/common/trackers.js contract.
 */
function withTrackerHolderCompat(mock) {
    if (mock && typeof mock === 'object' && typeof mock.createTracker === 'function' &&
        typeof mock.createTrackerHolder !== 'function') {
        mock.createTrackerHolder = function () {
            var ctx = { config: null, customParams: {} };
            var inst = null;
            return {
                initTracker: function (config, customParams) {
                    ctx = { config: config || null, customParams: customParams || {} };
                    inst = null;
                },
                getTracker: function () {
                    if (!inst) inst = mock.createTracker(ctx.config, ctx.customParams);
                    return inst;
                }
            };
        };
    }
    return mock;
}

/**
 * The throwing './trackers.js' fallback mock shared by suites that load
 * contentOutput-backed modules (gh-824 rework) — must match testRunner.js.
 */
function trackersMock() {
    return { createTracker: function () { throw new Error('contentOutput tracker fallback not expected in this test'); } };
}

// Expose globals used by test files and modules
global.test = test;
global.suite = suite;
global.assert = assert;
global.loadModule = loadModule;
global.makeRequire = makeRequire;
global.trackersMock = trackersMock;
global.file_read = file_read;
global.file_list = file_list;
// Host-bridge parity: file_exists returns {exists: bool} (same 'agents/' fallback as file_read).
global.file_exists = function(args) {
    var p = args && args.path ? args.path : args;
    return { exists: resolveExisting(p, function() { return true; }) !== null };
};

// cli_*: real command execution in the pack root, like the dmtools runner (tests mock it via loadModule
// when they need to). Returns stdout (stderr merged on failure), '' for a failed command.
global.cli_execute_command = function(args) {
    var cmd = args && args.command ? args.command : args;
    try {
        return require('child_process').execSync(String(cmd), { cwd: PACK_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
        return String((e.stdout || '') + (e.stderr || ''));
    }
};

// Network guard, same contract as installNetworkGuard_ in testRunner.js: an unmocked network-backed
// integration tool throws a recognisable error instead of a ReferenceError / a real request.
// The GraalJS guard is prefix-driven (every github_*/jira_*/... global), this one is a fixed
// list — keep it in parity with the primitives the production bridge modules typeof-guard
// (mergeBackstop/mergeGate/mergeVerdictGate: the full review-threads family below). A name
// missing here makes the identifiers resolve undefined under THIS harness only (typeof
// 'undefined' vs the GraalJS thrower's 'function') and breaks suites like test_mergeGate's
// githubBridgeIo superview test (the gh-1417 crap-job red).
['github_list_prs', 'github_get_pr', 'github_add_pr_comment', 'confluence_content_by_id',
 'confluence_content_by_title', 'jira_get_ticket', 'jira_post_comment', 'jira_search_by_jql',
 'ado_get_work_item', 'ado_add_work_item_comment', 'tracker_get_ticket', 'tracker_post_comment',
 // the review-threads family the merge modules guard (mergeBackstop.githubBridgeIo
 // + mergeGate.githubBridgeIo + mergeVerdictGate.githubBridgeIo):
 'github_get_pr_review_threads', 'github_get_pr_comments', 'github_create_comment',
 'github_resolve_pr_thread', 'github_reply_to_pr_thread', 'github_search_issues',
 'github_create_issue'
].forEach(function(name) {
    global[name] = function() {
        throw new Error('unit-test network guard: ' + name + '() is not mocked — unit tests must not call real services');
    };
});

global.java = { lang: { System: { getenv: function() { return null; } } } };

// Pre-load base modules exactly like GraalJS testRunner does.
var configModule = loadModule('agents/js/config.js');
// scm.js does a bare `require('./machineNotice.js')` — a raw node require
// resolves against js/unit-tests/ and cannot find it. Mirror testRunner.js:
// inject machineNotice through makeRequire.
var machineNoticeModule = loadModule('agents/js/common/machineNotice.js');
var reviewThreadInventoryModule = loadModule('agents/js/common/reviewThreadInventory.js',
    makeRequire({ './machineNotice.js': machineNoticeModule }));
var scmModule = scmReal();
var configLoaderModule = loadModule(
    'agents/js/configLoader.js',
    makeRequire({
        './config.js': configModule,
        'config': configModule,
        './common/scm.js': scmModule,
        'scm': scmModule
    })
);

global.configModule = configModule;
global.configLoaderModule = configLoaderModule;
// ── Mirrored testRunner.js helpers (node mirror parity) ──────────────────────
// testRunner.js (the GraalJS harness) exposes these as suite globals; several
// suites (recover*/check* families) call makeDefaultConfigLoaderMock directly.
// Mirror them here so those suites run under the degraded node harness too.

function makeDefaultJiraConfig() {
    return {
        issueTypes: Object.assign({}, configModule.ISSUE_TYPES),
        statuses: Object.assign({}, configModule.STATUSES)
    };
}

function makeDefaultConfigLoaderMock(extraConfig) {
    // gh-1230 CRAP: the loader body is a named declaration so the mock factory
    // and the loader are measured as separate small functions. The extra-config
    // merge helpers keep every function a small one (gh-1346 ratchet).
    function mergeInto(target, src) {
        for (var k in src) {
            if (src.hasOwnProperty(k)) target[k] = src[k];
        }
    }

    function applyExtraJira(jira, cfgJira) {
        if (cfgJira.issueTypes) mergeInto(jira.issueTypes, cfgJira.issueTypes);
        if (cfgJira.statuses) mergeInto(jira.statuses, cfgJira.statuses);
    }

    function applyExtraConfig(result, cfg) {
        if (cfg.machineAuthor) result.machineAuthor = cfg.machineAuthor;
        if (cfg.repository) result.repository = cfg.repository;
        if (cfg.jobParamPatches) result.jobParamPatches = cfg.jobParamPatches;
        if (cfg.jira) applyExtraJira(result.jira, cfg.jira);
    }

    function loadProjectConfig(params) {
        var result = {
            jira: makeDefaultJiraConfig()
        };
        applyExtraConfig(result, extraConfig || {});
        return result;
    }
    return {
        loadProjectConfig: loadProjectConfig,
        // agents#855: scripts now resolve {jiraProject}/{status.*} through the loader; delegate to the real
        // implementation so mocks of the loader keep behaving like it for query building.
        interpolateJql: function(jql, config, trackerProvider) {
            return configLoaderModule.interpolateJql(jql, config, trackerProvider);
        }
    };
}

global.makeDefaultJiraConfig = makeDefaultJiraConfig;
global.makeDefaultConfigLoaderMock = makeDefaultConfigLoaderMock;

// ── gh-1248 shared real-module loaders (mirror of testRunner.js) ─────────────
// The dedup extraction gave the runtime modules new leaf deps; every suite
// that loads the REAL module maps the same closure through these helpers so
// the makeRequire maps never drift.

function machineAuthorReal() {
    return loadModule('agents/js/common/machineAuthor.js');
}

function loseJsonReal() {
    return loadModule('agents/js/common/loseJson.js');
}

function legRunVocabReal() {
    return loadModule('agents/js/common/legRunVocab.js');
}

function publishParamsReal() {
    return loadModule('agents/js/factory/publishParams.js');
}

function reviewVerdictsReal() {
    return loadModule('agents/js/common/reviewVerdicts.js',
        makeRequire({ './machineAuthor.js': machineAuthorReal() }));
}

function githubReviewFetchReal(mocks) {
    var machineNotice = loadModule('agents/js/common/machineNotice.js');
    return loadModule('agents/js/common/githubReviewFetch.js',
        makeRequire({ './machineNotice.js': machineNotice,
                      './reviewThreadInventory.js': loadModule('agents/js/common/reviewThreadInventory.js',
                          makeRequire({ './machineNotice.js': machineNotice })) }),
        mocks || {});
}

function pullRequestReal() {
    return loadModule('agents/js/common/pullRequest.js',
        makeRequire({ './mergeState.js': loadModule('agents/js/common/mergeState.js') }));
}

// The real js/common/scm.js with its full gh-1248 dep closure mapped.
function scmReal(mocks) {
    return loadModule('agents/js/common/scm.js',
        makeRequire({
            './reviewThreadInventory.js': loadModule('agents/js/common/reviewThreadInventory.js',
                makeRequire({ './machineNotice.js': loadModule('agents/js/common/machineNotice.js') })),
            './githubReviewFetch.js': githubReviewFetchReal(mocks),
            './pullRequest.js': pullRequestReal(),
            './loseJson.js': loseJsonReal()
        }), mocks);
}

global.machineAuthorReal = machineAuthorReal;

global.loseJsonReal = loseJsonReal;
global.legRunVocabReal = legRunVocabReal;
global.publishParamsReal = publishParamsReal;
global.reviewVerdictsReal = reviewVerdictsReal;
global.githubReviewFetchReal = githubReviewFetchReal;
global.pullRequestReal = pullRequestReal;
global.scmReal = scmReal;

function runTestFile(filePath) {
    console.log('\n📂 ' + filePath);
    try {
        (function() { eval(file_read(filePath)); })();
    } catch (e) {
        _results_.failed++;
        console.log('  ❌ Error in test file: ' + (e.message || e));
    }
}

function printSummary() {
    console.log('\n═══════════════════════════════════════════');
    var status = _results_.failed === 0 ? '✅ PASS' : '❌ FAIL';
    console.log('  ' + status + '  —  ' + _results_.passed + ' passed, ' + _results_.failed + ' failed');
    if (_results_.errors.length === 0) return;
    console.log('\n  Failed:');
    _results_.errors.forEach(function(err) {
        console.log('    ❌ ' + err.name);
        console.log('       ' + err.error);
    });
}

function main() {
    console.log('═══════════════════════════════════════════');
    console.log('  DMTools Agent Unit Tests (Node harness)');
    console.log('═══════════════════════════════════════════');
    process.argv.slice(2).forEach(runTestFile);
    printSummary();
    process.exit(_results_.failed === 0 ? 0 : 1);
}

main();
