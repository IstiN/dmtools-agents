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
    var commentMarkup = loadModule('js/common/commentMarkup.js', makeRequire({
        './ticketKeyShapes.js': loadModule('js/common/ticketKeyShapes.js', makeRequire({}))
    }));

    function makeResolver(mode) {
        return function(p) {
            if (mode === 'false') return false;
            if (!p.customParams) p.customParams = {};
            if (mode !== 'untagged') {
                p.customParams.targetRepository = { repo: 'my-repo', workingDir: './dependencies/my-repo' };
            }
            return true;
        };
    }

    /** Loads the wrapper with the REAL shared helper + notifier; returns the module and captured calls. */
    function loadWrapper(mode, notify) {
        var calls = { writes: [], prepared: 0, comments: [], posted: [] };
        var helper = loadModule('js/common/dynamicRepoSetup.js', makeRequire({
            '../resolveRepoFromTicket.js': { action: makeResolver(mode) },
            './branchSetup.js': branchSetup
        }), { file_write: function(w) { calls.writes.push(w); } });
        var notifier = notify === 'stub'
            ? { postNoTargetRepoComment: function(p) { calls.notified = p; } }
            : loadModule('js/common/dynamicRepoNotify.js', makeRequire({
                './branchSetup.js': branchSetup,
                './commentMarkup.js': commentMarkup,
                '../configLoader.js': { loadProjectConfig: function() { return {}; } },
                './trackers.js': { createTracker: function() {
                    return { postComment: function(key, body) { calls.posted.push({ key: key, body: body }); } };
                } }
            }));
        var mod = loadModule('js/preparePRForReviewDynamicRepo.js', makeRequire({
            './common/dynamicRepoSetup.js': helper,
            './common/dynamicRepoNotify.js': notifier,
            './preparePRForReview.js': { action: function(p) { calls.prepared++; return 'ok'; } }
        }), { file_write: function(w) { calls.writes.push(w); } });
        mod._calls = calls;
        return mod;
    }

    function markerOf(writes) {
        for (var i = 0; i < writes.length; i++) {
            if (writes[i].path === '.dmtools-target-workingdir') return writes[i];
        }
        return null;
    }

    test('resolves the repo first, then prepares the review with the resolved targetRepository', function() {
        var mod = loadWrapper('tagged');
        var params = { ticket: { key: 'AB-10' } };
        assert.equal(mod.action(params), 'ok');
        assert.equal(mod._calls.prepared, 1, 'preparePRForReview ran');
        assert.equal(params.customParams.targetRepository.repo, 'my-repo');
        var marker = markerOf(mod._calls.writes);
        assert.ok(marker, 'workingDir marker written');
        assert.equal(marker.content, './dependencies/my-repo');
    });

    test('aborts without preparing when the resolver returns false', function() {
        var mod = loadWrapper('false');
        assert.equal(mod.action({}), false);
        assert.equal(mod._calls.prepared, 0);
    });

    test('strict mode off: an untagged ticket proceeds on the project default repository', function() {
        var mod = loadWrapper('untagged');
        assert.equal(mod.action({ ticket: { key: 'AB-11' } }), 'ok');
        assert.equal(mod._calls.prepared, 1, 'review still runs (sibling dynamic-repo agents behavior)');
        assert.equal(mod._calls.notified, undefined, 'no notification');
    });

    test('strict mode on: an untagged ticket aborts, notifies the ticket and never prepares', function() {
        var mod = loadWrapper('untagged', 'stub');
        var params = { ticket: { key: 'AB-12' }, customParams: { requireTargetRepo: true } };
        assert.equal(mod.action(params), false, 'the leg stops');
        assert.equal(mod._calls.prepared, 0, 'preparePRForReview never runs');
        assert.equal(mod._calls.notified, params, 'the ticket is notified');
        assert.equal(markerOf(mod._calls.writes), null, 'no workingDir marker');
    });

    test('strict mode is read from jobParams.customParams too (Teammate call path)', function() {
        var mod = loadWrapper('untagged', 'stub');
        assert.equal(mod.action({ jobParams: { customParams: { requireTargetRepo: true } } }), false);
        assert.equal(mod._calls.prepared, 0);
    });

    test('strict mode exempts PR-anchored runs (pr-<n> input folder / prNumber)', function() {
        var folder = loadWrapper('untagged');
        assert.equal(folder.action({
            inputFolderPath: 'input/pr-42', customParams: { requireTargetRepo: true }
        }), 'ok');
        assert.equal(folder._calls.prepared, 1, 'pr-<n> folder runs on the job repository');
        var byParam = loadWrapper('untagged');
        assert.equal(byParam.action({
            jobParams: { prNumber: 7, customParams: { requireTargetRepo: true } }
        }), 'ok');
        assert.equal(byParam._calls.prepared, 1, 'jobParams.prNumber runs on the job repository');
    });

    test('strict abort posts the tracker comment through the real notifier', function() {
        var mod = loadWrapper('untagged');
        assert.equal(mod.action({ ticket: { key: 'AB-13' }, customParams: { requireTargetRepo: true } }), false);
        assert.equal(mod._calls.posted.length, 1, 'one comment posted');
        assert.equal(mod._calls.posted[0].key, 'AB-13');
        assert.ok(mod._calls.posted[0].body.indexOf('Target Repository Not Resolved') !== -1, 'explains the abort');
        assert.ok(mod._calls.posted[0].body.indexOf('requireTargetRepo') !== -1, 'names the knob to relax');
    });

    test('strict abort stays silent in dryRun and never fails the leg when the tracker is down', function() {
        var dry = loadWrapper('untagged');
        assert.equal(dry.action({ ticket: { key: 'AB-14' }, dryRun: true, customParams: { requireTargetRepo: true } }), false);
        assert.equal(dry._calls.posted.length, 0, 'no comment in dryRun');

        var failing = loadWrapper('untagged');
        var notifier = loadModule('js/common/dynamicRepoNotify.js', makeRequire({
            './branchSetup.js': branchSetup,
            './commentMarkup.js': commentMarkup,
            '../configLoader.js': { loadProjectConfig: function() { throw new Error('config down'); } },
            './trackers.js': {}
        }));
        assert.equal(notifier.postNoTargetRepoComment({ ticket: { key: 'AB-15' }, customParams: {} }), undefined,
            'a tracker/config failure is swallowed');
    });
});

suite('postPRReviewCommentsDynamicRepo.action', function() {
    var branchSetup = loadModule('js/common/branchSetup.js', makeRequire({}));

    function loadWrapper(resolveFn, postResult) {
        var order = [];
        var helper = loadModule('js/common/dynamicRepoSetup.js', makeRequire({
            '../resolveRepoFromTicket.js': { action: resolveFn },
            './branchSetup.js': branchSetup
        }));
        var mod = loadModule('js/postPRReviewCommentsDynamicRepo.js', makeRequire({
            './resolveRepoFromTicket.js': { action: resolveFn },
            './common/dynamicRepoSetup.js': helper,
            './postPRReviewComments.js': { action: function(p) { order.push('post'); return postResult; } }
        }));
        mod._order = order;
        return mod;
    }

    test('resolves the repo first, then posts the review with the same params', function() {
        var order = [];
        var mod = loadWrapper(function(p) {
            order.push('resolve');
            p.customParams = { targetRepository: { repo: 'my-repo' } };
            return true;
        }, 'ok');
        assert.equal(mod.action({}), 'ok');
        assert.deepEqual(order.concat(mod._order), ['resolve', 'post']);
    });

    test('propagates the post-action failure result unchanged', function() {
        var failure = { success: false, error: 'boom' };
        var mod = loadWrapper(function(p) { p.customParams = { targetRepository: { repo: 'my-repo' } }; return true; }, failure);
        assert.equal(mod.action({}), failure);
    });

    test('strict mode on + untagged ticket: aborts without touching the PR', function() {
        var mod = loadWrapper(function() { return true; }, 'ok');
        assert.equal(mod.action({ customParams: { requireTargetRepo: true } }), false);
        assert.deepEqual(mod._order, [], 'postPRReviewComments never runs');
    });

    test('strict mode exempts PR-anchored runs', function() {
        var mod = loadWrapper(function() { return true; }, 'ok');
        assert.equal(mod.action({ inputFolderPath: 'input/pr-9', customParams: { requireTargetRepo: true } }), 'ok');
        assert.deepEqual(mod._order, ['post']);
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
