// isolation-style githubSource load FIRST (as test_inMergeTrainRuleIsolation does)
var machineAuthorRealA = loadModule('js/common/machineAuthor.js', makeRequire({}), {});
var smAsyncA = loadModule('js/common/smAsync.js', makeRequire({
    './common/smProvider.js': { createSmProvider: function () { return { _prs:{}, _status:{} }; } }
}), {});
var srcA = loadModule('js/sm/sources/githubSource.js', makeRequire({
    '../../common/machineAuthor.js': machineAuthorRealA,
    '../../common/smProvider.js': { createSmProvider: function () { return { _prs:{}, _status:{} }; } },
    '../../common/smAsync.js': smAsyncA,
    '../../common/mutexRegistry.js': loadModule('js/common/mutexRegistry.js', makeRequire({}), {}),
    '../../common/guestTransplant.js': loadModule('js/common/guestTransplant.js', makeRequire({
        './machineAuthor.js': machineAuthorRealA
    }), {})
}), {});
try { srcA.query({source:'github', query:{type:'pr', labels:['pr_approved']}}, {repoInfo:{owner:'o',repo:'r'}}); } catch (e) { console.log('A threw:', e.message); }

// mergeCadence-style load SECOND (verbatim map shape)
function machineAuthorReal() { return loadModule('js/common/machineAuthor.js', makeRequire({}), {}); }
var providerStub2 = { prStatus: function () { return null; } };
var smAsyncMod = loadModule('js/common/smAsync.js', makeRequire({
    './common/smProvider.js': { createSmProvider: function () { return providerStub2; } }
}), {});
var smProviderRealMod = loadModule('js/common/smProvider.js', makeRequire({
    './reviewVerdicts.js': loadModule('js/common/reviewVerdicts.js', makeRequire({ './machineAuthor.js': machineAuthorReal() }), {}),
    './validationLiveness.js': loadModule('js/common/validationLiveness.js', makeRequire({}), {}),
    './mergeStateReconcile.js': loadModule('js/common/mergeStateReconcile.js', makeRequire({}), {})
}), {});
console.log('ghPrHeadRepoFull type:', typeof smProviderRealMod.ghPrHeadRepoFull);
var srcB = loadModule('js/sm/sources/githubSource.js', makeRequire({
    '../../common/machineAuthor.js': loadModule('js/common/machineAuthor.js', makeRequire({}), {}),
    '../../common/smProvider.js': { createSmProvider: function () { return providerStub2; },
        ghPrHeadRepoFull: smProviderRealMod.ghPrHeadRepoFull,
        ghPrMaintainerCanModify: smProviderRealMod.ghPrMaintainerCanModify },
    '../../common/smAsync.js': smAsyncMod,
    '../../common/mutexRegistry.js': loadModule('js/common/mutexRegistry.js', makeRequire({}), {}),
    '../../common/guestTransplant.js': loadModule('js/common/guestTransplant.js', makeRequire({
        './machineAuthor.js': machineAuthorReal()
    }), {})
}), { github_list_prs: function () { return '[]'; } });
try {
    var items = srcB.query({ limit:1, query:{ type:'pr', labels:['pr_approved'], notLabels:['ai_validating','validation_failed'], notMergeState:['BEHIND','DIRTY'], draft:false, mutex:'ai_validating', mutexAmong:['pr_approved'], mutexMax:1 } }, { repoInfo:{owner:'a',repo:'b'} });
    console.log('B-query ok, items:', items.length);
} catch (e) {
    console.log('B threw:', e.message);
    if (e.stack) console.log(String(e.stack).split('\n').slice(0,5).join('\n'));
}
