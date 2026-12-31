// builds prVerdictAndSweepActions with its full closure (test-side helper
// for the gh-1632 isolation suite).
function buildVps() {
    var ma = loadModule('js/common/machineAuthor.js', makeRequire({}), {});
    var crs = loadModule('js/common/checkRunStamp.js', makeRequire({
        '../factory/token_usage.js': loadModule('js/factory/token_usage.js', makeRequire({}), {})
    }), {});
    var mt = loadModule('js/sm/mergeTrain.js', makeRequire({
        '../common/guestTransplant.js': loadModule('js/common/guestTransplant.js', makeRequire({ './machineAuthor.js': ma,
            './trustedActors.js': loadModule('js/common/trustedActors.js', makeRequire({ './machineAuthor.js': ma }), {}) }), {}),
    './mergeTrainNaming.js': loadModule('js/sm/mergeTrainNaming.js', makeRequire({}), {}),
        '../common/machineAuthor.js': ma,
        '../common/checkRunStamp.js': crs
    }), {});
    var mc = loadModule('js/common/mcpParse.js', makeRequire({}), {});
    var rv = loadModule('js/sm/redVerdict.js', makeRequire({
        '../common/redConvergence.js': loadModule('js/common/redConvergence.js', makeRequire({}), {}),
        '../common/prTerminalState.js': loadModule('js/common/prTerminalState.js', makeRequire({}), {}),
        './mergeTrain.js': mt
    }), {});
    var vl = loadModule('js/common/validationLiveness.js', makeRequire({}), {});
    var vp = loadModule('js/sm/validationProbes.js', makeRequire({
        '../common/mcpParse.js': mc,
        '../common/probeCache.js': loadModule('js/common/probeCache.js', makeRequire({}), {}),
        '../common/checkRunZombies.js': loadModule('js/common/checkRunZombies.js', makeRequire({}), {}),
        '../common/workflowRuns.js': loadModule('js/common/workflowRuns.js', makeRequire({}), {}),
        '../common/checkRunStamp.js': crs,
        '../common/invisibleRequiredChecks.js': loadModule('js/common/invisibleRequiredChecks.js', makeRequire({}), {}),
        '../common/smProvider.js': loadModule('js/common/smProvider.js', makeRequire({
            '../common/reviewVerdicts.js': loadModule('js/common/reviewVerdicts.js', makeRequire({ './machineAuthor.js': ma }), {}),
            './validationLiveness.js': vl,
            './mergeStateReconcile.js': loadModule('js/common/mergeStateReconcile.js', makeRequire({}), {})
        }), {}),
        './validationLiveness.js': vl,
        './redVerdict.js': rv
    }), {});
    return loadModule('js/sm/prVerdictAndSweepActions.js', makeRequire({
        '../common/checkRunStamp.js': crs,
        '../common/machineAuthor.js': ma,
        '../common/mutexRegistry.js': loadModule('js/common/mutexRegistry.js', makeRequire({}), {}),
        '../common/prTerminalState.js': loadModule('js/common/prTerminalState.js', makeRequire({}), {}),
        '../common/validationLiveness.js': vl,
        './unarmValidation.js': loadModule('js/sm/unarmValidation.js', makeRequire({}), {}),
        './validationProbes.js': vp,
        './mergeTrain.js': mt
    }), {});
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { buildVps: buildVps };
}
