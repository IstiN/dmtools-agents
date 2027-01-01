/**
 * DMTools Agent Unit Test Runner
 *
 * Runs unit tests for agent JS scripts in GraalJS environment.
 * Provides: test(), suite(), assert, loadModule(), makeRequire(), trackersMock()
 *
 * Usage:
 *   dmtools run js/unit-tests/run_all.json
 *   dmtools run js/unit-tests/run_configLoader.json
 *   dmtools run js/unit-tests/run_smAgent.json
 */

// ── Global state ─────────────────────────────────────────────────────────────

var _results_ = { passed: 0, failed: 0, errors: [] };
var _currentSuite_ = 'default';

// Provide a stub java global for tests that mock java.lang.System.getenv.
// In a real GraalJS environment java is already present; we never overwrite it.
if (typeof java === 'undefined') {
    var _javaStub_ = { lang: { System: { getenv: function() { return null; } } } };
    if (typeof globalThis !== 'undefined') {
        globalThis.java = _javaStub_;
    } else if (typeof this !== 'undefined') {
        this.java = _javaStub_;
    }
}

// ── Network guard ────────────────────────────────────────────────────────────
// Unit tests must never reach a real service. Several tests fall through to the
// REAL host tool (github_*, confluence_* ...) when they do not mock it, which issued
// ~100 real api.github.com / atlassian.net requests per run (each a 401 after a
// round-trip, ~40 s locally, flaky offline, and a rate-limit risk with a real token).
// Replace every network-backed integration tool with one that throws — the same
// failure mode the tests already tolerate from a 401 — while file_*, cli_*, kb_* and
// mermaid_* stay real. Tests that mock a tool through loadModule() shadow it locally
// and are unaffected.
var NETWORK_TOOL_PREFIXES_ = [
    'github', 'gitlab', 'bitbucket', 'jira', 'xray', 'confluence', 'ado', 'rally',
    'figma', 'teams', 'sharepoint', 'bitrise', 'jenkins', 'testrail', 'tracker',
    'source', 'gemini', 'openai', 'anthropic', 'bedrock', 'dial', 'ollama', 'vertex'
];

function installNetworkGuard_() {
    var g = (typeof globalThis !== 'undefined') ? globalThis : this;
    var guarded = 0;
    Object.getOwnPropertyNames(g).forEach(function(name) {
        var m = /^([a-z0-9]+)_/.exec(name);
        if (!m || NETWORK_TOOL_PREFIXES_.indexOf(m[1]) === -1) return;
        if (typeof g[name] !== 'function') return;
        try {
            g[name] = function() {
                throw new Error('unit-test network guard: ' + name + '() is not mocked — ' +
                    'unit tests must not call real services');
            };
            guarded++;
        } catch (e) { /* non-writable binding — leave as is */ }
    });
    return guarded;
}

// Pre-loaded base modules available to all test files as globals
var configModule = null;
var configLoaderModule = null;

// ── Test API (globals usable in test files) ──────────────────────────────────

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

// ── Assert library ────────────────────────────────────────────────────────────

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

// ── Module loader ─────────────────────────────────────────────────────────────

/**
 * Load a JS file as a CommonJS module with optional dependency injection.
 *
 * @param {string}   path       - file path passed to file_read
 * @param {Function} requireFn  - custom require shim (use makeRequire)
 * @param {Object}   mocks      - global names → replacement values
 *                                (e.g. { file_read: fn, jira_search_by_jql: fn })
 *                                These are injected as local vars that shadow globals.
 * @returns {Object} module.exports
 */
var _moduleFactoryCache_ = {};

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

// Compiled factories are cached per (normalized path, sorted mock-name set) with a
// lightweight code fingerprint (never retaining raw multi-hundred-KB source strings).
function compiledModuleFactory_(modulePath, code, keys) {
    var sorted = keys.slice().sort();
    var normPath = String(modulePath).replace(/^\.\//, '').replace(/^agents\//, '');
    var sig = normPath + '|' + sorted.join(',');
    var tag = _codeFingerprint_(code);
    var cached = _moduleFactoryCache_[sig];
    if (cached && cached.tag === tag) return cached.factory;
    var preamble = sorted.indexOf('__dirname') === -1 ? 'var __dirname = undefined;\n' : '';
    for (var i = 0; i < sorted.length; i++) {
        preamble += 'var ' + sorted[i] + ' = _testMocks_["' + sorted[i] + '"];\n';
    }
    var factory = eval('(function(module, exports, require, _testMocks_) {\n' + preamble + code + '\n})');
    _moduleFactoryCache_[sig] = { tag: tag, factory: factory };
    return factory;
}

function loadModule(path, requireFn, mocks) {
    var code = file_read({ path: path });
    if (!code || !code.trim()) {
        throw new Error('loadModule: cannot read file: ' + path);
    }

    var _testMocks_ = mocks || {};
    var factory = compiledModuleFactory_(path, code, Object.keys(_testMocks_));

    var _testModule_ = { exports: {} };
    var _testRequire_ = requireFn || function(id) {
        throw new Error('loadModule: require("' + id + '") not provided for ' + path);
    };

    factory(_testModule_, _testModule_.exports, _testRequire_, _testMocks_);

    return _testModule_.exports;
}

/**
 * Build a require() shim from a module map.
 * Matches on exact id, basename, or ./basename.js patterns.
 */
// Pure common modules loaded for real when a test's mock map omits them.
var REAL_COMMON_MODULES = {
    branchSetup: 'js/common/branchSetup.js',
    // gh-1503: preCliDevelopmentSetup now requires the developmentMode knob directly
    // (the adaptive dispatcher resolves modes through it) — pure module, same class
    // as branchSetup below.
    developmentMode: 'js/common/developmentMode.js',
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
    // fa #224: the SM tick's live-probe layer (phantom-probe + run-jobs
    // poll scans) — pure module; suites shim the collaborators and
    // resolve this one for real.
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
    // gh-1471: the reviewer-pool execution chain (pure end-to-end) — the
    // post action and the pre-cli dispatcher require it; suites shim the
    // collaborators and resolve these for real.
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
    // both already resolved for real here.
    reworkLoopGuard: 'js/common/reworkLoopGuard.js',
    // gh-1588 defender v2: tokenBurnReaction hoisted a sibling require on
    // tokenBurnFixability (the two-class classifier, extracted for the
    // module-size ratchet). The chain is pure: tokenBurnFixability has no
    // requires of its own — suites resolve it for real.
    tokenBurnFixability: 'js/common/tokenBurnFixability.js',
    // gh-1615 reporter split: aiTeammateTokenUsageReporter hoisted a sibling
    // require on tokenUsageNopRows (the no-op zero-token row projection,
    // extracted for the module-size ratchet). Pure chain — no requires of
    // its own. (tokenUsageAnchor is mapped per-suite instead: it requires
    // teammateEventDedup, which itself needs the legRunVocab shim — the
    // empty-map fallback here could never resolve that chain.)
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
    agentMemorySync: 'js/common/agentMemorySync.js',
    memoryBranchSync: 'js/sm/memoryBranchSync.js'
};

function makeRequire(moduleMap) {
    return function(id) {
        if (moduleMap[id]) return withModuleCompat(moduleMap[id]);

        // Match by basename (e.g. './config.js' → 'config.js' → 'config')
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
 * contentOutput-backed modules (gh-824 rework): contentOutput's tracker
 * fallback must never fire in those tests, and this one place owns the
 * contract — a change to the fallback shape turns
 * test_unitTestMocks.js red instead of six suites drifting apart.
 */
function trackersMock() {
    return { createTracker: function () { throw new Error('contentOutput tracker fallback not expected in this test'); } };
}

/**
 * Default jira section for configLoader mocks — mirrors config.js STATUSES/ISSUE_TYPES.
 * Returns shallow copies so per-test overrides never mutate the shared config module.
 */
function makeDefaultJiraConfig() {
    return {
        issueTypes: Object.assign({}, configModule.ISSUE_TYPES),
        statuses: Object.assign({}, configModule.STATUSES)
    };
}

/**
 * configLoader mock that returns default jira statuses/issue types plus optional overrides.
 */
function makeDefaultConfigLoaderMock(extraConfig) {
    return {
        loadProjectConfig: function(params) {
            var cfg = extraConfig || {};
            var result = {
                jira: makeDefaultJiraConfig()
            };
            if (cfg.machineAuthor) {
                result.machineAuthor = cfg.machineAuthor;
            }
            if (cfg.repository) {
                result.repository = cfg.repository;
            }
            if (cfg.jobParamPatches) {
                result.jobParamPatches = cfg.jobParamPatches;
            }
            if (cfg.jira) {
                if (cfg.jira.issueTypes) {
                    for (var it in cfg.jira.issueTypes) {
                        if (cfg.jira.issueTypes.hasOwnProperty(it)) {
                            result.jira.issueTypes[it] = cfg.jira.issueTypes[it];
                        }
                    }
                }
                if (cfg.jira.statuses) {
                    for (var st in cfg.jira.statuses) {
                        if (cfg.jira.statuses.hasOwnProperty(st)) {
                            result.jira.statuses[st] = cfg.jira.statuses[st];
                        }
                    }
                }
            }
            return result;
        },
        // agents#855: scripts now resolve {jiraProject}/{status.*} through the loader; delegate to the real
        // implementation so mocks of the loader keep behaving like it for query building.
        interpolateJql: function(jql, config, trackerProvider) {
            return configLoaderModule.interpolateJql(jql, config, trackerProvider);
        }
    };
}

// ── gh-1248 shared real-module loaders ───────────────────────────────────────
// The dedup extraction gave the runtime modules new leaf deps; every suite
// that loads the REAL module maps the same closure through these helpers so
// the makeRequire maps never drift (same contract as trackersMock above).

function machineAuthorReal() {
    return loadModule('js/common/machineAuthor.js');
}

function loseJsonReal() {
    return loadModule('js/common/loseJson.js');
}

function legRunVocabReal() {
    return loadModule('js/common/legRunVocab.js');
}

function publishParamsReal() {
    return loadModule('js/factory/publishParams.js');
}

function reviewVerdictsReal() {
    return loadModule('js/common/reviewVerdicts.js',
        makeRequire({ './machineAuthor.js': machineAuthorReal() }));
}

function githubReviewFetchReal() {
    var machineNoticeModule = loadModule('js/common/machineNotice.js');
    return loadModule('js/common/githubReviewFetch.js',
        makeRequire({ './machineNotice.js': machineNoticeModule,
                      './reviewThreadInventory.js': loadModule('js/common/reviewThreadInventory.js',
                          makeRequire({ './machineNotice.js': machineNoticeModule })) }));
}

function pullRequestReal() {
    return loadModule('js/common/pullRequest.js',
        makeRequire({ './mergeState.js': loadModule('js/common/mergeState.js') }));
}

// The real js/common/scm.js with its full gh-1248 dep closure mapped.
function scmReal(mocks) {
    return loadModule('js/common/scm.js',
        makeRequire({
            './reviewThreadInventory.js': loadModule('js/common/reviewThreadInventory.js',
                makeRequire({ './machineNotice.js': loadModule('js/common/machineNotice.js') })),
            './githubReviewFetch.js': githubReviewFetchReal(mocks),
            './pullRequest.js': pullRequestReal(),
            './loseJson.js': loseJsonReal()
        }), mocks);
}

// ── Main action ───────────────────────────────────────────────────────────────

function action(params) {
    var p = params.jobParams || params;
    var testFiles = p.testFiles || [];

    console.log('═══════════════════════════════════════════');
    console.log('  DMTools Agent Unit Tests');
    console.log('═══════════════════════════════════════════');

    console.log('  Network guard: ' + installNetworkGuard_() + ' integration tools stubbed');

    // Pre-load base modules once — test files use these as globals
    try {
        configModule = loadModule('js/config.js');
        var machineNoticeModule = loadModule('js/common/machineNotice.js');
        var reviewThreadInventoryModule = loadModule('js/common/reviewThreadInventory.js',
            makeRequire({ './machineNotice.js': machineNoticeModule }));
        var scmModule = scmReal();
        var remoteProjectConfigModule = loadModule('js/common/remoteProjectConfig.js');
        configLoaderModule = loadModule(
            'js/configLoader.js',
            makeRequire({
                './config.js': configModule, 'config': configModule,
                './common/scm.js': scmModule, 'scm': scmModule,
                './common/remoteProjectConfig.js': remoteProjectConfigModule
            })
        );
        console.log('  Base modules loaded ✓');
    } catch (e) {
        console.log('  ❌ Failed to load base modules: ' + (e.message || e));
        return { success: false };
    }

    // Run each test file
    for (var i = 0; i < testFiles.length; i++) {
        var filePath = testFiles[i];
        console.log('\n📂 ' + filePath);
        try {
            var testCode = file_read({ path: filePath });
            if (!testCode || !testCode.trim()) {
                console.log('  ⚠️  File not found or empty');
                continue;
            }
            eval(testCode);
        } catch (e) {
            _results_.failed++;
            console.log('  ❌ Error in test file: ' + (e.message || e));
        }
    }

    // Summary
    console.log('\n═══════════════════════════════════════════');
    var status = _results_.failed === 0 ? '✅ PASS' : '❌ FAIL';
    console.log('  ' + status + '  —  ' + _results_.passed + ' passed, ' + _results_.failed + ' failed');
    if (_results_.errors.length > 0) {
        console.log('\n  Failed:');
        for (var j = 0; j < _results_.errors.length; j++) {
            console.log('    ❌ ' + _results_.errors[j].name);
            console.log('       ' + _results_.errors[j].error);
        }
    }
    console.log('═══════════════════════════════════════════');

    return {
        success: _results_.failed === 0,
        passed: _results_.passed,
        failed: _results_.failed
    };
}

if (typeof module !== 'undefined') {
    module.exports = { action: action };
}

// gh-1248: shared real-dependency loaders for modules that gained module-scope
// requires in the dedup. Top-level vars (GraalJS shares them with the suites,
// same as test/suite/assert above).
var machineAuthorReal = function () {
    return loadModule('js/common/machineAuthor.js', makeRequire({}), {});
};
var reviewVerdictsReal = function () {
    return loadModule('js/common/reviewVerdicts.js',
        makeRequire({ './machineAuthor.js': machineAuthorReal() }), {});
};
var legRunVocabReal = function () {
    return loadModule('js/common/legRunVocab.js', makeRequire({}), {});
};
var loseJsonReal = function () {
    return loadModule('js/common/loseJson.js', makeRequire({}), {});
};
var publishParamsReal = function () {
    return loadModule('js/factory/publishParams.js', makeRequire({}), {});
};
var pullRequestReal = function () {
    return loadModule('js/common/pullRequest.js',
        makeRequire({ './mergeState.js': loadModule('js/common/mergeState.js', makeRequire({}), {}) }), {});
};
var githubReviewFetchReal = function (mocks) {
    var machineNotice = loadModule('js/common/machineNotice.js', makeRequire({}), {});
    return loadModule('js/common/githubReviewFetch.js',
        makeRequire({ './machineNotice.js': machineNotice,
                      './reviewThreadInventory.js': loadModule('js/common/reviewThreadInventory.js',
                          makeRequire({ './machineNotice.js': machineNotice }), {}) }), mocks || {});
};
var scmReal = function (mocks) {
    return loadModule('js/common/scm.js',
        makeRequire({
            './reviewThreadInventory.js': loadModule('js/common/reviewThreadInventory.js',
                makeRequire({ './machineNotice.js': loadModule('js/common/machineNotice.js', makeRequire({}), {}) }), {}),
            './githubReviewFetch.js': githubReviewFetchReal(mocks),
            './pullRequest.js': pullRequestReal(),
            './loseJson.js': loseJsonReal()
        }), mocks);
};
