/**
 * Shared mergeBot test loader — builds js/sm/mergeBot.js with its full
 * require closure (backstop → verdict gate → merge gate → note) against a
 * caller-supplied bridge-mock bag (the backstopBridgeMocks shape).
 * Extracted from test_mergeBot.js's builder chain so the gh-1632 isolation
 * suite loads mergeBot WITHOUT duplicating the 6-helper closure inline.
 */
/* global loadModule, makeRequire */

function machineAuthorMod() {
    return loadModule('js/common/machineAuthor.js', makeRequire({}), {});
}
function bsReviewVerdicts() {
    return loadModule('js/common/reviewVerdicts.js', makeRequire({ './machineAuthor.js': machineAuthorMod() }), {});
}
function bsFindingRegistry() {
    return loadModule('js/common/findingRegistry.js', makeRequire({
        './reviewVerdicts.js': bsReviewVerdicts()
    }), {});
}
function bsLedgerCore() {
    return loadModule('js/common/ledgerCore.js', makeRequire({}), {});
}
function bsReviewDebtLedger() {
    return loadModule('js/common/reviewDebtLedger.js', makeRequire({
        './reviewVerdicts.js': bsReviewVerdicts(),
        './findingRegistry.js': bsFindingRegistry(),
        './ledgerCore.js': bsLedgerCore()
    }), {});
}
function bsReviewPolicy() {
    return loadModule('js/common/reviewPolicy.js', makeRequire({
        './reviewVerdicts.js': bsReviewVerdicts()
    }), {});
}
function bsReviewDispositions() {
    return loadModule('js/common/reviewDispositions.js', makeRequire({
        './reviewVerdicts.js': bsReviewVerdicts(),
        './reviewPolicy.js': bsReviewPolicy()
    }), {});
}
function bsThreadInventory() {
    return loadModule('js/common/reviewThreadInventory.js', makeRequire({
        './machineNotice.js': loadModule('js/common/machineNotice.js', makeRequire({}), {})
    }), {});
}

/**
 * @param {Object} m - bridge mocks bag (github_* functions); missing names
 *   map to undefined (capability miss) exactly like test_mergeBot's fixture.
 */
function mergeBackstopFor(m) {
    var bridge = m || {};
    return loadModule('js/common/mergeBackstop.js', makeRequire({
        './reviewVerdicts.js': bsReviewVerdicts(),
        './machineAuthor.js': machineAuthorMod(),
        './findingRegistry.js': bsFindingRegistry(),
        './reviewDebtLedger.js': bsReviewDebtLedger(),
        './reviewDispositions.js': bsReviewDispositions(),
        './reviewPolicy.js': bsReviewPolicy(),
        './machineAuthor.js': machineAuthorMod(),
        './reviewThreadInventory.js': bsThreadInventory(),
        './mcpParse.js': loadModule('js/common/mcpParse.js', makeRequire({}), {}),
        '../configLoader.js': { loadProjectConfig: function () { return null; } }
    }), {
        github_get_pr_review_threads: bridge.github_get_pr_review_threads,
        github_get_pr_comments: bridge.github_get_pr_comments,
        github_create_comment: bridge.github_create_comment,
        github_search_issues: bridge.github_search_issues,
        github_create_issue: bridge.github_create_issue,
        github_resolve_pr_thread: bridge.github_resolve_pr_thread,
        github_reply_to_pr_thread: bridge.github_reply_to_pr_thread
    });
}

function mergeVerdictGateFor(m, backstop) {
    var bridge = m || {};
    return loadModule('js/common/mergeVerdictGate.js', makeRequire({
        './mcpParse.js': loadModule('js/common/mcpParse.js', makeRequire({}), {}),
        './reviewVerdicts.js': bsReviewVerdicts(),
        './mergeBackstop.js': backstop
    }), {
        github_get_pr_comments: bridge.github_get_pr_comments,
        github_create_comment: bridge.github_create_comment
    });
}

function mergeGateFor(m, backstop) {
    var bridge = m || {};
    var gate = mergeVerdictGateFor(m, backstop);
    return loadModule('js/common/mergeGate.js', makeRequire({
        './mcpParse.js': loadModule('js/common/mcpParse.js', makeRequire({}), {}),
        './reviewVerdicts.js': bsReviewVerdicts(),
        './machineAuthor.js': machineAuthorMod(),
        './machineNotice.js': loadModule('js/common/machineNotice.js', makeRequire({}), {}),
        '../configLoader.js': { loadProjectConfig: function () { return null; } },
        './mergeBackstop.js': backstop,
        './mergeVerdictGate.js': gate
    }), {
        github_get_pr_review_threads: bridge.github_get_pr_review_threads,
        github_get_pr_comments: bridge.github_get_pr_comments,
        github_create_comment: bridge.github_create_comment,
        github_search_issues: bridge.github_search_issues,
        github_create_issue: bridge.github_create_issue,
        github_resolve_pr_thread: bridge.github_resolve_pr_thread,
        github_reply_to_pr_thread: bridge.github_reply_to_pr_thread,
        github_add_labels: bridge.github_add_labels
    });
}

/**
 * Load js/sm/mergeBot.js against the bridge mock bag. `extraRequire` adds
 * module-map overrides (e.g. './mergeTrain.js').
 */
function loadMergeBotWith(m, extraRequire) {
    var bridge = m || {};
    var backstop = mergeBackstopFor(bridge);
    var reqMap = {
        '../common/mergeStateReconcile.js': loadModule('js/common/mergeStateReconcile.js', makeRequire({}), {}),
        '../common/mcpParse.js': loadModule('js/common/mcpParse.js', makeRequire({}), {}),
        '../common/mergeBackstop.js': backstop,
        '../common/mergeVerdictGate.js': mergeVerdictGateFor(bridge, backstop),
        '../common/mergeGate.js': mergeGateFor(bridge, backstop),
        '../common/mergeNote.js': loadModule('js/common/mergeNote.js', makeRequire({
            './mcpParse.js': loadModule('js/common/mcpParse.js', makeRequire({}), {}),
            './reviewVerdicts.js': bsReviewVerdicts(),
            './mergeBackstop.js': backstop,
            './mergeVerdictGate.js': mergeVerdictGateFor(bridge, backstop)
        }), {})
    };
    // gh-1632 owner review finding 4: mergeBot settles a merged TRAIN PR —
    // the real actions module, loaded against the SAME merged mock bag so its
    // githubGlobalsIo() sees the bridge tools.
    Object.keys(extraRequire || {}).forEach(function (k) { reqMap[k] = extraRequire[k]; });
    var baseMocks = loadModule('js/unit-tests/_fixtures/backstopBridgeMocks.js', makeRequire({}, {}), {}).backstopBridgeMocks;
    var all = Object.assign({}, baseMocks, bridge || {});
    reqMap['./mergeTrainActions.js'] = loadModule('js/sm/mergeTrainActions.js', makeRequire({
        './mergeTrain.js': loadModule('js/sm/mergeTrain.js', makeRequire({}), {}),
        './mergeTrainNaming.js': loadModule('js/sm/mergeTrainNaming.js', makeRequire({}), {}),
        '../common/mcpParse.js': loadModule('js/common/mcpParse.js', makeRequire({}), {}),
        '../common/machineAuthor.js': machineAuthorMod(),
        '../common/prTerminalState.js': loadModule('js/common/prTerminalState.js', makeRequire({}), {}),
        '../factory/token_usage.js': loadModule('js/factory/token_usage.js', makeRequire({}), {}),
        '../common/guestTransplant.js': loadModule('js/common/guestTransplant.js', makeRequire({
            './machineAuthor.js': machineAuthorMod(),
            './trustedActors.js': loadModule('js/common/trustedActors.js', makeRequire({
                './machineAuthor.js': machineAuthorMod()
            }), {})
        }), {})
    }), all);
    return loadModule('js/sm/mergeBot.js', makeRequire(reqMap), all);
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        loadMergeBotWith: loadMergeBotWith,
        mergeBackstopFor: mergeBackstopFor
    };
}
