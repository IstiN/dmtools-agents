/**
 * Unit tests: thin action wrappers that delegate to shared modules
 * (js/requireTicket.js, js/assignForReview.js,
 * js/postDevelopTicketDynamicRepo.js, js/postDevelopBugDynamicRepo.js,
 * js/postStoryTestAutomationResultsDynamicRepo.js,
 * js/preparePRForReviewDynamicRepo.js, js/postPRReviewCommentsDynamicRepo.js,
 * js/branchNaming/issueType_naming.js).
 * They keep every production function under the CRAP gate's coverage.
 *
 * Uses: loadModule, makeRequire, assert, test(), suite()
 */

suite('requireTicket.action', function() {
    test('delegates to validateAndRequireTicket and returns true', function() {
        var seen = null;
        var mod = loadModule('js/requireTicket.js', makeRequire({
            './common/validateInputJql.js': { validateAndRequireTicket: function(p) { seen = p; } }
        }));
        var params = { inputJql: 'key = AB-1' };
        assert.equal(mod.action(params), true);
        assert.equal(seen, params);
    });
});

suite('assignForReview.action', function() {
    function load(assignFn) {
        return loadModule('js/assignForReview.js', makeRequire({
            './common/jiraHelpers.js': { assignForReview: assignFn },
            './config.js': { STATUSES: { SOLUTION_ARCHITECTURE: 'Solution Architecture' } }
        }));
    }

    test('passes key, initiator, contextId wip label and target status', function() {
        var args = null;
        var mod = load(function() { args = Array.prototype.slice.call(arguments); return { success: true }; });
        var r = mod.action({ ticket: { key: 'AB-2' }, initiator: 'u1', metadata: { contextId: 'ctx' } });
        assert.equal(r.success, true);
        assert.deepEqual(args, ['AB-2', 'u1', 'ctx_wip', 'Solution Architecture']);
    });

    test('no contextId → null wip label', function() {
        var args = null;
        var mod = load(function() { args = Array.prototype.slice.call(arguments); return true; });
        mod.action({ ticket: { key: 'AB-3' }, initiator: 'u2' });
        assert.equal(args[2], null);
    });

    test('errors are reported as {success:false}', function() {
        var mod = load(function() { throw new Error('boom'); });
        var r = mod.action({ ticket: { key: 'AB-4' } });
        assert.equal(r.success, false);
        assert.ok(String(r.error).indexOf('boom') !== -1);
    });
});

suite('postDevelopTicketDynamicRepo.action', function() {
    test('resolves the repo first, then runs develop+PR with the same params', function() {
        var order = [];
        var mod = loadModule('js/postDevelopTicketDynamicRepo.js', makeRequire({
            './resolveRepoFromTicket.js': { action: function(p) { order.push('resolve'); p.resolved = true; } },
            './developTicketAndCreatePR.js': { action: function(p) { order.push('develop:' + p.resolved); return 'ok'; } }
        }));
        assert.equal(mod.action({}), 'ok');
        assert.deepEqual(order, ['resolve', 'develop:true']);
    });
});

suite('postDevelopBugDynamicRepo.action', function() {
    test('resolves the repo first, then runs the bug develop+PR with the same params', function() {
        var order = [];
        var mod = loadModule('js/postDevelopBugDynamicRepo.js', makeRequire({
            './resolveRepoFromTicket.js': { action: function(p) { order.push('resolve'); p.resolved = true; } },
            './developBugAndCreatePR.js': { action: function(p) { order.push('bug:' + p.resolved); return 'ok'; } }
        }));
        assert.equal(mod.action({}), 'ok');
        assert.deepEqual(order, ['resolve', 'bug:true']);
    });

    test('propagates the post-action failure result unchanged', function() {
        var failure = { success: false, error: 'boom' };
        var mod = loadModule('js/postDevelopBugDynamicRepo.js', makeRequire({
            './resolveRepoFromTicket.js': { action: function() { return true; } },
            './developBugAndCreatePR.js': { action: function() { return failure; } }
        }));
        assert.equal(mod.action({}), failure);
    });
});

suite('postStoryTestAutomationResultsDynamicRepo.action', function() {
    test('resolves the repo first, then runs the results post-action with the same params', function() {
        var order = [];
        var mod = loadModule('js/postStoryTestAutomationResultsDynamicRepo.js', makeRequire({
            './resolveRepoFromTicket.js': { action: function(p) { order.push('resolve'); p.resolved = true; return true; } },
            './postStoryTestAutomationResults.js': { action: function(p) { order.push('results:' + p.resolved); return 'ok'; } }
        }));
        assert.equal(mod.action({}), 'ok');
        assert.deepEqual(order, ['resolve', 'results:true']);
    });

    test('propagates the post-action failure result unchanged', function() {
        var failure = { success: false, error: 'boom' };
        var mod = loadModule('js/postStoryTestAutomationResultsDynamicRepo.js', makeRequire({
            './resolveRepoFromTicket.js': { action: function() { return true; } },
            './postStoryTestAutomationResults.js': { action: function() { return failure; } }
        }));
        assert.equal(mod.action({}), failure);
    });
});

suite('preparePRForReviewDynamicRepo.action', function() {
    var branchSetup = loadModule('js/common/branchSetup.js', makeRequire({}));

    function loadWrapper(resolveFn, writes) {
        var helper = loadModule('js/common/dynamicRepoSetup.js', makeRequire({
            '../resolveRepoFromTicket.js': { action: resolveFn },
            './branchSetup.js': branchSetup
        }), { file_write: function(w) { writes.push(w); } });
        return loadModule('js/preparePRForReviewDynamicRepo.js', makeRequire({
            './common/dynamicRepoSetup.js': helper,
            './preparePRForReview.js': { action: function(p) { p.prepared = true; return 'ok'; } }
        }), { file_write: function(w) { writes.push(w); } });
    }

    test('resolves the repo first, then prepares the review with the resolved targetRepository', function() {
        var order = [];
        var writes = [];
        var mod = loadWrapper(function(p) {
            order.push('resolve');
            p.customParams = { targetRepository: { repo: 'my-repo', workingDir: './dependencies/my-repo' } };
            return true;
        }, writes);
        var params = {};
        assert.equal(mod.action(params), 'ok');
        assert.deepEqual(order, ['resolve']);
        assert.equal(params.prepared, true, 'preparePRForReview ran in the same call');
        var marker = null;
        for (var i = 0; i < writes.length; i++) {
            if (writes[i].path === '.dmtools-target-workingdir') marker = writes[i];
        }
        assert.ok(marker, 'workingDir marker written');
        assert.equal(marker.content, './dependencies/my-repo');
    });

    test('aborts without preparing when the resolver returns false', function() {
        var mod = loadWrapper(function() { return false; }, []);
        assert.equal(mod.action({}), false);
    });
});

suite('postPRReviewCommentsDynamicRepo.action', function() {
    test('resolves the repo first, then posts the review with the same params', function() {
        var order = [];
        var mod = loadModule('js/postPRReviewCommentsDynamicRepo.js', makeRequire({
            './resolveRepoFromTicket.js': { action: function(p) { order.push('resolve'); p.resolved = true; return true; } },
            './postPRReviewComments.js': { action: function(p) { order.push('post:' + p.resolved); return 'ok'; } }
        }));
        assert.equal(mod.action({}), 'ok');
        assert.deepEqual(order, ['resolve', 'post:true']);
    });

    test('propagates the post-action failure result unchanged', function() {
        var failure = { success: false, error: 'boom' };
        var mod = loadModule('js/postPRReviewCommentsDynamicRepo.js', makeRequire({
            './resolveRepoFromTicket.js': { action: function() { return true; } },
            './postPRReviewComments.js': { action: function() { return failure; } }
        }));
        assert.equal(mod.action({}), failure);
    });
});

suite('branchNaming/issueType_naming', function() {
    var naming = loadModule('js/branchNaming/issueType_naming.js');

    test('lower-cased issue type prefix', function() {
        assert.equal(naming({ key: 'AB-5', fields: { issuetype: { name: 'Bug' } } }, 'development'), 'bug/AB-5');
    });

    test('falls back to feature when the issue type is missing', function() {
        assert.equal(naming({ key: 'AB-6', fields: {} }, 'feature'), 'feature/AB-6');
    });
});
