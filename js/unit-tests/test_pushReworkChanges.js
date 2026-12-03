/**
 * Unit tests for js/pushReworkChanges.js — postThreadReplies()
 *
 * Regression test: the AI agent commonly writes outputs/review_replies.json
 * using the INPUT schema field names (rootCommentId/body, mirrored from
 * input/<TICKET>/pr_discussions_raw.json) instead of the documented OUTPUT
 * schema (inReplyToId/reply). Left unhandled, this causes every reply to
 * silently fall back to a generic "✅ Addressed." top-level PR comment instead
 * of a threaded reply with the agent's actual explanation, even though the
 * thread is still correctly resolved (since "threadId" is spelled the same in
 * both schemas).
 *
 * postThreadReplies() must accept both field-name conventions.
 */

// gh-1137: named pass-through stub for the toolchain-summary annotation. A
// per-callsite inline function(t){return t;} would sit uncovered inside the
// loader functions and lift their CRAP over the ratchet; the named helper is
// a separate coverage unit of complexity 1 (CRAP 2, far below the bar).
var stubToolchainLine = function (t) { return t; };

// gh-1249 rework (crap-ratchet fix): ONE file-scope tokenUsageComment stub
// shared by every loader's require map. The gh-1249 dedup initially inlined
// `postTokenUsageSafely`/`customParamsOf` closures per loader — nested
// closures count towards the enclosing loader's CC, pushing five of them
// over the CRAP ratchet (CI: 6 NEW > 8). The named stub is a separate
// coverage unit (customParamsOf CC 3, exercised by many suites).
var stubTokenUsageComment = {
    postTokenUsageComments: function () {},
    postTokenUsageSafely: function () { return undefined; },
    customParamsOf: function (p) { return (p && p.customParams) || {}; }
};

// gh-1249 rework (crap-ratchet characterization): every loader require map
// rides this ONE file-scope stub. Inlining the closures per loader nested
// decision points inside the loaders and pushed five of them over the
// quality-gate CRAP ratchet (CI run 40120145298: 6 NEW > 8). This suite
// pins the stub contract the maps rely on.
suite('pushReworkChanges test harness — shared tokenUsageComment stub (gh-1249 CRAP fix)', function () {
    test('customParamsOf extracts customParams, tolerating null and absence', function () {
        assert.deepEqual(stubTokenUsageComment.customParamsOf({ customParams: { a: 1 } }), { a: 1 });
        assert.deepEqual(stubTokenUsageComment.customParamsOf({}), {});
        assert.deepEqual(stubTokenUsageComment.customParamsOf(null), {});
    });

    test('postTokenUsageSafely and postTokenUsageComments are quiet no-ops', function () {
        assert.equal(stubTokenUsageComment.postTokenUsageSafely(), undefined);
        assert.equal(stubTokenUsageComment.postTokenUsageComments(), undefined);
    });
});

// File-scope base module (was previously misplaced INSIDE the file_read mock
// closure below — a latent defect masked in run_all.json by another test file
// leaking the same sloppy-mode global, but breaking isolated per-file runs).
var commentMarkupModule = loadModule('js/common/commentMarkup.js',
    makeRequire({ './ticketKeyShapes.js': loadModule('js/common/ticketKeyShapes.js') }));
var ticketKeyShapesModule = loadModule('js/common/ticketKeyShapes.js');
var gitStagingModule = loadModule('js/common/gitStaging.js');
// gh-1511: the close-out module — one real instance shared by every
// pushReworkChanges loader map in this file (real removePlanSnapshot, git
// mocked per test).
var developmentModePlanShared = loadModule('js/common/developmentModePlan.js',
    makeRequire({ './developmentMode.js': loadModule('js/common/developmentMode.js') }));
var forkCheckoutModule = loadModule('js/common/forkCheckout.js', makeRequire({ './validationLiveness.js': loadModule('js/common/validationLiveness.js', makeRequire({}), {}) }), {});

// Real githubHelpers (only its own deps stubbed) — pushReworkChanges requires
// it for the PR-anchored (pr-N) lookup path; jira keys never touch it.
// Real PR helper (gh-912): the push-verify remote-existence probe lives
// there — the strict ref-line parser must be exercised, not a stub.
var PR_HELPER_REAL = loadModule('js/common/pullRequest.js',
    makeRequire({ './mergeState.js': loadModule('js/common/mergeState.js') }));

var githubHelpersModule = loadModule(
    'js/common/githubHelpers.js',
    makeRequire({
        './pullRequest.js': { buildOriginFetchCommand: function() { return 'git fetch origin'; } },
        './gitOps.js': {
            checkoutPRBranch: function() {},
            getPRDiff: function() {},
            detectMergeConflicts: function() {},
            trimLargeTextForInput: function() {},
            writePRContext: function() {}
        },
        './machineNotice.js': loadModule('js/common/machineNotice.js'),
        './reviewThreadInventory.js': loadModule('js/common/reviewThreadInventory.js', makeRequire({ './machineNotice.js': loadModule('js/common/machineNotice.js') })),
        './ci.js': loadModule('js/common/ci.js'),
        './ciViolations.js': loadModule('js/common/ciViolations.js'),
        './githubReviewFetch.js': githubReviewFetchReal(),
    }),
    {}
);

function makeOutputFiles(fileMap) {
    return loadModule('js/common/outputFiles.js', makeRequire({
            './common/ticketKeyShapes.js': ticketKeyShapesModule,
            './common/commentMarkup.js': commentMarkupModule,
            './common/reworkLoopGuard.js': loadModule('js/common/reworkLoopGuard.js', makeRequire({
                './machineAuthor.js': machineAuthorReal(),
                './reviewVerdicts.js': reviewVerdictsReal()
            })),
            './common/ciViolations.js': loadModule('js/common/ciViolations.js')
        }), {
        file_read: function(opts) {
            var path = opts && (opts.path || opts);
            return fileMap[path] !== undefined ? fileMap[path] : null;
        }
    });
}

/**
 * Load the real js/common/trackers.js with tool mocks, pinning the provider via
 * customParams so tests stay deterministic even when the runner process has
 * DEFAULT_TRACKER set (env probing would otherwise outrank a silent config).
 * A customParams.trackerProvider in the tested params still wins, so provider
 * dispatch itself remains testable.
 */
function makeTrackersModule(toolMocks) {
    var realTrackers = loadModule(
        'js/common/trackers.js',
        makeRequire({
            '../config.js': configModule,
            './ticketKeyShapes.js': loadModule('js/common/ticketKeyShapes.js')
        }),
        toolMocks || {}
    );
    return {
        createTracker: function(config, customParams) {
            return realTrackers.createTracker(
                config,
                Object.assign({ trackerProvider: 'jira' }, customParams || {})
            );
        },
        extractTicketKey: realTrackers.extractTicketKey
    };
}

function loadPushReworkChangesModule(fileMap, opts) {
    opts = opts || {};
    var outputFiles = makeOutputFiles(fileMap);
    var replyCalls = [];
    var resolveCalls = [];
    var addCommentCalls = [];
    var fetchDiscussionsCalls = [];

    var scm = {
        replyToThread: function(prId, thread, text) {
            replyCalls.push({ prId: prId, thread: thread, text: text });
        },
        resolveThread: function(prId, thread) {
            resolveCalls.push({ prId: prId, thread: thread });
        },
        addComment: function(prId, text) {
            addCommentCalls.push({ prId: prId, text: text });
        }
    };
    if (opts.fetchDiscussions) {
        scm.fetchDiscussions = function(prId) {
            fetchDiscussionsCalls.push(prId);
            return opts.fetchDiscussions(prId);
        };
    }

    var noop = function() {};
    var mod = loadModule(
        'js/pushReworkChanges.js',
        makeRequire({
            './common/labelList.js': loadModule('js/common/labelList.js', makeRequire({}), {}),
            './common/prLookup.js': loadModule('js/common/prLookup.js', makeRequire({}), {}),
            './common/prTerminalState.js': loadModule('js/common/prTerminalState.js'),
            './common/toolchainSummary.js': { withToolchainLine: stubToolchainLine },
            './common/gitStaging.js': gitStagingModule,
            './common/developmentModePlan.js': developmentModePlanShared,
            './forkCheckout.js': forkCheckoutModule,
            './configLoader.js': { loadProjectConfig: function() { return {}; } },
            './common/scm.js': { createScm: function() { return scm; } },
            './common/submodules.js': {},
            './common/pullRequest.js': PR_HELPER_REAL,
            './common/githubHelpers.js': githubHelpersModule,
            './common/feedbackLoop.js': {},
            './common/autoStart.js': { triggerConfiguredWorkflowForTicket: noop },
            './common/outputFiles.js': outputFiles,
            './config.js': configModule,
            './common/trackers.js': makeTrackersModule({}),
            './cacheToReleases.js': { cacheSessionLog: noop },
            './common/tokenUsageComment.js': opt(opts, 'tokenUsageComment') || stubTokenUsageComment
        ,
            './common/ticketKeyShapes.js': ticketKeyShapesModule,
            './common/commentMarkup.js': commentMarkupModule,
            './common/reworkLoopGuard.js': loadModule('js/common/reworkLoopGuard.js', makeRequire({
                './machineAuthor.js': machineAuthorReal(),
                './reviewVerdicts.js': reviewVerdictsReal()
            })),
            './common/ciViolations.js': loadModule('js/common/ciViolations.js')
        }),
        {
            file_read: function(opts) {
                var path = opts && (opts.path || opts);
                return fileMap[path] !== undefined ? fileMap[path] : null;
            }
        }
    );

    return {
        mod: mod, scm: scm, replyCalls: replyCalls, resolveCalls: resolveCalls,
        addCommentCalls: addCommentCalls, fetchDiscussionsCalls: fetchDiscussionsCalls
    };
}

suite('pushReworkChanges — postThreadReplies field-name fallback', function() {

    test('uses documented inReplyToId/reply fields when present', function() {
        var loaded = loadPushReworkChangesModule({
            'outputs/review_replies.json': JSON.stringify({
                replies: [
                    { inReplyToId: 111, threadId: 'PRRT_a', reply: 'Fixed via documented schema.' }
                ]
            })
        });

        var posted = loaded.mod.postThreadReplies(loaded.scm, '123', {});

        assert.equal(posted, 1);
        assert.equal(loaded.replyCalls.length, 1);
        assert.equal(loaded.replyCalls[0].thread.rootCommentId, 111);
        assert.equal(loaded.replyCalls[0].thread.threadId, 'PRRT_a');
        assert.equal(loaded.replyCalls[0].text, 'Fixed via documented schema.');
        assert.equal(loaded.resolveCalls.length, 1, 'thread should be resolved');
    });

    test('falls back to rootCommentId/body when agent mirrors input schema', function() {
        var loaded = loadPushReworkChangesModule({
            'outputs/review_replies.json': JSON.stringify({
                replies: [
                    { rootCommentId: 555000001, threadId: 'PRRT_generic1', body: 'Fixed by extracting the shared helper.' }
                ]
            })
        });

        var posted = loaded.mod.postThreadReplies(loaded.scm, '123', {});

        assert.equal(posted, 1);
        assert.equal(loaded.replyCalls.length, 1, 'reply should still be posted');
        assert.equal(loaded.replyCalls[0].thread.rootCommentId, 555000001, 'rootCommentId used as inReplyToId fallback');
        assert.equal(loaded.replyCalls[0].text, 'Fixed by extracting the shared helper.', 'body used as reply text fallback — NOT the generic Addressed fallback');
        assert.notEqual(loaded.replyCalls[0].text, '✅ Addressed.', 'must not silently fall back to generic text when body is present');
        assert.equal(loaded.resolveCalls.length, 1, 'thread should still be resolved');
    });

    test('prefers inReplyToId/reply over rootCommentId/body when both are present', function() {
        var loaded = loadPushReworkChangesModule({
            'outputs/review_replies.json': JSON.stringify({
                replies: [
                    {
                        inReplyToId: 222, rootCommentId: 333,
                        threadId: 'PRRT_b',
                        reply: 'Documented field wins.', body: 'Should not be used.'
                    }
                ]
            })
        });

        loaded.mod.postThreadReplies(loaded.scm, '123', {});

        assert.equal(loaded.replyCalls[0].thread.rootCommentId, 222);
        assert.equal(loaded.replyCalls[0].text, 'Documented field wins.');
    });

    test('reads reply text from a referenced .md file path', function() {
        var loaded = loadPushReworkChangesModule({
            'outputs/review_replies.json': JSON.stringify({
                replies: [
                    { inReplyToId: 444, threadId: 'PRRT_c', reply: 'outputs/review_replies/thread_1.md' }
                ]
            }),
            'outputs/review_replies/thread_1.md': 'Detailed explanation from file.'
        });

        loaded.mod.postThreadReplies(loaded.scm, '123', {});

        assert.equal(loaded.replyCalls[0].text, 'Detailed explanation from file.');
    });

    test('returns 0 and warns when review_replies.json is missing', function() {
        var loaded = loadPushReworkChangesModule({});
        var posted = loaded.mod.postThreadReplies(loaded.scm, '123', {});
        assert.equal(posted, 0);
        assert.equal(loaded.replyCalls.length, 0);
    });

    test('batches multiple untargeted replies (no comment id at all) into ONE combined top-level comment, not one per item', function() {
        var loaded = loadPushReworkChangesModule({
            'outputs/review_replies.json': JSON.stringify({
                replies: [
                    { threadId: 'PRRT_x', reply: 'Fix one.' },
                    { threadId: 'PRRT_y', reply: 'Fix two.' },
                    { threadId: 'PRRT_z', reply: 'Fix three.' }
                ]
            })
        });

        var posted = loaded.mod.postThreadReplies(loaded.scm, '123', {});

        assert.equal(loaded.replyCalls.length, 0, 'no threaded replies possible without a comment id');
        assert.equal(loaded.addCommentCalls.length, 1, 'exactly one combined comment posted — not one per item');
        assert.ok(loaded.addCommentCalls[0].text.indexOf('Fix one.') !== -1, 'combined comment includes item 1');
        assert.ok(loaded.addCommentCalls[0].text.indexOf('Fix two.') !== -1, 'combined comment includes item 2');
        assert.ok(loaded.addCommentCalls[0].text.indexOf('Fix three.') !== -1, 'combined comment includes item 3');
        assert.equal(posted, 1, 'combined comment counts as 1 posted item');
        assert.equal(loaded.resolveCalls.length, 3, 'each thread is still individually resolved');
    });

    test('single untargeted reply posts its own text as-is, without the numbered-list wrapper', function() {
        var loaded = loadPushReworkChangesModule({
            'outputs/review_replies.json': JSON.stringify({
                replies: [
                    { threadId: 'PRRT_x', reply: 'Only fix.' }
                ]
            })
        });

        loaded.mod.postThreadReplies(loaded.scm, '123', {});

        assert.equal(loaded.addCommentCalls.length, 1);
        assert.equal(loaded.addCommentCalls[0].text, 'Only fix.');
    });
});

// ── thread-resolution closure (gh-692) ───────────────────────────────────────
// Live case (fa #1194, 2026-10-04): a rework leg addressed both open review
// threads and pushed, but the GitHub threads stayed UNRESOLVED — the raw
// discussion export (pr_discussions_raw.json) lacked threadIds for some items,
// so postThreadReplies (which only resolves item.threadId from the AI-written
// review_replies.json) silently skipped them. Consequence: the threadsResolved:true
// re-review rule can never match while the unresolved-threads rule (gh-683) keeps
// re-arming rework → infinite loop. The post-action must close the loop itself:
// enrich ids from the setup-time thread snapshot, sweep the PR's fresh open
// threads, and resolve every thread the rework addressed — threads cited in the
// rework response MUST be resolved; unciteable items fall back to a comment.
suite('pushReworkChanges — thread resolution closure (gh-692)', function() {

    test('extractCitedThreadIds: finds unique PRRT_ ids in the rework response', function() {
        var loaded = loadPushReworkChangesModule({});
        assert.deepEqual(
            loaded.mod.extractCitedThreadIds(
                'addressed PRRT_kwDOTXdlLc6opl_v and PRRT_kwDOTXdlLc6opmBc; PRRT_kwDOTXdlLc6opl_v again'),
            ['PRRT_kwDOTXdlLc6opl_v', 'PRRT_kwDOTXdlLc6opmBc']);
        assert.deepEqual(loaded.mod.extractCitedThreadIds('no ids here'), []);
        assert.deepEqual(loaded.mod.extractCitedThreadIds(null), []);
        assert.deepEqual(loaded.mod.extractCitedThreadIds(undefined), []);
    });

    test('enriches a missing threadId from the setup-time thread snapshot (matched by rootCommentId)', function() {
        var loaded = loadPushReworkChangesModule({
            'outputs/review_replies.json': JSON.stringify({
                replies: [{ rootCommentId: 5550001, reply: 'Fixed the doc header.' }]
            }),
            'input/PROJ-123/pr_discussions_raw.json': JSON.stringify({
                threads: [
                    { index: 1, rootCommentId: 5550001, threadId: 'PRRT_snapshot_1', resolved: false, body: 'typo' }
                ]
            })
        });

        var posted = loaded.mod.postThreadReplies(loaded.scm, '123', { ticketKey: 'PROJ-123' });

        assert.equal(posted, 1, 'reply posted inline (rootCommentId present)');
        assert.equal(loaded.replyCalls.length, 1, 'inline threaded reply, not a combined fallback comment');
        assert.equal(loaded.addCommentCalls.length, 0);
        assert.equal(loaded.resolveCalls.length, 1, 'thread must be resolved');
        assert.equal(loaded.resolveCalls[0].thread.threadId, 'PRRT_snapshot_1',
            'threadId enriched from input/<KEY>/pr_discussions_raw.json');
    });

    test('enriches a missing inReplyToId from the snapshot (matched by threadId) so the reply becomes threaded', function() {
        var loaded = loadPushReworkChangesModule({
            'outputs/review_replies.json': JSON.stringify({
                replies: [{ threadId: 'PRRT_snapshot_2', reply: 'Fixed.' }]
            }),
            'input/PROJ-123/pr_discussions_raw.json': JSON.stringify({
                threads: [
                    { index: 1, rootCommentId: 7770002, threadId: 'PRRT_snapshot_2', resolved: false, body: 'fix' }
                ]
            })
        });

        loaded.mod.postThreadReplies(loaded.scm, '123', { ticketKey: 'PROJ-123' });

        assert.equal(loaded.replyCalls.length, 1, 'reply became a threaded reply');
        assert.equal(loaded.replyCalls[0].thread.rootCommentId, 7770002, 'inReplyToId enriched from snapshot');
        assert.equal(loaded.addCommentCalls.length, 0, 'no top-level fallback comment needed');
        assert.equal(loaded.resolveCalls.length, 1);
    });

    test('fresh-sweep resolves an open thread by rootCommentId when BOTH the agent output and the snapshot lack threadIds (the live gh-692 case)', function() {
        var loaded = loadPushReworkChangesModule(
            {
                'outputs/review_replies.json': JSON.stringify({
                    replies: [{ rootCommentId: 5550001, reply: 'Doc-only fix applied.' }]
                }),
                'input/PROJ-123/pr_discussions_raw.json': JSON.stringify({
                    threads: [{ index: 1, rootCommentId: 5550001, threadId: null, resolved: false, body: 'typo' }]
                })
            },
            {
                fetchDiscussions: function() {
                    return {
                        markdown: 'irrelevant',
                        rawThreads: {
                            threads: [
                                { index: 1, rootCommentId: 5550001, threadId: 'PRRT_fresh_1', resolved: false, body: 'typo' }
                            ]
                        }
                    };
                }
            }
        );

        loaded.mod.postThreadReplies(loaded.scm, '123', { ticketKey: 'PROJ-123' });

        assert.equal(loaded.fetchDiscussionsCalls.length, 1, 'exactly one fresh thread probe');
        assert.equal(loaded.resolveCalls.length, 1, 'the open thread must be resolved via the fresh sweep');
        assert.equal(loaded.resolveCalls[0].thread.threadId, 'PRRT_fresh_1');
    });

    test('sweep resolves multiple addressed open threads but never an unaddressed one (2+ item case)', function() {
        var loaded = loadPushReworkChangesModule(
            {
                'outputs/review_replies.json': JSON.stringify({
                    replies: [
                        { rootCommentId: 1, reply: 'Fix one.' },
                        { rootCommentId: 2, reply: 'Fix two.' }
                    ]
                })
            },
            {
                fetchDiscussions: function() {
                    return {
                        rawThreads: {
                            threads: [
                                { index: 1, rootCommentId: 1, threadId: 'PRRT_a', resolved: false },
                                { index: 2, rootCommentId: 2, threadId: 'PRRT_b', resolved: false },
                                { index: 3, rootCommentId: 3, threadId: 'PRRT_unaddressed', resolved: false }
                            ]
                        }
                    };
                }
            }
        );

        loaded.mod.postThreadReplies(loaded.scm, '123', { ticketKey: 'PROJ-123' });

        var resolvedIds = loaded.resolveCalls.map(function(c) { return c.thread.threadId; });
        assert.ok(resolvedIds.indexOf('PRRT_a') !== -1, 'PRRT_a resolved, got: ' + JSON.stringify(resolvedIds));
        assert.ok(resolvedIds.indexOf('PRRT_b') !== -1, 'PRRT_b resolved, got: ' + JSON.stringify(resolvedIds));
        assert.ok(resolvedIds.indexOf('PRRT_unaddressed') === -1,
            'a thread with NO reply item and NO citation must stay open');
    });

    test('threads cited in the rework response MUST be resolved — even with no review_replies.json at all', function() {
        var loaded = loadPushReworkChangesModule(
            {},
            {
                fetchDiscussions: function() {
                    return {
                        rawThreads: {
                            threads: [
                                { index: 1, rootCommentId: 11, threadId: 'PRRT_kwDOTXdlLc6opl_v', resolved: false },
                                { index: 2, rootCommentId: 12, threadId: 'PRRT_kwDOTXdlLc6opmBc', resolved: false }
                            ]
                        }
                    };
                }
            }
        );

        var posted = loaded.mod.postThreadReplies(loaded.scm, '123', {
            ticketKey: 'PROJ-123',
            responseText: 'Addressed PRRT_kwDOTXdlLc6opl_v and PRRT_kwDOTXdlLc6opmBc (doc-only).'
        });

        assert.equal(posted, 0, 'no replies posted');
        var resolvedIds = loaded.resolveCalls.map(function(c) { return c.thread.threadId; }).sort();
        assert.deepEqual(resolvedIds, ['PRRT_kwDOTXdlLc6opl_v', 'PRRT_kwDOTXdlLc6opmBc'],
            'every cited thread resolved');
    });

    test('cited ids are resolved DIRECTLY when the fresh sweep is unavailable or finds nothing (MUST semantics)', function() {
        var loaded = loadPushReworkChangesModule({});

        loaded.mod.postThreadReplies(loaded.scm, '123', {
            ticketKey: 'PROJ-123',
            responseText: 'Fixed per PRRT_direct_1.'
        });

        assert.equal(loaded.fetchDiscussionsCalls.length, 0, 'scm has no fetchDiscussions — no probe attempted');
        assert.equal(loaded.resolveCalls.length, 1, 'cited id resolved directly');
        assert.equal(loaded.resolveCalls[0].thread.threadId, 'PRRT_direct_1');
    });

    test('sweep skips already-resolved threads', function() {
        var loaded = loadPushReworkChangesModule(
            {
                'outputs/review_replies.json': JSON.stringify({
                    replies: [{ rootCommentId: 5550001, reply: 'Fixed.' }]
                })
            },
            {
                fetchDiscussions: function() {
                    return {
                        rawThreads: {
                            threads: [
                                { index: 1, rootCommentId: 5550001, threadId: 'PRRT_already', resolved: true }
                            ]
                        }
                    };
                }
            }
        );

        loaded.mod.postThreadReplies(loaded.scm, '123', { ticketKey: 'PROJ-123' });

        assert.equal(loaded.resolveCalls.length, 0, 'resolved threads must not be re-resolved');
    });

    test('no replies, no citations → no probe, no resolutions (missing review_replies.json unchanged)', function() {
        var loaded = loadPushReworkChangesModule(
            {},
            {
                fetchDiscussions: function() {
                    return { rawThreads: { threads: [{ rootCommentId: 1, threadId: 'PRRT_open', resolved: false }] } };
                }
            }
        );

        var posted = loaded.mod.postThreadReplies(loaded.scm, '123', { ticketKey: 'PROJ-123' });

        assert.equal(posted, 0);
        assert.equal(loaded.fetchDiscussionsCalls.length, 0, 'the rework claimed nothing — resolve nothing');
        assert.equal(loaded.resolveCalls.length, 0);
    });

    test('sweep failure is non-fatal: cited ids still get direct resolve attempts', function() {
        var loaded = loadPushReworkChangesModule(
            {
                'outputs/review_replies.json': JSON.stringify({
                    replies: [{ rootCommentId: 5550001, reply: 'Fixed.' }]
                })
            },
            {
                fetchDiscussions: function() { throw new Error('GraphQL down'); }
            }
        );

        var posted = loaded.mod.postThreadReplies(loaded.scm, '123', {
            ticketKey: 'PROJ-123',
            responseText: 'Fixed PRRT_cited_1 too.'
        });

        assert.equal(posted, 1, 'the leg itself still succeeds');
        var resolvedIds = loaded.resolveCalls.map(function(c) { return c.thread.threadId; });
        assert.ok(resolvedIds.indexOf('PRRT_cited_1') !== -1,
            'cited id resolved directly after the probe failed, got: ' + JSON.stringify(resolvedIds));
    });
});

// ── commitAndPush: base-branch safety invariant ──────────────────────────────
// Never commit/push while HEAD sits on the repo's base branch instead of the
// expected PR branch (the failure mode that let WIP auto-save commits land
// on develop/main when branch setup silently failed).

function loadPushReworkChangesForCommitAndPush(mocks) {
    return loadModule(
        'js/pushReworkChanges.js',
        makeRequire({
            './common/labelList.js': loadModule('js/common/labelList.js', makeRequire({}), {}),
            './common/prLookup.js': loadModule('js/common/prLookup.js', makeRequire({}), {}),
            './common/prTerminalState.js': loadModule('js/common/prTerminalState.js'),
            './common/toolchainSummary.js': { withToolchainLine: stubToolchainLine },
            './common/gitStaging.js': gitStagingModule,
            './common/developmentModePlan.js': developmentModePlanShared,
            './forkCheckout.js': forkCheckoutModule,
            './configLoader.js': configLoaderModule,
            './config.js': configModule,
            './common/scm.js': {},
            './common/submodules.js': {
                pushManagedSubmodules: function() { /* no-op */ }
            },
            './common/pullRequest.js': Object.assign({}, PR_HELPER_REAL, {
                readStagedDiffStat: function() { return 'M file.txt\n'; },
                syncBranchWithBase: function() { return { success: true, updated: false }; }
            }),
            './common/githubHelpers.js': githubHelpersModule,
            './common/feedbackLoop.js': {
                runQualityGates: function() { return { success: true }; },
                runPolicyGates: function() { return { success: true }; },
                runPostPublishGates: function() { return { success: true }; },
                resumeAgent: function() { return { attempted: false }; }
            },
            './common/autoStart.js': { triggerSmIfIdle: function() {} },
            './common/outputFiles.js': { readOutputFile: function() { return null; } },
            './common/trackers.js': makeTrackersModule({}),
            './cacheToReleases.js': {},
            './common/tokenUsageComment.js': stubTokenUsageComment
        ,
            './common/ticketKeyShapes.js': ticketKeyShapesModule,
            './common/commentMarkup.js': commentMarkupModule,
            './common/reworkLoopGuard.js': loadModule('js/common/reworkLoopGuard.js', makeRequire({
                './machineAuthor.js': machineAuthorReal(),
                './reviewVerdicts.js': reviewVerdictsReal()
            })),
            './common/ciViolations.js': loadModule('js/common/ciViolations.js')
        }),
        Object.assign({
            cli_execute_command: function() { return ''; },
            file_read: function() { return null; },
            jira_post_comment: function() {},
            jira_move_to_status: function() {},
            jira_remove_label: function() {}
        }, mocks || {})
    );
}

function baseConfig(overrides) {
    return Object.assign({
        workingDir: null,
        git: { baseBranch: 'develop' },
        formats: { commitMessage: { rework: '{ticketKey} rework' } }
    }, overrides || {});
}

suite('pushReworkChanges.commitAndPush — base-branch safety invariant', function() {

    test('refuses to commit/push when still on baseBranch after a failed forced checkout', function() {
        var commands = [];
        var mod = loadPushReworkChangesForCommitAndPush({
            file_read: function(args) {
                if (args.path.indexOf('pr_info.md') !== -1) {
                    return '**Branch**: `bug/PROJ-123` → `develop`';
                }
                return null;
            },
            cli_execute_command: function(args) {
                commands.push(args.command);
                if (args.command === 'git branch --show-current') return 'develop\n';
                // Forced checkout to the expected branch fails — simulates the
                // exact scenario that must never result in a push to develop.
                if (args.command === 'git checkout bug/PROJ-123') {
                    throw new Error('error: pathspec did not match any file(s)');
                }
                return '';
            }
        });

        assert.throws(function() {
            mod.commitAndPush('PROJ-123', baseConfig(), {});
        }, 'must throw instead of pushing while parked on the base branch');

        assert.equal(commands.filter(function(c) { return c.indexOf('git commit') !== -1; }).length, 0,
            'must never commit while on baseBranch');
        assert.equal(commands.filter(function(c) { return c.indexOf('git push') !== -1; }).length, 0,
            'must never push while on baseBranch');
    });

    test('commits and pushes normally once on the expected PR branch', function() {
        var commands = [];
        var mod = loadPushReworkChangesForCommitAndPush({
            file_read: function(args) {
                if (args.path.indexOf('pr_info.md') !== -1) {
                    return '**Branch**: `bug/PROJ-123` → `develop`';
                }
                return null;
            },
            cli_execute_command: function(args) {
                commands.push(args.command);
                if (args.command === 'git branch --show-current') return 'bug/PROJ-123\n';
                if (args.command.indexOf('git ls-remote --heads origin bug/PROJ-123') === 0) {
                    return '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/bug/PROJ-123\n';
                }
                return '';
            }
        });

        var result = mod.commitAndPush('PROJ-123', baseConfig(), {});

        assert.equal(result.branch, 'bug/PROJ-123');
        assert.ok(commands.filter(function(c) { return c.indexOf('git commit') !== -1; }).length >= 1,
            'should commit when there are staged changes');
        assert.ok(commands.filter(function(c) { return c.indexOf('git push -u origin bug/PROJ-123') !== -1; }).length >= 1,
            'should push to the expected PR branch');
    });

    test('gh-1096: a fork-head PR pushes to the fork token URL HEAD:<branch>, never origin', function() {
        var commands = [];
        var mod = loadPushReworkChangesForCommitAndPush({
            file_read: function(args) {
                if (args.path.indexOf('pr_info.md') !== -1) {
                    return '**Branch**: `fix/x` → `develop`\n- **Fork Head**: `YuryBY/fa`\n';
                }
                return null;
            },
            cli_execute_command: function(args) {
                commands.push(args.command);
                if (args.command === 'git branch --show-current') return 'fix/x\n';
                if (args.command.indexOf('git push https://') === 0 &&
                        commands.filter(function(c) { return c.indexOf('git push') === 0; }).length === 1) {
                    throw new Error('rejected (non-fast-forward)');
                }
                return '';
            }
        });

        var result = mod.commitAndPush('PROJ-123', baseConfig(), {});

        var pushes = commands.filter(function(c) { return c.indexOf('git push') === 0; });
        assert.equal(result.branch, 'fix/x');
        assert.equal(pushes.length, 2, JSON.stringify(pushes));
        pushes.forEach(function(c) {
            assert.ok(c.indexOf('github.com/YuryBY/fa.git HEAD:fix/x') !== -1, 'fork URL push, got: ' + c);
            assert.ok(c.indexOf(' origin') === -1, 'never origin: ' + c);
        });
        assert.ok(commands.indexOf('git merge --no-edit FETCH_HEAD') !== -1, 'retry syncs with the fork head');
        assert.equal(commands.filter(function(c) { return c.indexOf('ls-remote') !== -1; }).length, 0);
    });

    test('rework commit never carries a CI-skip token, even when the template has one (gh-711)', function() {
        // Live fa queue 2026-10-04 (gh-711, fa #1212/#1217/#1221/#1222/#1223/#1225):
        // rework legs pushed fixes whose commit message carried [skip ci]
        // (project-configured template, "correct" for CI-noise). On a
        // validation-bound branch the push then triggered NO CI — the
        // ruleset-required check never registered on the new head and
        // mergeStateStatus stayed BLOCKED with green latches until a
        // manual ci.yml dispatch. A rework push must always re-trigger CI.
        var commands = [];
        var mod = loadPushReworkChangesForCommitAndPush({
            file_read: function(args) {
                if (args.path.indexOf('pr_info.md') !== -1) {
                    return '**Branch**: `bug/PROJ-123` → `develop`';
                }
                return null;
            },
            cli_execute_command: function(args) {
                commands.push(args.command);
                if (args.command === 'git branch --show-current') return 'bug/PROJ-123\n';
                if (args.command.indexOf('git ls-remote --heads origin bug/PROJ-123') === 0) {
                    return '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/bug/PROJ-123\n';
                }
                return '';
            }
        });

        var cfg = baseConfig({ formats: { commitMessage: {
            rework: '{ticketKey} Rework: address PR review comments [skip ci]'
        } } });
        mod.commitAndPush('PROJ-123', cfg, {});

        var commitCmd = commands.filter(function(c) { return c.indexOf('git commit') !== -1; })[0];
        assert.ok(commitCmd, 'should commit when there are staged changes');
        assert.notContains(commitCmd.toLowerCase(), 'skip ci',
            'rework commit must not carry [skip ci] — the required check would never register on the new head');
        assert.notContains(commitCmd.toLowerCase(), 'ci skip',
            'rework commit must not carry [ci skip] either (same GitHub skip directive)');
    });

    test('CI-skip strip is case-insensitive and removes the whole bracket token (gh-711)', function() {
        var commands = [];
        var mod = loadPushReworkChangesForCommitAndPush({
            file_read: function(args) {
                if (args.path.indexOf('pr_info.md') !== -1) {
                    return '**Branch**: `bug/PROJ-123` → `develop`';
                }
                return null;
            },
            cli_execute_command: function(args) {
                commands.push(args.command);
                if (args.command === 'git branch --show-current') return 'bug/PROJ-123\n';
                if (args.command.indexOf('git ls-remote --heads origin bug/PROJ-123') === 0) {
                    return '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/bug/PROJ-123\n';
                }
                return '';
            }
        });

        var cfg = baseConfig({ formats: { commitMessage: {
            rework: '{ticketKey} Rework: address PR review comments [SKIP CI]'
        } } });
        mod.commitAndPush('PROJ-123', cfg, {});

        var commitCmd = commands.filter(function(c) { return c.indexOf('git commit') !== -1; })[0];
        assert.ok(commitCmd, 'should commit when there are staged changes');
        assert.notContains(commitCmd.toLowerCase(), 'skip ci',
            'upper-case [SKIP CI] must be stripped too — GitHub skip directives are case-insensitive');
        assert.notContains(commitCmd, '[SKIP CI]',
            'the bracket token must be removed entirely, not just lower-cased');
    });

    test('refuses outright when pr_info.md is missing (no PR to push to)', function() {
        var mod = loadPushReworkChangesForCommitAndPush({
            file_read: function() { throw new Error('File does not exist'); }
        });

        assert.throws(function() {
            mod.commitAndPush('PROJ-123', baseConfig(), {});
        }, 'must refuse to commit/push without a known expected branch');
    });

    test('staging never includes machine-local .dmtools runtime logs (gh-628)', function() {
        // Live 2026-10-03 (ai/gh-628): .dmtools/credential-helper.log — the
        // credential helper's serving trace — was swept into three
        // ticket-branch commits by broad `git add` staging. Rework legs
        // commit to the SAME ai/* branches, so the rework staging pathspec
        // must exclude the runtime logs like copilot-sessions, and the rm
        // cleanup must untrack already-poisoned branches.
        var commands = [];
        var mod = loadPushReworkChangesForCommitAndPush({
            file_read: function(args) {
                if (args.path.indexOf('pr_info.md') !== -1) {
                    return '**Branch**: `bug/PROJ-123` → `develop`';
                }
                return null;
            },
            cli_execute_command: function(args) {
                commands.push(args.command);
                if (args.command === 'git branch --show-current') return 'bug/PROJ-123\n';
                if (args.command.indexOf('git ls-remote --heads origin bug/PROJ-123') === 0) {
                    return '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/bug/PROJ-123\n';
                }
                if (args.command.indexOf('git check-ignore') === 0) {
                    // gh-683 probe: not-ignored repo — check-ignore exits 1,
                    // the exclusion pathspecs must stay in the rework add.
                    throw new Error('Command execution failed (exit code 1)');
                }
                return '';
            }
        });

        mod.commitAndPush('PROJ-123', baseConfig(), {});

        var addCall = commands.filter(function(c) { return c.indexOf('git add . --') === 0; })[0];
        assert.ok(addCall, 'staging command executed — commands: ' + JSON.stringify(commands));
        assert.contains(addCall, ':!.dmtools/credential-helper.log',
            'credential-serving trace never staged');
        assert.contains(addCall, ':!.dmtools/fa-trace.log', 'fa trace log never staged');
        assert.contains(addCall, ':!.dmtools/run-output.txt', 'fa run output never staged');
        assert.contains(addCall, ':!.dmtools/stall-capture.log', 'stall capture never staged');
        assert.contains(addCall, ':!.dmtools/fa-sessions', 'session store never staged');
        assert.contains(addCall, ':!.dmtools-session-output.log',
            'timer CLI-stdout snapshot never staged');
        // gh-1511: the close-out probe (`git ls-files -- .dmtools/plan-snapshot.md`)
        // is separate cleanup traffic — scope this pin to the runtime-artifact
        // listing (its argument list names the untrack list head).
        var rmCalls = commands.filter(function(c) {
            return c.indexOf('git ls-files -- ') === 0 && c.indexOf('.dmtools/credential-helper.log') !== -1;
        });
        assert.equal(rmCalls.length, 1, 'exactly one untrack-cleanup command');
        assert.contains(rmCalls[0], '.dmtools/credential-helper.log',
            'already-tracked credential-helper.log is untracked (poisoned-branch self-heal)');
        assert.contains(rmCalls[0], '.dmtools/fa-sessions',
            'session store untracked too — untrack list must not drift from staging exclusions (gh-628)');
        var closeoutProbes = commands.filter(function(c) { return c === 'git ls-files -- .dmtools/plan-snapshot.md'; });
        assert.equal(closeoutProbes.length, 1,
            'exactly one plan-snapshot close-out probe (untracked here → no rm, no close-out commit)');
    });
});

// ── gh-1511: plan-snapshot close-out on the rework push ─────────────────────
// The dev leg strips the committed plan snapshot before cutting the PR, but
// branches that already carry it (PRs opened before that fix, legs that
// skipped the close-out) are healed on the first rework push: the probe-rm-
// commit sequence runs before staging and the close-out commit rides the
// regular rework push. Best-effort by contract — a git failure warns and the
// rework proceeds, never blocks.

suite('pushReworkChanges > plan-snapshot close-out (gh-1511)', function() {

    var SNAPSHOT = '.dmtools/plan-snapshot.md';
    // removePlanSnapshotQuietly touches no dmtools global beyond console — a
    // bare loaded module is enough for the direct tests below.
    var pushRework = loadPushReworkChangesForCommitAndPush({});

    test('removePlanSnapshotQuietly: tracked snapshot → probe, rm -f, close-out commit, log line', function() {
        var commands = [];
        var logs = [];
        var origLog = console.log;
        console.log = function(msg) { logs.push(String(msg)); };
        try {
            pushRework.removePlanSnapshotQuietly(function(command) {
                commands.push(command);
                if (command.indexOf('git ls-files -- ') === 0) return SNAPSHOT;
                return '';
            }, 'PROJ-123');
        } finally {
            console.log = origLog;
        }
        assert.deepEqual(commands, [
            'git ls-files -- ' + SNAPSHOT,
            'git rm -f -- ' + SNAPSHOT,
            'git commit -m "PROJ-123: plan done" -- ' + SNAPSHOT
        ], 'probe → rm -f → pathspec-limited close-out commit, in order');
        assert.ok(logs.some(function(l) { return l.indexOf('Removed the plan snapshot from the PR branch') !== -1; }),
            'the close-out is visible in the leg log');
    });

    test('removePlanSnapshotQuietly: untracked snapshot → one probe, no rm, no commit', function() {
        var commands = [];
        pushRework.removePlanSnapshotQuietly(function(command) {
            commands.push(command);
            return '';
        }, 'PROJ-123');
        assert.equal(commands.length, 1, 'only the probe ran');
        assert.equal(commands[0], 'git ls-files -- ' + SNAPSHOT);
    });

    test('removePlanSnapshotQuietly: git failure → warn only, never throws', function() {
        var warns = [];
        var origWarn = console.warn;
        console.warn = function(msg) { warns.push(String(msg)); };
        try {
            pushRework.removePlanSnapshotQuietly(function() {
                throw new Error('git exploded');
            }, 'PROJ-123');
        } finally {
            console.warn = origWarn;
        }
        assert.ok(warns.some(function(w) { return w.indexOf('Plan snapshot close-out skipped (non-fatal)') !== -1; }),
            'the failure is warned, not swallowed silently');
    });

    test('commitAndPush: branch carrying the snapshot → close-out commit staged before git add', function() {
        var commands = [];
        var mod = loadPushReworkChangesForCommitAndPush({
            file_read: function(args) {
                if (args.path.indexOf('pr_info.md') !== -1) {
                    return '**Branch**: `bug/PROJ-123` → `develop`';
                }
                return null;
            },
            cli_execute_command: function(args) {
                commands.push(args.command);
                if (args.command === 'git branch --show-current') return 'bug/PROJ-123\n';
                if (args.command.indexOf('git ls-remote --heads origin bug/PROJ-123') === 0) {
                    return '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/bug/PROJ-123\n';
                }
                if (args.command === 'git ls-files -- ' + SNAPSHOT) return SNAPSHOT;
                return '';
            }
        });

        mod.commitAndPush('PROJ-123', baseConfig(), {});

        var rmIdx = commands.indexOf('git rm -f -- ' + SNAPSHOT);
        var closeoutCommitIdx = commands.indexOf('git commit -m "PROJ-123: plan done" -- ' + SNAPSHOT);
        var addIdx = commands.findIndex(function(c) { return c.indexOf('git add . --') === 0; });
        assert.ok(rmIdx !== -1, 'the snapshot is removed from the PR branch');
        assert.ok(closeoutCommitIdx !== -1, 'the close-out commit carries the protocol subject');
        assert.ok(addIdx !== -1, 'staging still runs');
        assert.ok(rmIdx < addIdx && closeoutCommitIdx < addIdx,
            'the close-out lands BEFORE staging, so the rework push carries the removal');
    });

});

// ── action(): rework_setup_failed.md guard (issue #310) ──────────────────────
// preCliReworkSetup.js writes input/<ticketKey>/rework_setup_failed.md (via
// failSetup()) when it could not find/checkout a PR for the ticket, e.g. "no PR
// found for ticket". pushReworkChanges must detect that marker BEFORE calling
// commitAndPush()/resumeAgent() — retrying the CLI cannot fix a missing PR, and
// in the observed incident retrying instead led the CLI agent to fabricate a
// fake pr_info.md just to slip past the "refuse to commit on base branch" guard.

// gh-969 ratchet: opt() keeps loadPushReworkChangesForAction under its
// baseline CRAP — every `(opts && opts.x) || default` site costs 2 decisions,
// the accessor costs none at the call site.
function opt(opts, key) {
    return (opts && opts[key]) || null;
}

// ── gh-1200 CRAP refactor: named builder units for the action loader ────────
// The branchy default mocks below used to fold their decisions into
// loadPushReworkChangesForAction's CRAP; each is now a small named helper
// with identical behavior, pinned by the characterization suite that ships
// with this refactor ('pushRework action loader builders (gh-1200)').

/** Default CLI session: branch probe + probed-branch ls-remote echo, rest ''. */
function pushReworkDefaultCli(cliCommands, args) {
    cliCommands.push(args.command);
    if (args.command === 'git branch --show-current') return 'bug/PROJ-123\n';
    if (args.command.indexOf('git ls-remote --heads origin') === 0) {
        // gh-912: echo the PROBED branch — the strict ref-line parser
        // matches refs/heads/<probed> exactly, so a fixed bug/PROJ-123
        // ref line would (correctly) read as "other branch absent".
        var probedBranch = args.command.substring('git ls-remote --heads origin '.length);
        return '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/' + probedBranch + '\n';
    }
    return '';
}

/** Default file_read: setup-failed marker must look missing; pr_info is the fixture. */
function pushReworkDefaultFileRead(args) {
    var p = args && (args.path || args);
    if (p && p.indexOf('rework_setup_failed.md') !== -1) {
        throw new Error('File does not exist');
    }
    if (p && p.indexOf('pr_info.md') !== -1) {
        return '**Branch**: `bug/PROJ-123` → `develop`';
    }
    return null;
}

/** formatTemplate parity: {var} substitution, unknown vars keep the token. */
function pushReworkFormatTemplate(template, vars) {
    return template.replace(/\{(\w+)\}/g, function(m, key) {
        return (vars && vars[key] !== undefined) ? vars[key] : m;
    });
}

/** SCM stub: happy-path PR fixture page, overridable via opts.scm (merged in). */
function pushReworkScm(opts) {
    // Default fixture: the jira-shaped ticket's own PR is in the listPrs page
    // (title/branch contain the key) — the normal happy-path shape. Before the
    // PR-LOOKUP-FAILED hardening this defaulted to [] and the happy-path
    // regression below passed only BECAUSE of the old silent skip; the lookup
    // failure path now fails loudly by design and needs its own test.
    return Object.assign({
        listPrs: function() {
            return [{
                number: 123,
                title: 'PROJ-123: rework fix',
                head: { ref: 'bug/PROJ-123' },
                html_url: 'https://github.com/IstiN/dmtools-agents/pull/123'
            }];
        },
        getRemoteRepoInfo: function() { return { owner: 'IstiN', repo: 'dmtools-agents' }; }
    }, opt(opts, 'scm') || {});
}

/** feedbackLoop stub: opts override or green defaults, always resume-capturing. */
function pushReworkFeedbackLoop(opts, resumeAgentCalls) {
    var fl = opt(opts, 'feedbackLoop') || {
        runQualityGates: function() { return { success: true }; },
        runPolicyGates: function() { return { success: true }; },
        runPostPublishGates: function() { return { success: true }; },
        resumeAgent: function() { return { attempted: false }; }
    };
    var innerResume = fl.resumeAgent;
    fl.resumeAgent = function(args) {
        resumeAgentCalls.push(args);
        return innerResume(args);
    };
    return fl;
}

function pushReworkStagedDiffStat(opts) {
    return opt(opts, 'stagedDiffStat') || function() { return 'M file.txt\n'; };
}

function pushReworkAutoStart(opts) {
    return opt(opts, 'autoStart') || {
        triggerSmIfIdle: function() {},
        triggerConfiguredWorkflowForTicket: function() { return false; }
    };
}

function pushReworkOutputFiles(opts) {
    return opt(opts, 'outputFiles') || { readOutputFile: function() { return null; } };
}

function loadPushReworkChangesForAction(mocks, opts) {
    var jiraPostCommentCalls = [];
    var jiraMoveToStatusCalls = [];
    var resumeAgentCalls = [];
    var cliCommands = [];

    var scm = pushReworkScm(opts);

    var defaultMocks = {
        cli_execute_command: function(args) {
            return pushReworkDefaultCli(cliCommands, args);
        },
        file_read: pushReworkDefaultFileRead,
        jira_post_comment: function(args) { jiraPostCommentCalls.push(args); },
        jira_move_to_status: function(args) { jiraMoveToStatusCalls.push(args); },
        jira_remove_label: function() {},
        jira_assign_ticket_to: function() {}
    };

    var mergedMocks = Object.assign({}, defaultMocks, mocks || {});

    var mod = loadModule(
        'js/pushReworkChanges.js',
        makeRequire({
            './common/labelList.js': loadModule('js/common/labelList.js', makeRequire({}), {}),
            './common/prLookup.js': loadModule('js/common/prLookup.js', makeRequire({}), {}),
            './common/prTerminalState.js': loadModule('js/common/prTerminalState.js'),
            './common/toolchainSummary.js': { withToolchainLine: stubToolchainLine },
            './common/gitStaging.js': gitStagingModule,
            './common/developmentModePlan.js': developmentModePlanShared,
            './forkCheckout.js': forkCheckoutModule,
            './configLoader.js': {
                loadProjectConfig: function() { return baseConfig(opt(opts, 'config')); },
                resolveInstructions: function(role, k, cfg) {
                    return { jobParamPatch: (cfg && cfg.patch) ? cfg.patch : {} };
                },
                formatTemplate: pushReworkFormatTemplate
            },
            './common/scm.js': { createScm: function() { return scm; } },
            './common/submodules.js': { pushManagedSubmodules: function() {} },
            './common/pullRequest.js': Object.assign({}, PR_HELPER_REAL, {
                readStagedDiffStat: pushReworkStagedDiffStat(opts),
                syncBranchWithBase: function() { return { success: true, updated: false }; }
            }),
            './common/githubHelpers.js': githubHelpersModule,
            './common/prTerminalState.js': loadModule('js/common/prTerminalState.js'),
            './common/feedbackLoop.js': pushReworkFeedbackLoop(opts, resumeAgentCalls),
            './common/autoStart.js': pushReworkAutoStart(opts),
            './common/outputFiles.js': pushReworkOutputFiles(opts),
            './config.js': configModule,
            './common/trackers.js': makeTrackersModule(mergedMocks),
            './cacheToReleases.js': { action: function() {} },
            './common/tokenUsageComment.js': opt(opts, 'tokenUsageComment') || stubTokenUsageComment
        ,
            './common/ticketKeyShapes.js': ticketKeyShapesModule,
            './common/commentMarkup.js': commentMarkupModule,
            './common/reworkLoopGuard.js': loadModule('js/common/reworkLoopGuard.js', makeRequire({
                './machineAuthor.js': machineAuthorReal(),
                './reviewVerdicts.js': reviewVerdictsReal()
            })),
            './common/ciViolations.js': loadModule('js/common/ciViolations.js')
        }),
        mergedMocks
    );

    return {
        mod: mod,
        jiraPostCommentCalls: jiraPostCommentCalls,
        jiraMoveToStatusCalls: jiraMoveToStatusCalls,
        resumeAgentCalls: resumeAgentCalls,
        cliCommands: cliCommands
    };
}

// ── gh-1200 characterization: the extracted action-loader builders ──────────

suite('pushRework action loader builders (characterization, gh-1200)', function() {

    test('pushReworkDefaultCli: branch probe, probed-branch ls-remote echo, default empty', function() {
        var commands = [];
        assert.equal(pushReworkDefaultCli(commands, { command: 'git branch --show-current' }), 'bug/PROJ-123\n');
        assert.equal(pushReworkDefaultCli(commands, { command: 'git ls-remote --heads origin bug/PROJ-123' }),
            '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/bug/PROJ-123\n');
        assert.equal(pushReworkDefaultCli(commands, { command: 'git ls-remote --heads origin other-branch' }),
            '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/other-branch\n',
            'the PROBED branch is echoed, not a fixed bug/PROJ-123 ref');
        assert.equal(pushReworkDefaultCli(commands, { command: 'git status' }), '');
        assert.deepEqual(commands, ['git branch --show-current',
            'git ls-remote --heads origin bug/PROJ-123',
            'git ls-remote --heads origin other-branch', 'git status'], 'commands recorded');
    });

    test('pushReworkDefaultFileRead: setup-failed marker reads as missing; pr_info served; else null', function() {
        var thrown = null;
        try { pushReworkDefaultFileRead({ path: 'input/PROJ-123/rework_setup_failed.md' }); } catch (e) { thrown = e; }
        assert.ok(thrown, 'rework_setup_failed.md must look missing');
        assert.contains(String(thrown && thrown.message), 'File does not exist');
        assert.equal(pushReworkDefaultFileRead({ path: 'input/PROJ-123/pr_info.md' }),
            '**Branch**: `bug/PROJ-123` → `develop`');
        assert.equal(pushReworkDefaultFileRead({ path: 'input/PROJ-123/notes.md' }), null);
        assert.equal(pushReworkDefaultFileRead('some/pr_info.md'), '**Branch**: `bug/PROJ-123` → `develop`',
            'bare-string path form supported');
    });

    test('pushReworkFormatTemplate: substitutes known vars, keeps unknown tokens', function() {
        assert.equal(pushReworkFormatTemplate('hi {name}, ticket {key}', { name: 'ai', key: 'P-1' }),
            'hi ai, ticket P-1');
        assert.equal(pushReworkFormatTemplate('hi {missing}', {}), 'hi {missing}');
        assert.equal(pushReworkFormatTemplate('hi {missing}', undefined), 'hi {missing}');
    });

    test('pushReworkScm: happy-path defaults; opts.scm entries win per key', function() {
        var dflt = pushReworkScm({});
        assert.equal(dflt.listPrs()[0].number, 123);
        assert.deepEqual(dflt.getRemoteRepoInfo(), { owner: 'IstiN', repo: 'dmtools-agents' });
        var custom = pushReworkScm({ scm: { listPrs: function() { return [{ number: 9 }]; } } });
        assert.equal(custom.listPrs()[0].number, 9, 'override wins');
        assert.deepEqual(custom.getRemoteRepoInfo(), { owner: 'IstiN', repo: 'dmtools-agents' },
            'non-overridden defaults stay');
    });

    test('pushReworkFeedbackLoop: green defaults by default, capture wrapper always records', function() {
        var calls = [];
        var fl = pushReworkFeedbackLoop({}, calls);
        assert.deepEqual(fl.runQualityGates(), { success: true });
        assert.deepEqual(fl.runPolicyGates(), { success: true });
        assert.deepEqual(fl.runPostPublishGates(), { success: true });
        assert.deepEqual(fl.resumeAgent({ stage: 's1' }), { attempted: false });
        assert.deepEqual(calls, [{ stage: 's1' }]);

        var calls2 = [];
        var custom = pushReworkFeedbackLoop({
            feedbackLoop: { resumeAgent: function() { return { attempted: true, stage: 'x' }; } }
        }, calls2);
        assert.deepEqual(custom.resumeAgent({ stage: 's2' }), { attempted: true, stage: 'x' },
            'the provided resumeAgent decides the result');
        assert.deepEqual(calls2, [{ stage: 's2' }]);
    });

    test('pushReworkStagedDiffStat / AutoStart / OutputFiles: default vs opts override', function() {
        assert.equal(pushReworkStagedDiffStat({})(), 'M file.txt\n');
        assert.equal(pushReworkStagedDiffStat({ stagedDiffStat: function() { return 'X'; } })(), 'X');
        assert.equal(pushReworkAutoStart({}).triggerConfiguredWorkflowForTicket(), false);
        assert.equal(pushReworkAutoStart({ autoStart: { triggerConfiguredWorkflowForTicket: function() { return true; } } })
            .triggerConfiguredWorkflowForTicket(), true);
        assert.equal(pushReworkOutputFiles({}).readOutputFile('p'), null);
        assert.equal(pushReworkOutputFiles({ outputFiles: { readOutputFile: function() { return 'hit'; } } })
            .readOutputFile('p'), 'hit');
    });
});

suite('pushReworkChanges.action — rework_setup_failed.md guard (#310)', function() {

    test('skips commitAndPush and resumeAgent, posts a Jira comment, when rework_setup_failed.md exists', function() {
        var loaded = loadPushReworkChangesForAction({
            file_read: function(args) {
                var p = args && (args.path || args);
                if (p && p.indexOf('rework_setup_failed.md') !== -1) {
                    return '# Rework Setup Failed\n\nNo Pull Request found for ticket PROJ-123. Cannot start rework without an existing PR.\n';
                }
                return null;
            }
        });

        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: 'Some fix summary that would have been pushed.'
        });

        assert.equal(result.success, true, 'should be a handled outcome, not a hard failure');
        assert.equal(result.path, 'rework-setup-already-failed');

        assert.equal(
            loaded.cliCommands.filter(function(c) { return c.indexOf('git commit') !== -1; }).length, 0,
            'must never commit when rework setup already failed'
        );
        assert.equal(
            loaded.cliCommands.filter(function(c) { return c.indexOf('git push') !== -1; }).length, 0,
            'must never push when rework setup already failed'
        );
        assert.equal(loaded.resumeAgentCalls.length, 0, 'must NOT trigger a CLI retry — a missing PR cannot be fixed by retrying');

        assert.equal(loaded.jiraPostCommentCalls.length, 1, 'exactly one Jira comment explaining the skip');
        assert.contains(loaded.jiraPostCommentCalls[0].comment, 'Rework Push Skipped');
        assert.contains(loaded.jiraPostCommentCalls[0].comment, 'No Pull Request found for ticket PROJ-123');

        assert.equal(loaded.jiraMoveToStatusCalls.length, 0, 'must not reach the normal "move to In Review" step');
    });

    test('regression: normal commit/push flow is unchanged when rework_setup_failed.md does NOT exist', function() {
        var loaded = loadPushReworkChangesForAction({});

        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: 'Some fix summary that should be pushed normally.'
        });

        assert.equal(result.success, true);
        assert.notEqual(result.path, 'rework-setup-already-failed');
        assert.equal(result.branchName, 'bug/PROJ-123');

        assert.ok(
            loaded.cliCommands.filter(function(c) { return c.indexOf('git commit') !== -1; }).length >= 1,
            'should still commit staged changes'
        );
        assert.ok(
            loaded.cliCommands.filter(function(c) { return c.indexOf('git push -u origin bug/PROJ-123') !== -1; }).length >= 1,
            'should still push to the PR branch'
        );
        assert.equal(loaded.resumeAgentCalls.length, 0);

        assert.ok(
            loaded.jiraMoveToStatusCalls.some(function(c) { return c.statusName === 'In Review'; }),
            'should still move the ticket to In Review as before'
        );
    });
});

suite('pushReworkChanges.action — input folder from params.inputFolderPath', function() {

    // On a GitHub-tracker deployment dmtools names the input folder after the router key
    // (input/gh-5) while the ticket key is owner/repo#5. Reading input/<ticketKey>/pr_info.md
    // found nothing, so a finished rework was refused at push time and lost.
    function strictFileRead(folder) {
        return function(args) {
            var p = args && (args.path || args);
            if (p === folder + '/rework_setup_failed.md') throw new Error('File does not exist');
            if (p === folder + '/pr_info.md') return '**Branch**: `bug/PROJ-123` → `develop`';
            return null;
        };
    }

    test('reads pr_info.md from the folder dmtools created, not from input/<ticketKey>', function() {
        var loaded = loadPushReworkChangesForAction({ file_read: strictFileRead('input/gh-123') });

        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            inputFolderPath: '/home/runner/work/repo/repo/input/gh-123',
            response: 'Conflicts resolved.'
        });

        assert.equal(result.success, true, result.error);
        assert.equal(result.branchName, 'bug/PROJ-123');
        assert.ok(
            loaded.cliCommands.filter(function(c) { return c.indexOf('git push -u origin bug/PROJ-123') !== -1; }).length >= 1,
            'the rework is pushed to the PR branch'
        );
    });

    test('derives input/gh-N from a GitHub key when the runtime passes no inputFolderPath', function() {
        // The Java runtime passes inputFolderPath to pre-CLI actions only; the post-action must
        // find the folder the runtime named after the router key on its own.
        var loaded = loadPushReworkChangesForAction({ file_read: strictFileRead('input/gh-5') });

        loaded.mod.action({
            ticket: { key: 'acme/widgets#5', fields: { labels: [] } },
            response: 'Conflicts resolved.'
        });

        // The PR-lookup that follows the push needs a PR fixture for this key; what this test
        // pins is that the PR branch was read from input/gh-5 and the rework was pushed.
        assert.ok(
            loaded.cliCommands.filter(function(c) { return c.indexOf('git push -u origin bug/PROJ-123') !== -1; }).length >= 1,
            'the rework is pushed to the PR branch read from input/gh-5/pr_info.md'
        );
    });

    test('falls back to input/<ticketKey> for a non-GitHub key when the runtime passes no inputFolderPath', function() {
        var loaded = loadPushReworkChangesForAction({ file_read: strictFileRead('input/PROJ-123') });

        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: 'Conflicts resolved.'
        });

        assert.equal(result.success, true, result.error);
        assert.equal(result.branchName, 'bug/PROJ-123');
    });

    test('falls back to the legacy input/<ticketKey> for a GitHub key (Dart runtime, older runtimes)', function() {
        // The Dart runtime pins metadata.contextId to the raw key and creates input/<contextId>/,
        // so the folder is input/acme/widgets#5, not the Java runtime's input/gh-5.
        var loaded = loadPushReworkChangesForAction({ file_read: strictFileRead('input/acme/widgets#5') });

        loaded.mod.action({
            ticket: { key: 'acme/widgets#5', fields: { labels: [] } },
            response: 'Conflicts resolved.'
        });

        assert.ok(
            loaded.cliCommands.filter(function(c) { return c.indexOf('git push -u origin bug/PROJ-123') !== -1; }).length >= 1,
            'the rework is pushed to the PR branch read from the legacy input/acme/widgets#5/pr_info.md'
        );
    });

    test('an explicit inputFolderPath without the setup context falls through to the derived folder', function() {
        var loaded = loadPushReworkChangesForAction({ file_read: strictFileRead('input/PROJ-123') });

        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            inputFolderPath: '/home/runner/work/repo/repo/input/stale',
            response: 'Conflicts resolved.'
        });

        assert.equal(result.success, true, result.error);
        assert.equal(result.branchName, 'bug/PROJ-123');
    });

    test('with no folder holding the setup context the error names the first candidate', function() {
        var loaded = loadPushReworkChangesForAction({ file_read: strictFileRead('input/nowhere') });

        var result = loaded.mod.action({
            ticket: { key: 'acme/widgets#5', fields: { labels: [] } },
            response: 'Conflicts resolved.'
        });

        assert.equal(result.success, false);
        assert.ok(String(result.error).indexOf('input/gh-5/pr_info.md') !== -1, result.error);
    });
});

suite('pushReworkChanges.action — tracker provider dispatch (#414)', function() {

    test('github provider: ticket operations dispatch to github_* tools, jira_* stay untouched', function() {
        var ghCommentCalls = [];
        var ghRemoveLabelCalls = [];
        var jiraPostCommentCalls = [];

        var loaded = loadPushReworkChangesForAction(
            {
                file_read: function(args) {
                    var p = args && (args.path || args);
                    if (p && p.indexOf('rework_setup_failed.md') !== -1) {
                        return '# Rework Setup Failed\n\nNo Pull Request found for ticket.';
                    }
                    return null;
                },
                github_create_comment: function(args) { ghCommentCalls.push(args); return '{}'; },
                github_remove_label: function(args) { ghRemoveLabelCalls.push(args); return '{}'; },
                jira_post_comment: function(args) { jiraPostCommentCalls.push(args); }
            },
            {
                config: {
                    repository: { owner: 'IstiN', repo: 'fah-git-test' }
                }
            }
        );

        var result = loaded.mod.action({
            ticket: { key: 'IstiN/fah-git-test#42', fields: { labels: [] } },
            response: 'Fix summary',
            customParams: {
                trackerProvider: 'github',
                removeLabel: 'sm_rework_triggered'
            }
        });

        assert.equal(result.success, true, 'should be a handled outcome, not a hard failure');
        assert.equal(result.path, 'rework-setup-already-failed');

        assert.equal(jiraPostCommentCalls.length, 0, 'no jira_* tool must be called on a github deployment');
        assert.ok(
            ghCommentCalls.some(function(c) { return c.pullRequestId === 42; }),
            'expected github_create_comment with the issue number, got: ' + JSON.stringify(ghCommentCalls)
        );
        assert.ok(
            ghCommentCalls.some(function(c) {
                return typeof c.text === 'string' && c.text.indexOf('Rework Push Skipped') !== -1;
            }),
            'the setup-failed comment should be posted through the github provider'
        );
        assert.deepEqual(ghRemoveLabelCalls[0], {
            label: 'sm_rework_triggered',
            key: 'IstiN/fah-git-test#42',
            owner: 'IstiN',
            repo: 'fah-git-test',
            number: 42
        });
    });
});

// ── action(): resumeAgent exception safety ───────────────────────────────────
// feedbackLoop.resumeAgent() shells out (mkdir/bash/run-agent.sh --continue) and
// can itself throw (e.g. blocked by a misconfigured CLI_ALLOWED_COMMANDS whitelist). Every
// call site wraps it via tryResumeAgent() so that failure is treated the same as
// { attempted: false } instead of propagating and skipping the honest error-comment fallback.

function loadPushReworkChangesForResumeSafety(mocks, feedbackLoopOverrides) {
    var mergedMocks = Object.assign({
        cli_execute_command: function() { return ''; },
        file_read: function() { return null; },
        jira_post_comment: function() {},
        jira_move_to_status: function() {},
        jira_remove_label: function() {},
        jira_assign_ticket_to: function() {}
    }, mocks || {});

    return loadModule(
        'js/pushReworkChanges.js',
        makeRequire({
            './common/labelList.js': loadModule('js/common/labelList.js', makeRequire({}), {}),
            './common/prLookup.js': loadModule('js/common/prLookup.js', makeRequire({}), {}),
            './common/prTerminalState.js': loadModule('js/common/prTerminalState.js'),
            './common/toolchainSummary.js': { withToolchainLine: stubToolchainLine },
            './common/gitStaging.js': gitStagingModule,
            './common/developmentModePlan.js': developmentModePlanShared,
            './forkCheckout.js': forkCheckoutModule,
            './configLoader.js': configLoaderModule,
            './common/scm.js': { createScm: function() { return {}; } },
            './common/submodules.js': { pushManagedSubmodules: function() {} },
            './common/pullRequest.js': PR_HELPER_REAL,
            './common/githubHelpers.js': githubHelpersModule,
            './common/feedbackLoop.js': Object.assign({
                runQualityGates: function() { return { success: true }; },
                runPolicyGates: function() { return { success: true }; },
                runPostPublishGates: function() { return { success: true }; },
                resumeAgent: function() { return { attempted: false }; }
            }, feedbackLoopOverrides || {}),
            './common/autoStart.js': { triggerSmIfIdle: function() {}, triggerConfiguredWorkflowForTicket: function() {} },
            './common/outputFiles.js': { readOutputFile: function() { return null; } },
            './config.js': configModule,
            './common/trackers.js': makeTrackersModule(mergedMocks),
            './cacheToReleases.js': { action: function() {} },
            './common/tokenUsageComment.js': stubTokenUsageComment
        ,
            './common/ticketKeyShapes.js': ticketKeyShapesModule,
            './common/commentMarkup.js': commentMarkupModule,
            './common/reworkLoopGuard.js': loadModule('js/common/reworkLoopGuard.js', makeRequire({
                './machineAuthor.js': machineAuthorReal(),
                './reviewVerdicts.js': reviewVerdictsReal()
            })),
            './common/ciViolations.js': loadModule('js/common/ciViolations.js')
        }),
        mergedMocks
    );
}

suite('pushReworkChanges.action — resumeAgent exception safety', function() {

    test('still posts an honest error comment when feedbackLoop.resumeAgent itself throws (e.g. blocked by CLI_ALLOWED_COMMANDS)', function() {
        var comments = [];
        var mod = loadPushReworkChangesForResumeSafety(
            {
                jira_post_comment: function(args) { comments.push(args); }
            },
            {
                // Simulates an unrelated, unexpected failure reaching the outer catch.
                runQualityGates: function() { throw new Error('simulated unexpected pre-push failure'); },
                // Simulates the real-world bug: the feedback loop's own self-invocation gets
                // blocked by a misconfigured CLI_ALLOWED_COMMANDS whitelist and throws instead
                // of returning { attempted: false }.
                resumeAgent: function() { throw new Error('Security violation: Command not whitelisted: bash'); }
            }
        );

        var result = mod.action({
            ticket: { key: 'TS-3', fields: { summary: 'Rework fix', description: '', labels: [] } },
            metadata: { contextId: 'pr_rework' },
            response: 'Some fix summary text that is long enough to be a meaningful rework summary.',
            customParams: {}
        });

        // The bug this guards against: an uncaught throw from resumeAgent used to be swallowed
        // by the outer try/catch around the reset logic itself, skipping jira_post_comment
        // entirely — the job would return { success: false } but the ticket would show no
        // comment at all, leaving it silently stuck with no explanation.
        assert.equal(result.success, false);
        assert.equal(comments.length, 1, 'an honest error comment must still be posted even though resumeAgent threw');
        assert.contains(comments[0].comment, 'Rework Workflow Error');
    });
});

suite('pushReworkChanges — no-op rework token guard (2026-09-21, epam/dmtools-dart #194)', function() {

    var HEAD = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    var VERDICT_SHA = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

    function prFixture() {
        return { number: 194, title: 'epam/dmtools-dart#191 parity follow-up', head: { ref: 'ai/gh-191', sha: HEAD } };
    }

    function reviewScm(reviews) {
        return { listReviews: function() { return reviews; } };
    }

    test('headMovedSinceLastReview: false when the last verdict covers the current head', function() {
        var loaded = loadPushReworkChangesModule({});
        var verdict = reviewScm([
            { state: 'CHANGES_REQUESTED', commit_id: VERDICT_SHA, submitted_at: '2026-09-21T18:45:00Z' },
            { state: 'CHANGES_REQUESTED', commit_id: HEAD, submitted_at: '2026-09-21T18:58:00Z' }
        ]);
        assert.equal(loaded.mod.headMovedSinceLastReview(verdict, prFixture()), false,
            'a rework that pushed nothing must NOT buy a fresh LLM review of the same head');
    });

    test('headMovedSinceLastReview: true when fixes landed after the verdict', function() {
        var loaded = loadPushReworkChangesModule({});
        var verdict = reviewScm([
            { state: 'CHANGES_REQUESTED', commit_id: VERDICT_SHA, submitted_at: '2026-09-21T18:58:00Z' }
        ]);
        assert.equal(loaded.mod.headMovedSinceLastReview(verdict, prFixture()), true);
    });

    test('headMovedSinceLastReview: PENDING/DISMISSED reviews are not the verdict', function() {
        var loaded = loadPushReworkChangesModule({});
        var verdict = reviewScm([
            { state: 'CHANGES_REQUESTED', commit_id: VERDICT_SHA, submitted_at: '2026-09-21T18:45:00Z' },
            { state: 'PENDING', commit_id: HEAD, submitted_at: '2026-09-21T18:50:00Z' }
        ]);
        assert.equal(loaded.mod.headMovedSinceLastReview(verdict, prFixture()), true,
            'only concluded verdicts (CHANGES_REQUESTED/APPROVED) pin the reviewed head');
    });

    test('headMovedSinceLastReview: true with no concluded reviews and when the probe throws (fail-open)', function() {
        var loaded = loadPushReworkChangesModule({});
        assert.equal(loaded.mod.headMovedSinceLastReview(reviewScm([]), prFixture()), true);
        assert.equal(loaded.mod.headMovedSinceLastReview(reviewScm(null), prFixture()), true);
        assert.equal(loaded.mod.headMovedSinceLastReview({ listReviews: function() { throw new Error('api down'); } }, prFixture()), true);
        assert.equal(loaded.mod.headMovedSinceLastReview(reviewScm([]), null), true, 'no PR at all → fail-open');
    });

    // gh-1230 CRAP: every branchy mock closure below is a named inner
    // function declaration, so the fixture factory and each mock are measured
    // as separate small functions (behaviour unchanged).
    function actionFixture(opts) {
        opts = opts || {};
        var cliCommandsRef = [];
        var ghAddLabelCalls = [];
        var ghRemoveLabelCalls = [];
        var reviewTriggers = [];
        var ghCommentBodies = [];
        function githubAddLabel(args) { ghAddLabelCalls.push(args); return '{}'; }
        function githubAddLabels(args) {
            (args.labels || []).forEach(function(l) { ghAddLabelCalls.push({ label: l, number: args.number }); });
            return '{}';
        }
        function githubRemoveLabel(args) { ghRemoveLabelCalls.push(args); return '{}'; }
        function githubCreateComment(args) { ghCommentBodies.push(args.body); return '{}'; }
        function cliRecorder(args) {
            cliCommandsRef.push(args.command);
            if (args.command === 'git branch --show-current') return 'ai/gh-191\n';
            if (args.command.indexOf('git ls-remote --heads origin') === 0) {
                return '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/ai/gh-191\n';
            }
            return '';
        }
        function fileReadRecorder(args) {
            var p2 = args && (args.path || args);
            if (p2 && p2.indexOf('rework_setup_failed.md') !== -1) {
                throw new Error('File does not exist');
            }
            if (p2 && p2.indexOf('pr_info.md') !== -1) {
                return '**Branch**: `ai/gh-191` → `main`';
            }
            return null;
        }
        function listPrs() {
            var p = prFixture();
            if (opts.prApproved) {
                p = Object.assign({}, p, { labels: [{ name: 'pr_approved' }, { name: 'ai_pr_reviewed' }] });
            }
            return [p];
        }
        function scmAddComment(n, body) { ghCommentBodies.push(body); }
        function listReviews() {
            return [{
                state: 'CHANGES_REQUESTED',
                commit_id: opts && opts.verdictOnHead ? HEAD : VERDICT_SHA,
                submitted_at: '2026-09-21T18:58:00Z'
            }];
        }
        function triggerSmIfIdle() {}
        function triggerConfiguredWorkflowForTicket(args) { reviewTriggers.push(args); return true; }
        var loaded = loadPushReworkChangesForAction(
            {
                github_add_label: githubAddLabel,
                github_add_labels: githubAddLabels,
                github_remove_label: githubRemoveLabel,
                github_create_comment: githubCreateComment,
                cli_execute_command: cliRecorder,
                file_read: fileReadRecorder
            },
            {
                config: { repository: { owner: 'epam', repo: 'dmtools-dart' } },
                scm: {
                    listPrs: listPrs,
                    addComment: scmAddComment,
                    listReviews: listReviews
                },
                autoStart: {
                    triggerSmIfIdle: triggerSmIfIdle,
                    triggerConfiguredWorkflowForTicket: triggerConfiguredWorkflowForTicket
                }
            }
        );
        return {
            loaded: loaded,
            ghAddLabelCalls: ghAddLabelCalls,
            ghRemoveLabelCalls: ghRemoveLabelCalls,
            ghCommentBodies: ghCommentBodies,
            reviewTriggers: reviewTriggers,
            run: function() {
                return loaded.mod.action({
                    ticket: { key: 'epam/dmtools-dart#191', fields: { labels: [] } },
                    response: 'Fix summary long enough to be a meaningful rework completion summary.',
                    customParams: {
                        trackerProvider: 'github',
                        autoStartReview: true,
                        autoStartReviewConfigFile: 'pr_review.json'
                    }
                });
            }
        };
    }

    test('action: no-op rework keeps ai_pr_reviewed, re-arms agent:rework, starts NO re-review', function() {
        var fx = actionFixture({ verdictOnHead: true });
        var result = fx.run();

        assert.equal(result.success, true);
        assert.ok(
            fx.ghAddLabelCalls.some(function(c) { return c.label === 'agent:rework'; }),
            'the ticket must go straight back to rework (cheap convergence, no reviewer pass)'
        );
        assert.ok(
            !fx.ghRemoveLabelCalls.some(function(c) { return c.label === 'ai_pr_reviewed'; }),
            'the ai_pr_reviewed latch must be KEPT — the standing verdict still covers this head'
        );
        assert.equal(fx.reviewTriggers.length, 0,
            'no LLM re-review may be started for an unchanged head (token guard)');
    });

    test('action: STICKY APPROVAL (owner rule 2026-09-21) — rework on an approved PR never arms a re-review', function() {
        // Live (dart #194): infra-red re-armed rework; the rework finished
        // with a moved head (ci-restart empty commit) and the completion
        // path cleared ai_pr_reviewed + armed agent:review — a third review
        // dispatched on a pr_approved PR. Sticky approval must beat every
        // fresh-review arm, even with the head moved.
        var fx = actionFixture({ verdictOnHead: false, prApproved: true });
        var result = fx.run();

        assert.equal(result.success, true);
        assert.ok(
            !fx.ghRemoveLabelCalls.some(function(c) { return c.label === 'ai_pr_reviewed'; }),
            'the ai_pr_reviewed latch must be KEPT on an approved PR'
        );
        assert.equal(fx.reviewTriggers.length, 0,
            'autoStartReview must not fire — approval is sticky, no reviewer pass ever again');
        assert.ok(
            !fx.ghAddLabelCalls.some(function(c) { return c.label === 'agent:rework'; }),
            'no agent:rework re-arm — the head just re-validates and merges'
        );
        assert.ok(
            fx.ghCommentBodies.some(function(b) { return String(b).indexOf('sticky') !== -1; }),
            'the PR is told the loop re-validates and merges without a re-review'
        );
    });

    test('action: real rework (head moved) still clears the latch and starts the fresh review', function() {
        var fx = actionFixture({ verdictOnHead: false });
        var result = fx.run();

        assert.equal(result.success, true);
        assert.ok(
            fx.ghRemoveLabelCalls.some(function(c) { return c.label === 'ai_pr_reviewed'; }),
            'a genuine rework must arm a FRESH review as before');
        assert.equal(fx.reviewTriggers.length, 1,
            'the fresh review must be auto-started exactly once');
        assert.ok(
            !fx.ghAddLabelCalls.some(function(c) { return c.label === 'agent:rework'; }),
            'no agent:rework re-arm on the productive path'
        );
    });

    // gh-1230 CRAP characterization: the fixture's recording surfaces, pinned
    // on the head-moved flow (comment bodies, review trigger, latch removal).
    test('fixture characterization: head-moved flow records the comment/trigger surfaces', function() {
        var fx = actionFixture({ verdictOnHead: false });
        var result = fx.run();

        assert.equal(result.success, true);
        assert.ok(fx.ghCommentBodies.length >= 1, 'comment bodies recorded');
        assert.equal(fx.reviewTriggers.length, 1, 'exactly one review trigger recorded');
        assert.ok(
            fx.ghRemoveLabelCalls.some(function(c) { return c.label === 'ai_pr_reviewed'; }),
            'the ai_pr_reviewed latch is cleared when the verdict no longer covers the head');
        assert.ok(
            fx.ghCommentBodies.some(function(b) { return String(b).indexOf('Fix summary') !== -1; }),
            'the completion comment carries the rework summary');
    });
});

// ── fatal rework CLI failure must NOT be announced as completion ─────────────
// Live pathology 2026-09-29 (IstiN/flutter_agent_harness #1052 machine loop):
// a rework CLI command that exited non-zero (exit code 1) was announced as
// "✅ Rework Complete" because only interruption-class failures (timeout exit
// 124, missing output file) were detected. The loop then re-validated the
// never-fixed head forever. A fatal CLI failure must take the honest failure
// path: one resume attempt, then a failure comment + IN_REWORK reset — never
// a completion announcement.

suite('pushReworkChanges — fatal rework CLI failure (non-zero exit ≠ 124)', function() {

    test('isFailedCliReworkResponse: exit code 1 is fatal', function() {
        var loaded = loadPushReworkChangesForAction({});
        assert.equal(
            loaded.mod.isFailedCliReworkResponse(
                'CLI Command: ./run-agent.sh "/tmp/p.txt"\n'
                + 'Error: Command failed (exit code 1): ./run-agent.sh "/tmp/p.txt"\n'
                + 'Output:\n=== AGENT PROMPT START ===\n'),
            true, 'exit code 1 must classify as a fatal CLI failure');
    });

    test('isFailedCliReworkResponse: exit code 124 stays interruption-class', function() {
        var loaded = loadPushReworkChangesForAction({});
        assert.equal(
            loaded.mod.isFailedCliReworkResponse(
                'Error: Command failed (exit code 124): ./run-agent.sh'),
            false, '124 is the interrupted/timeout class — isInterruptedReworkResponse owns it');
    });

    test('isFailedCliReworkResponse: a normal summary is not fatal', function() {
        var loaded = loadPushReworkChangesForAction({});
        assert.equal(
            loaded.mod.isFailedCliReworkResponse('## Fix summary\n\nAll findings addressed.'),
            false, 'a completion summary must never classify as fatal');
        assert.equal(loaded.mod.isFailedCliReworkResponse(''), false);
        assert.equal(loaded.mod.isFailedCliReworkResponse(null), false);
    });

    test('action: fatal CLI failure posts ❌, resets to IN_REWORK, never announces completion', function() {
        var loaded = loadPushReworkChangesForAction({});
        var fatalResponse = 'CLI Command: ./factory-agents/scripts/run-agent.sh "/tmp/dmtools_cli_prompt.txt"\n'
            + 'Error: Command failed (exit code 1): ./factory-agents/scripts/run-agent.sh "/tmp/dmtools_cli_prompt.txt"\n'
            + 'Output:\n=== AGENT PROMPT START ===';

        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: fatalResponse
        });

        assert.equal(result.success, false, 'a fatal CLI run must not report success');
        assert.equal(result.path, 'rework-cli-failed');

        var jiraBodies = loaded.jiraPostCommentCalls.map(function(c) { return String(c.body || c.comment || ''); });
        assert.ok(
            jiraBodies.some(function(b) { return b.indexOf('Rework CLI Failed') !== -1; }),
            'the failure must be posted to the ticket');
        assert.ok(
            !jiraBodies.some(function(b) { return b.indexOf('Rework Completed') !== -1; }),
            'must never post the success comment');
        assert.ok(
            !loaded.jiraMoveToStatusCalls.some(function(c) { return c.statusName === 'In Review'; }),
            'must never move the ticket to In Review');
        assert.ok(
            loaded.jiraMoveToStatusCalls.some(function(c) { return c.statusName === 'In Rework'; }),
            'the ticket goes back to In Rework for retry');
        assert.equal(loaded.resumeAgentCalls.length, 1, 'exactly one resume attempt');
        assert.equal(loaded.resumeAgentCalls[0].stage, 'rework_cli_failed');
    });

    test('action: resume attempt recurses once, then takes the failure path', function() {
        var attempts = 0;
        var loaded = loadPushReworkChangesForAction({}, {
            feedbackLoop: {
                runQualityGates: function() { return { success: true }; },
                runPolicyGates: function() { return { success: true }; },
                runPostPublishGates: function() { return { success: true }; },
                resumeAgent: function() {
                    attempts += 1;
                    return { attempted: attempts === 1 };
                }
            }
        });
        var fatalResponse = 'Error: Command failed (exit code 2): ./run-agent.sh';

        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: fatalResponse
        });

        assert.equal(loaded.resumeAgentCalls.length, 2, 'resume tried once, then the recursion sees attempted=false');
        assert.equal(result.success, false);
        assert.equal(result.path, 'rework-cli-failed');
    });

    test('action: interruption class (124) keeps its existing resume semantics', function() {
        var loaded = loadPushReworkChangesForAction({});
        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: 'Error: Command failed (exit code 124): ./run-agent.sh — timed out'
        });

        assert.equal(result.path, 'rework-interrupted', '124 must still take the interrupted path');
        assert.equal(result.success, true);
    });
});

// ── PR-anchored lookup + loud lookup failure (githubSource pr-N, fa #1212) ───
// Live fa #1212 (2026-10-04, run 37200002499, job 111429622376): the post-action
// looked up the PR for pseudo-ticket 'pr-1212' by scanning a single listPrs
// page for a title/head containing the literal key — the PR is titled/branched
// after the ORIGINAL work item ('ai/gh-1204') and was not even on the fetched
// page → "Could not find PR to post comment — skipping GitHub PR comment" →
// thread replies/resolutions SKIPPED, ticket still moved to In Review, WIP and
// agent:rework labels removed, cycle declared closed with success:true. The
// threads stayed unresolved, SM re-armed rework → infinite empty-lap loop.
//
// Two hard requirements proven here:
//   1. pr-N keys resolve the PR directly by number (REST pulls/{n}) — never
//      by list-scanning.
//   2. A PR-lookup failure after the rework push FAILS LOUDLY: no PR comment,
//      no status move, no label removal, no "cycle closed" — the leg returns
//      success:false with a greppable PR-LOOKUP-FAILED marker.
suite('pushReworkChanges — PR-anchored lookup & loud lookup failure (fa #1212)', function() {

    var PR_1212 = {
        number: 1212,
        title: 'ai/gh-1204: fix telemetry',
        head: { ref: 'ai/gh-1204' },
        state: 'open',
        html_url: 'https://github.com/IstiN/fa/pull/1212'
    };

    // gh-1230 CRAP: named inner declarations keep the fixture factory and each
    // mock closure separately measured (behaviour unchanged).
    function loadAnchoredAction(scmOverrides, extraMocks) {
        var getPrCalls = [];
        var listCalls = [];
        var addCommentCalls = [];
        var moveCalls = [];
        var removedLabels = [];
        var ticketComments = [];
        function defaultGetRemoteRepoInfo() { return { owner: 'IstiN', repo: 'fa' }; }
        // Single page of unrelated open PRs — #1212 is NOT in it (fa #1212
        // lived past page 1 among 10+ open PRs).
        function defaultListPrs(state) {
            listCalls.push(state);
            return [{ number: 1200, title: 'ai/gh-800: unrelated', head: { ref: 'ai/gh-800' }, changed_files: 2 }];
        }
        function defaultGetPr(id) { getPrCalls.push(id); return PR_1212; }
        function defaultAddComment(prId, text) { addCommentCalls.push({ prId: prId, text: text }); }
        function defaultListReviews() { return []; }
        function anchoredCliResponses(args) {
            if (args.command === 'git branch --show-current') return 'ai/gh-1204\n';
            if (args.command.indexOf('git ls-remote --heads origin') === 0) {
                return '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/ai/gh-1204\n';
            }
            return '';
        }
        function anchoredFileRead(args) {
            var p = args && (args.path || args);
            if (p && p.indexOf('rework_setup_failed.md') !== -1) {
                throw new Error('File does not exist');
            }
            if (p && p.indexOf('pr_info.md') !== -1) {
                return '**Branch**: `ai/gh-1204` → `main`';
            }
            return null;
        }
        function jiraPostCommentRecorder(args) { ticketComments.push(args.comment || args.body || ''); }
        function jiraMoveRecorder(args) { moveCalls.push(args.statusName); }
        function jiraRemoveLabelRecorder(args) { removedLabels.push(args.label); }
        function jiraAssignNoop() {}

        var scm = Object.assign({
            getRemoteRepoInfo: defaultGetRemoteRepoInfo,
            listPrs: defaultListPrs,
            getPr: defaultGetPr,
            addComment: defaultAddComment,
            listReviews: defaultListReviews
        }, scmOverrides || {});

        var mocks = Object.assign({
            cli_execute_command: anchoredCliResponses,
            file_read: anchoredFileRead,
            jira_post_comment: jiraPostCommentRecorder,
            jira_move_to_status: jiraMoveRecorder,
            jira_remove_label: jiraRemoveLabelRecorder,
            jira_assign_ticket_to: jiraAssignNoop
        }, extraMocks || {});

        var loaded = loadPushReworkChangesForAction(mocks, { scm: scm });

        return {
            loaded: loaded,
            getPrCalls: getPrCalls,
            listCalls: listCalls,
            addCommentCalls: addCommentCalls,
            moveCalls: moveCalls,
            removedLabels: removedLabels,
            ticketComments: ticketComments,
            run: function() {
                return loaded.mod.action({
                    ticket: { key: 'pr-1212', fields: { labels: [] } },
                    metadata: { contextId: 'pr_rework' },
                    response: 'Fix summary long enough to be a meaningful rework completion summary.',
                    customParams: { removeLabels: ['agent:rework'] }
                });
            }
        };
    }

    test('repro (fa #1212): pr-1212 post-action finds PR #1212 directly by number and posts to it', function() {
        var fx = loadAnchoredAction();
        var result = fx.run();

        assert.equal(result.success, true, 'the rework leg completes');
        assert.equal(result.prUrl, 'https://github.com/IstiN/fa/pull/1212');
        assert.equal(fx.getPrCalls.length, 1, 'exactly one direct get-by-number fetch');
        assert.equal(String(fx.getPrCalls[0]), '1212', 'pulls/1212 is the lookup path');
        assert.equal(fx.listCalls.length, 0, 'anchored keys must not list-scan at all');
        assert.ok(
            fx.addCommentCalls.some(function(c) { return c.prId === 1212; }),
            'the fix summary must be posted to PR #1212 (was silently skipped pre-fix)'
        );
    });

    // gh-802 AC3d: the rework post-action closes the cycle by removing the
    // configured labels (incl. agent:rework) EXACTLY ONCE. A second removal
    // call would be a duplicate tracker write and confusing log noise — pin
    // the single-removal invariant on the success path.
    test('gh-802 AC3d: agent:rework is removed exactly once on a successful rework completion', function() {
        var fx = loadAnchoredAction();
        var result = fx.run();

        assert.equal(result.success, true, 'the rework leg completes');
        var reworkRemovals = fx.removedLabels.filter(function(l) { return l === 'agent:rework'; });
        assert.equal(reworkRemovals.length, 1,
            'exactly one agent:rework removal per completed rework, got ' + reworkRemovals.length);
    });

    test('loud failure: PR lookup fails → leg fails, cycle-close steps never run', function() {
        var fx = loadAnchoredAction({
            getPr: function() { throw new Error('pulls/1212 not found'); },
            listPrs: function() { return []; }
        });
        var result = fx.run();

        assert.equal(result.success, false, 'a skipped-lookup leg must NOT report success');
        assert.contains(String(result.error), 'PR-LOOKUP-FAILED', 'greppable marker in the job result');
        assert.contains(String(result.error), 'pr-1212');
        assert.equal(fx.addCommentCalls.length, 0, 'nothing was posted to any PR');
        assert.equal(
            fx.moveCalls.filter(function(s) { return s === 'In Review'; }).length, 0,
            'the ticket must NOT be moved to In Review — replies/resolutions were skipped for infrastructure reasons'
        );
        assert.equal(fx.removedLabels.length, 0,
            'no label removal (agent:rework / WIP) — the rework cycle was NOT closed');
        assert.ok(
            fx.ticketComments.some(function(c) { return String(c).indexOf('PR-LOOKUP-FAILED') !== -1; }),
            'a job-summary line reaches the tracker error comment'
        );
        assert.equal(fx.loaded.resumeAgentCalls.length, 1, 'one resume attempt, then the honest failure');
    });

    test('loud failure: closed/merged anchored PR also fails loudly instead of silently skipping', function() {
        var fx = loadAnchoredAction({
            getPr: function(id) { fx.getPrCalls.push(id); return Object.assign({}, PR_1212, { state: 'closed' }); }
        });
        fx.getPrCalls = [];
        var result = fx.run();

        assert.equal(result.success, false);
        assert.contains(String(result.error), 'PR-LOOKUP-FAILED');
        assert.equal(fx.removedLabels.length, 0, 'cycle not closed');
    });

    test('jira regression: jira-shaped ticket keeps the exact pre-change lookup and completion path', function() {
        var listCalls = [];
        var getPrCalls = [];
        var addCommentCalls = [];
        var moveCalls = [];
        var ticketComments = [];

        var loaded = loadPushReworkChangesForAction({
            jira_post_comment: function(args) { ticketComments.push(args.comment || args.body || ''); },
            jira_move_to_status: function(args) { moveCalls.push(args.statusName); }
        }, {
            scm: {
                getRemoteRepoInfo: function() { return { owner: 'IstiN', repo: 'dmtools-agents' }; },
                listPrs: function(state) {
                    listCalls.push(state);
                    return [{
                        number: 123,
                        title: 'PROJ-123: rework fix',
                        head: { ref: 'bug/PROJ-123' },
                        html_url: 'https://github.com/IstiN/dmtools-agents/pull/123'
                    }];
                },
                getPr: function(id) { getPrCalls.push(id); return { number: 123 }; },
                addComment: function(prId, text) { addCommentCalls.push({ prId: prId, text: text }); },
                listReviews: function() { return []; }
            }
        });

        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: 'Some fix summary that should be pushed normally.'
        });

        // Byte-identical jiraSource path: list-scan lookup, PR comment posted,
        // ticket moved to In Review, completion comment, success.
        assert.equal(result.success, true);
        assert.deepEqual(listCalls, ['open'], 'unchanged single open-state list call');
        assert.equal(getPrCalls.length, 0, 'jira keys never switch to get-by-number');
        assert.ok(addCommentCalls.some(function(c) { return c.prId === 123; }), 'fix summary posted to the scanned PR');
        assert.ok(moveCalls.some(function(s) { return s === 'In Review'; }), 'In Review move preserved');
        assert.ok(
            ticketComments.some(function(c) { return String(c).indexOf('Rework Completed') !== -1; }),
            'completion comment to the Jira ticket preserved'
        );
        assert.equal(result.branchName, 'bug/PROJ-123');
    });

    // gh-1230 CRAP characterization: scmOverrides merge precedence — an
    // override replaces the built-in default for the SAME key only.
    test('fixture characterization: scmOverrides replace same-key defaults, others keep recording', function() {
        var seen = [];
        var fx = loadAnchoredAction({
            listPrs: function(state) { seen.push(state); return []; },
            getPr: function(id) { return { number: Number(id), title: 'override pr', head: { ref: 'bug/x' }, labels: [] }; }
        });
        var result = fx.run();

        assert.equal(result.success, true, 'the overridden lookup still completes the leg');
        assert.deepEqual(fx.listCalls, [], 'anchored lookup with a working getPr never list-scans');
        assert.equal(fx.getPrCalls.length, 0, 'default getPr bypassed — override served the PR');
        assert.ok(fx.addCommentCalls.length >= 1, 'default addComment recorder still active');
    });
});

// gh-1249 (review thread SZ): the plain-key scan delegates to prLookup —
// one shared listPrs('open') + substring match, with prLookup's Array.isArray
// guard (a null/undefined provider payload reads as no match instead of a
// TypeError) and its fail-closed null on provider errors. The loud
// PR-LOOKUP-FAILED marker contract (requirePrForTicket) must fire unchanged.
suite('pushReworkChanges — findPRForTicket delegates to prLookup (gh-1249)', function () {

    function runJiraLookup(scmListPrs) {
        var ticketComments = [];
        var loaded = loadPushReworkChangesForAction({
            jira_post_comment: function(args) { ticketComments.push(args.comment || args.body || ''); }
        }, {
            scm: {
                getRemoteRepoInfo: function() { return { owner: 'IstiN', repo: 'dmtools-agents' }; },
                listPrs: scmListPrs,
                getPr: function(id) { return { number: Number(id) }; },
                addComment: function() {},
                listReviews: function() { return []; }
            }
        });
        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: 'A fix summary long enough to matter for the lookup delegation tests.'
        });
        return { result: result, ticketComments: ticketComments };
    }

    test('non-array listPrs payload (null provider result) fails closed with the PR-LOOKUP-FAILED marker — no TypeError', function () {
        var fx = runJiraLookup(function(state) { return null; });
        assert.equal(fx.result.success, false, 'lookup failure must fail the leg loudly');
        assert.contains(String(fx.result.error), 'PR-LOOKUP-FAILED');
        assert.ok(
            fx.ticketComments.some(function(c) { return String(c).indexOf('PR-LOOKUP-FAILED') !== -1; }),
            'the marker reaches the tracker error comment'
        );
    });

    test('listPrs throwing fails closed with the PR-LOOKUP-FAILED marker (prLookup swallows + null)', function () {
        var fx = runJiraLookup(function() { throw new Error('scm down'); });
        assert.equal(fx.result.success, false);
        assert.contains(String(fx.result.error), 'PR-LOOKUP-FAILED');
    });

    test('plain-key substring scan still matches title OR head branch via the shared prLookup', function () {
        var viaBranch = runJiraLookup(function() {
            return [{ number: 7, title: 'unrelated work', head: { ref: 'feature/PROJ-123-x' } }];
        });
        assert.equal(viaBranch.result.success, true, 'branch mention matches through prLookup');

        var viaTitle = runJiraLookup(function() {
            return [{ number: 8, title: 'PROJ-123: title mention', head: { ref: 'feature/other' } }];
        });
        assert.equal(viaTitle.result.success, true, 'title mention matches through prLookup');
    });
});

// ── gh-799: complete rework picture + honest live-rechecked completion ───────
// Live incident (fa PR #1420, run 37806292238, 2026-10-08): the post-action
// posted "Rework Analysis Completed — ... no code changes are required" from
// the STALE input snapshot while the PR's review state required changes, and
// outputs/review_replies.json carried "threadId": null (untargeted reply →
// combined PR comment). Three contract hardenings live here:
//   1. reply coverage — N open threads in, fewer than N targeted replies out
//      is a LOUD warning (log + completion comment), never a silent fold into
//      a "nothing required" story;
//   2. completion honesty — the completion comment is generated from a LIVE
//      unresolved-threads re-fetch (same call as input prep), so threads that
//      appeared mid-run are reported (the exact live incident shape);
//   3. wording gate — "no code changes are required" is allowed ONLY when the
//      live unresolved-thread count is 0 AND the verdict is not
//      CHANGES_REQUESTED AND every input thread got a targeted reply.

function ghThread(id, rootId, extra) {
    var t = {
        threadId: id,
        rootCommentId: rootId,
        resolved: false,
        path: 'src/a.dart',
        line: 12,
        body: 'Fix the null deref here'
    };
    return Object.assign(t, extra || {});
}

suite('pushReworkChanges — reply coverage (gh-799 AC2)', function() {

    test('counts only unresolved non-bot input threads as open', function() {
        var loaded = loadPushReworkChangesModule({});
        var coverage = loaded.mod.buildReplyCoverage([
            ghThread('PRRT_r', 1, { resolved: true }),
            ghThread('PRRT_o1', 2),
            ghThread('PRRT_bot', 3, { bot: true }),
            ghThread('PRRT_o2', 4)
        ], []);
        assert.equal(coverage.openCount, 2, 'resolved and bot threads are not the agent\'s obligation');
        assert.equal(coverage.unaddressed.length, 2);
    });

    test('every open thread targeted by threadId → no gap (2+ item case)', function() {
        var loaded = loadPushReworkChangesModule({});
        var coverage = loaded.mod.buildReplyCoverage(
            [ghThread('PRRT_a', 1), ghThread('PRRT_b', 2), ghThread('PRRT_c', 3)],
            [{ threadId: 'PRRT_a', reply: 'one' }, { threadId: 'PRRT_b', reply: 'two' }, { threadId: 'PRRT_c', reply: 'three' }]
        );
        assert.equal(coverage.openCount, 3);
        assert.equal(coverage.unaddressed.length, 0, 'fully targeted input — no warning state');
    });

    test('fewer targeted replies than open threads → unaddressed lists the uncovered threads', function() {
        var loaded = loadPushReworkChangesModule({});
        var coverage = loaded.mod.buildReplyCoverage(
            [ghThread('PRRT_a', 1), ghThread('PRRT_b', 2), ghThread('PRRT_c', 3)],
            [{ threadId: 'PRRT_a', reply: 'one' }]
        );
        assert.equal(coverage.openCount, 3);
        assert.equal(coverage.targetedCount, 1);
        assert.deepEqual(
            coverage.unaddressed.map(function(t) { return t.threadId; }),
            ['PRRT_b', 'PRRT_c'],
            'the coverage gap names exactly the threads without a targeted reply');
    });

    test('a null-threadId reply targets nothing (the live incident shape)', function() {
        var loaded = loadPushReworkChangesModule({});
        var coverage = loaded.mod.buildReplyCoverage(
            [ghThread('PRRT_a', 1)],
            [{ threadId: null, reply: 'combined-comment fallback text' }]
        );
        assert.equal(coverage.unaddressed.length, 1, 'the untargeted reply must not mask the gap');
        assert.equal(coverage.unaddressed[0].threadId, 'PRRT_a');
    });

    test('a reply matching by rootCommentId counts as targeted (post-enrichment parity with gh-692)', function() {
        var loaded = loadPushReworkChangesModule({});
        var coverage = loaded.mod.buildReplyCoverage(
            [ghThread('PRRT_a', 5550001)],
            [{ threadId: null, rootCommentId: 5550001, reply: 'fixed' }]
        );
        assert.equal(coverage.unaddressed.length, 0,
            'the reply IS thread-targeted (rootCommentId) — postThreadReplies enriches the threadId from it');
    });

    test('missing or empty inputs → zero counts, no crash', function() {
        var loaded = loadPushReworkChangesModule({});
        assert.equal(loaded.mod.buildReplyCoverage(null, null).openCount, 0);
        assert.equal(loaded.mod.buildReplyCoverage([], []).unaddressed.length, 0);
        assert.equal(loaded.mod.buildReplyCoverage([ghThread('PRRT_a', 1)], null).unaddressed.length, 1);
    });
});

suite('pushReworkChanges — loud coverage-gap warning (gh-799 AC2)', function() {

    test('one LOUD line per unaddressed thread with id and title, plus a summary line', function() {
        var loaded = loadPushReworkChangesModule({});
        var coverage = loaded.mod.buildReplyCoverage(
            [ghThread('PRRT_a', 1), ghThread('PRRT_b', 2, { path: 'src/b.dart', line: 40, body: 'Unused variable\nmore context' })],
            [{ threadId: 'PRRT_a', reply: 'one' }]
        );
        var lines = loaded.mod.logReplyCoverageGap(coverage);

        assert.equal(lines.length, 2, 'summary + one line per unaddressed thread');
        assert.ok(lines[0].indexOf('REPLY-COVERAGE-GAP:') === 0, 'greppable loud marker, got: ' + lines[0]);
        assert.contains(lines[0], '1/2');
        assert.contains(lines[1], 'PRRT_b');
        assert.contains(lines[1], 'src/b.dart');
        assert.contains(lines[1], 'Unused variable', 'the thread title/first body line is in the log');
    });

    test('fully covered input produces no warning lines', function() {
        var loaded = loadPushReworkChangesModule({});
        var coverage = loaded.mod.buildReplyCoverage(
            [ghThread('PRRT_a', 1)],
            [{ threadId: 'PRRT_a', reply: 'one' }]
        );
        assert.deepEqual(loaded.mod.logReplyCoverageGap(coverage), []);
    });
});

suite('pushReworkChanges — live unresolved-thread re-check (gh-799 AC3/AC5)', function() {

    test('uses the LIVE fetch, filtered to unresolved non-bot threads', function() {
        var loaded = loadPushReworkChangesModule({}, {
            fetchDiscussions: function() {
                return { rawThreads: { threads: [
                    ghThread('PRRT_open1', 1),
                    ghThread('PRRT_done', 2, { resolved: true }),
                    ghThread('PRRT_open2', 3),
                    ghThread('PRRT_bot', 4, { bot: true })
                ] } };
            }
        });
        var live = loaded.mod.fetchLiveOpenThreads(loaded.scm, { number: 1420 }, []);
        assert.deepEqual(
            live.map(function(t) { return t.threadId; }),
            ['PRRT_open1', 'PRRT_open2'],
            'the completion decision is made from the PR state at completion time, not the stale snapshot');
    });

    test('probe failure falls back to the input snapshot (never silently to zero)', function() {
        var loaded = loadPushReworkChangesModule({}, {
            fetchDiscussions: function() { throw new Error('GraphQL down'); }
        });
        var inputThreads = [ghThread('PRRT_a', 1), ghThread('PRRT_done', 2, { resolved: true })];
        var live = loaded.mod.fetchLiveOpenThreads(loaded.scm, { number: 1420 }, inputThreads);
        assert.deepEqual(live.map(function(t) { return t.threadId; }), ['PRRT_a'],
            'a broken probe degrades to the last known honest state, not to "no open threads"');
    });

    test('no probe or no PR → input snapshot fallback (honesty over silence)', function() {
        var loaded = loadPushReworkChangesModule({});
        var inputThreads = [ghThread('PRRT_a', 1)];
        assert.deepEqual(
            loaded.mod.fetchLiveOpenThreads(loaded.scm, { number: 1420 }, inputThreads).map(function(t) { return t.threadId; }),
            ['PRRT_a'], 'scm without fetchDiscussions');
        assert.deepEqual(
            loaded.mod.fetchLiveOpenThreads(null, { number: 1420 }, inputThreads).map(function(t) { return t.threadId; }),
            ['PRRT_a'], 'no scm at all');
        assert.deepEqual(
            loaded.mod.fetchLiveOpenThreads(loaded.scm, null, inputThreads).map(function(t) { return t.threadId; }),
            ['PRRT_a'], 'no PR → last known state, never a silent zero');
    });

    test('live zero threads → empty list (the honest zero)', function() {
        var loaded = loadPushReworkChangesModule({}, {
            fetchDiscussions: function() { return { rawThreads: null }; }
        });
        assert.deepEqual(loaded.mod.fetchLiveOpenThreads(loaded.scm, { number: 1420 }, [ghThread('PRRT_a', 1)]), [],
            'the input snapshot must NOT be used when the live PR genuinely has zero open threads');
    });
});

suite('pushReworkChanges — latestConcludedVerdict (gh-799)', function() {

    test('latest concluded review by submitted_at wins', function() {
        var loaded = loadPushReworkChangesModule({});
        var scm = { listReviews: function() { return [
            { state: 'APPROVED', submitted_at: '2026-10-08T18:00:00Z' },
            { state: 'CHANGES_REQUESTED', submitted_at: '2026-10-08T18:56:00Z' }
        ]; } };
        assert.equal(loaded.mod.latestConcludedVerdict(scm, { number: 1 }), 'CHANGES_REQUESTED');
    });

    test('PENDING/COMMENTED reviews are not the verdict', function() {
        var loaded = loadPushReworkChangesModule({});
        var scm = { listReviews: function() { return [
            { state: 'COMMENTED', submitted_at: '2026-10-08T19:00:00Z' },
            { state: 'APPROVED', submitted_at: '2026-10-08T18:00:00Z' }
        ]; } };
        assert.equal(loaded.mod.latestConcludedVerdict(scm, { number: 1 }), 'APPROVED');
    });

    test('fail-open: no reviews, no listReviews, probe throws, no PR → null', function() {
        var loaded = loadPushReworkChangesModule({});
        assert.equal(loaded.mod.latestConcludedVerdict({ listReviews: function() { return []; } }, { number: 1 }), null);
        assert.equal(loaded.mod.latestConcludedVerdict({}, { number: 1 }), null);
        assert.equal(loaded.mod.latestConcludedVerdict({ listReviews: function() { throw new Error('api down'); } }, { number: 1 }), null);
        assert.equal(loaded.mod.latestConcludedVerdict({ listReviews: function() { return [{ state: 'APPROVED' }]; } }, null), null);
    });
});

suite('pushReworkChanges — completion wording selection (gh-799 AC2–AC5)', function() {

    test('live open threads win over everything else (AC3/AC5)', function() {
        var loaded = loadPushReworkChangesModule({});
        assert.equal(loaded.mod.selectReworkCompletionWording(2, 0, null), 'open-threads');
        assert.equal(loaded.mod.selectReworkCompletionWording(2, 0, 'CHANGES_REQUESTED'), 'open-threads');
        assert.equal(loaded.mod.selectReworkCompletionWording(1, 1, 'APPROVED'), 'open-threads');
    });

    test('zero live threads but unaddressed input threads → coverage-gap wording (AC2)', function() {
        var loaded = loadPushReworkChangesModule({});
        assert.equal(loaded.mod.selectReworkCompletionWording(0, 1, null), 'unaddressed-replies');
    });

    test('zero live threads, all covered, CHANGES_REQUESTED verdict → honest verdict wording', function() {
        var loaded = loadPushReworkChangesModule({});
        assert.equal(loaded.mod.selectReworkCompletionWording(0, 0, 'CHANGES_REQUESTED'), 'changes-requested-verdict');
    });

    test('zero live threads, all covered, no blocking verdict → clean (AC4)', function() {
        var loaded = loadPushReworkChangesModule({});
        assert.equal(loaded.mod.selectReworkCompletionWording(0, 0, 'APPROVED'), 'clean');
        assert.equal(loaded.mod.selectReworkCompletionWording(0, 0, null), 'clean');
    });
});

suite('pushReworkChanges — completion comment wording (gh-799 AC2–AC5)', function() {

    var md = commentMarkupModule.forFlavor('markdown');

    function ctx(overrides) {
        return Object.assign({
            ticketKey: 'PROJ-123',
            prUrl: 'https://github.com/acme/widgets/pull/1420',
            branchName: 'ai/gh-1420',
            prCommentPosted: false,
            codeChangesCommitted: true,
            liveOpenThreads: [],
            inputThreads: [],
            unaddressed: [],
            verdict: null
        }, overrides || {});
    }

    test('2 live open threads NEVER produce the "no code changes are required" wording (AC3)', function() {
        var loaded = loadPushReworkChangesModule({});
        var out = loaded.mod.buildReworkCompletionComment(md, ctx({
            codeChangesCommitted: true,
            liveOpenThreads: [ghThread('PRRT_1', 1), ghThread('PRRT_2', 2)],
            inputThreads: [ghThread('PRRT_1', 1), ghThread('PRRT_2', 2)]
        }));
        assert.notContains(out, 'no code changes are required',
            'the live incident: "no code changes required" posted while threads were open');
        assert.contains(out, '2 review thread(s) remain open');
        assert.contains(out, 're-arm a threads-rework');
        assert.contains(out, 'PRRT_1');
        assert.contains(out, 'PRRT_2');
    });

    test('threads that appeared mid-run are labeled as drift and listed (AC5)', function() {
        var loaded = loadPushReworkChangesModule({});
        var out = loaded.mod.buildReworkCompletionComment(md, ctx({
            liveOpenThreads: [ghThread('PRRT_new', 9, { path: 'src/new.dart', line: 7, body: 'Late review finding' })],
            inputThreads: [],
            unaddressed: []
        }));
        assert.contains(out, 'PRRT_new');
        assert.contains(out, 'src/new.dart');
        assert.contains(out, 'Late review finding');
        assert.contains(out, 'appeared mid-run',
            'exactly the live incident shape: threads arrived after the input snapshot was written');
    });

    test('unaddressed input threads are labeled as such (AC2)', function() {
        var loaded = loadPushReworkChangesModule({});
        var out = loaded.mod.buildReworkCompletionComment(md, ctx({
            liveOpenThreads: [ghThread('PRRT_1', 1), ghThread('PRRT_2', 2)],
            inputThreads: [ghThread('PRRT_1', 1), ghThread('PRRT_2', 2)],
            unaddressed: [ghThread('PRRT_2', 2)]
        }));
        var lines = out.split('\n');
        var line1 = lines.filter(function(l) { return l.indexOf('PRRT_1') !== -1; })[0];
        var line2 = lines.filter(function(l) { return l.indexOf('PRRT_2') !== -1; })[0];
        assert.ok(line1, 'PRRT_1 listed');
        assert.ok(line2, 'PRRT_2 listed');
        assert.contains(line1, 'reply posted, thread still open');
        assert.contains(line2, 'not addressed by any reply in `outputs/review_replies.json`');
    });

    test('a thread with a posted reply that is still open live is labeled as such', function() {
        var loaded = loadPushReworkChangesModule({});
        var out = loaded.mod.buildReworkCompletionComment(md, ctx({
            liveOpenThreads: [ghThread('PRRT_1', 1)],
            inputThreads: [ghThread('PRRT_1', 1)],
            unaddressed: []
        }));
        assert.contains(out, 'reply posted, thread still open');
    });

    test('clean path: no code changes committed → exact historical wording preserved (AC4)', function() {
        var loaded = loadPushReworkChangesModule({});
        var out = loaded.mod.buildReworkCompletionComment(md, ctx({
            codeChangesCommitted: false,
            prCommentPosted: true
        }));
        assert.contains(out, '### ✅ Rework Analysis Completed');
        assert.contains(out, 'AI Teammate analyzed all PR review comments and determined no code changes are required.');
        assert.contains(out, 'A fix summary has been posted as a comment on the Pull Request.');
    });

    test('clean path: code changes committed → exact historical wording preserved (AC4)', function() {
        var loaded = loadPushReworkChangesModule({});
        var out = loaded.mod.buildReworkCompletionComment(md, ctx({ codeChangesCommitted: true }));
        assert.contains(out, '### ✅ Rework Completed');
        assert.contains(out, 'AI Teammate has addressed all PR review comments and pushed the fixes.');
    });

    test('CHANGES_REQUESTED verdict with zero open threads → honest verdict wording, never "no code changes"', function() {
        var loaded = loadPushReworkChangesModule({});
        var out = loaded.mod.buildReworkCompletionComment(md, ctx({
            codeChangesCommitted: false,
            verdict: 'CHANGES_REQUESTED'
        }));
        assert.notContains(out, 'no code changes are required');
        assert.contains(out, 'CHANGES_REQUESTED');
    });

    test('unaddressed replies with zero live threads → coverage listing, never "no code changes" (AC2)', function() {
        var loaded = loadPushReworkChangesModule({});
        var out = loaded.mod.buildReworkCompletionComment(md, ctx({
            codeChangesCommitted: true,
            inputThreads: [ghThread('PRRT_1', 1)],
            unaddressed: [ghThread('PRRT_1', 1)]
        }));
        assert.notContains(out, 'no code changes are required');
        assert.contains(out, 'PRRT_1');
        assert.contains(out, 'review_replies.json');
    });

    test('jira flavor renders wiki markup for the open-threads wording', function() {
        var loaded = loadPushReworkChangesModule({});
        var jm = commentMarkupModule.forFlavor('jira');
        var out = loaded.mod.buildReworkCompletionComment(jm, ctx({
            liveOpenThreads: [ghThread('PRRT_1', 1)],
            inputThreads: [ghThread('PRRT_1', 1)]
        }));
        assert.ok(out.indexOf('h3. ⚠️ Rework Completed') === 0, 'jira wiki heading, got: ' + out.substring(0, 40));
        assert.contains(out, '*Branch*: {code}ai/gh-1420{code}');
        assert.contains(out, '{code}PRRT_1{code}');
    });
});

suite('pushReworkChanges.action — completion live re-check wiring (gh-799 AC5 drift)', function() {

    test('threads appearing mid-run reach the completion comment; wording is never "no code changes"', function() {
        var liveFetchCalls = [];
        var fileMap = {
            'input/PROJ-123/pr_info.md': '**Branch**: `ai/gh-1420` → `main`',
            'input/PROJ-123/pr_discussions_raw.json': JSON.stringify({ threads: [ghThread('PRRT_in_1', 100)] }),
            'outputs/review_replies.json': JSON.stringify({
                replies: [{ inReplyToId: 100, threadId: 'PRRT_in_1', reply: 'Fixed the reported issue.' }]
            })
        };
        var loaded = loadPushReworkChangesForAction({
            file_read: function(args) {
                var p = args && (args.path || args);
                if (p && p.indexOf('rework_setup_failed.md') !== -1) throw new Error('File does not exist');
                return fileMap[p] !== undefined ? fileMap[p] : null;
            },
            github_remove_label: function() { return '{}'; }
        }, {
            outputFiles: loadModule('js/common/outputFiles.js', makeRequire({}), {
                file_read: function(args) {
                    var p = args && (args.path || args);
                    return fileMap[p] !== undefined ? fileMap[p] : null;
                }
            }),
            scm: {
                getRemoteRepoInfo: function() { return { owner: 'acme', repo: 'widgets' }; },
                listPrs: function() {
                    return [{ number: 1420, title: 'PROJ-123: rework fix', head: { ref: 'ai/gh-1420' },
                        html_url: 'https://github.com/acme/widgets/pull/1420' }];
                },
                replyToThread: function() {},
                resolveThread: function() {},
                addComment: function() {},
                listReviews: function() {
                    return [{ state: 'CHANGES_REQUESTED', submitted_at: '2026-10-08T18:56:00Z' }];
                },
                fetchDiscussions: function(prId) {
                    liveFetchCalls.push(prId);
                    return { rawThreads: { threads: [
                        ghThread('PRRT_in_1', 100, { resolved: true }),
                        ghThread('PRRT_late_1', 200, { path: 'src/late.dart', line: 3, body: 'Late finding one' }),
                        ghThread('PRRT_late_2', 300, { path: 'src/late2.dart', line: 9, body: 'Late finding two' })
                    ] } };
                }
            }
        });

        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: 'Fix summary long enough to be a meaningful rework completion summary.'
        });

        assert.equal(result.success, true);
        assert.ok(liveFetchCalls.length >= 1, 'the completion comment is generated from a LIVE re-fetch' +
            ' (2 calls = gh-692 closure sweep + the completion re-check — both legitimate)');
        var completion = loaded.jiraPostCommentCalls.filter(function(c) {
            return String(c.comment || c.body || '').indexOf('remain open') !== -1;
        })[0];
        assert.ok(completion, 'an honest open-threads completion comment was posted');
        var text = String(completion.comment || completion.body);
        assert.notContains(text, 'no code changes are required');
        assert.contains(text, '2 review thread(s) remain open');
        assert.contains(text, 'PRRT_late_1');
        assert.contains(text, 'PRRT_late_2');
        assert.contains(text, 'appeared mid-run');
    });
});

suite('pushReworkChanges — no-fix rework guard (agents#827)', function() {
    function load(diffOut, baseFile, threads) {
        var cmds = [];
        var loaded = loadPushReworkChangesForAction({
            cli_execute_command: function(a) { cmds.push(a.command); if (a.command.indexOf('git diff --name-only') === 0) { if (diffOut === 'THROW') throw new Error('git failed'); return diffOut; } return ''; },
            file_read: function(a) {
                var p = a && (a.path || a);
                if (p.indexOf('rework_base_head.txt') !== -1) { if (baseFile === null) throw new Error('nope'); return baseFile; }
                if (p.indexOf('pr_discussions_raw.json') !== -1) return JSON.stringify({ threads: threads });
                return null;
            }
        });
        return { mod: loaded.mod, cmds: cmds };
    }
    var BASE = 'a'.repeat(40);

    test('production file changed vs the pass start head => real fix (true)', function() {
        var l = load('src/App.java\n', BASE, []);
        assert.equal(l.mod.hasRealCodeChanges('T-1', {}), true);
        assert.ok(l.cmds[0].indexOf("':!outputs'") !== -1 && l.cmds[0].indexOf(BASE) !== -1, l.cmds[0]);
    });
    test('only housekeeping (outputs/, WIP auto-save) => no real change (false)', function() {
        assert.equal(load('', BASE, []).mod.hasRealCodeChanges('T-1', {}), false);
    });
    test('unknown base head (old setup / unreadable / bad sha) or git error => null (fail open)', function() {
        assert.equal(load('x', null, []).mod.hasRealCodeChanges('T-1', {}), null);
        assert.equal(load('x', 'not-a-sha', []).mod.hasRealCodeChanges('T-1', {}), null);
        assert.equal(load('THROW', BASE, []).mod.hasRealCodeChanges('T-1', {}), null);
    });
});

suite('pushReworkChanges.action — no-fix rework is not a success (agents#827)', function() {
    var BASE = 'b'.repeat(40);
    function run(diffOut) {
        var resolved = [], moved = [], comments = [], removed = [];
        var prLabelsAdded = [], prLabelsRemoved = [];
        var loaded = loadPushReworkChangesForAction({
            cli_execute_command: function(a) {
                if (a.command === 'git branch --show-current') return 'bug/PROJ-123\n';
                if (a.command.indexOf('git ls-remote --heads origin') === 0) return '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/bug/PROJ-123\n';
                if (a.command.indexOf('git diff --name-only') === 0) return diffOut;
                return '';
            },
            file_read: function(a) {
                var p = a && (a.path || a);
                if (p.indexOf('rework_setup_failed.md') !== -1) throw new Error('nope');
                if (p.indexOf('pr_info.md') !== -1) return '**Branch**: `bug/PROJ-123` → `develop`';
                if (p.indexOf('rework_base_head.txt') !== -1) return BASE;
                if (p.indexOf('pr_discussions_raw.json') !== -1) {
                    return JSON.stringify({ threads: [{ threadId: 'T1', rootCommentId: 11, resolved: false }] });
                }
                return null;
            },
            jira_move_to_status: function(a) { moved.push(a); },
            jira_remove_label: function(a) { removed.push(a); }
        }, { scm: {
            addComment: function(n, body) { comments.push(body); },
            resolveThread: function(n, t) { resolved.push(t); },
            replyToThread: function() {},
            // gh-1060: the PR carries a rework arm when the leg concludes
            // blocked — the park must label it blocked and strip the arms.
            // Mock the production REST list payload shape: labels are
            // [{name}] objects, not plain strings (githubSource.prLabels,
            // prHasApproved and bug_done_and_test_pr_merge use the same).
            listPrs: function() {
                return [{
                    number: 123,
                    title: 'PROJ-123: rework fix',
                    head: { ref: 'bug/PROJ-123' },
                    html_url: 'https://github.com/IstiN/dmtools-agents/pull/123',
                    labels: [{ name: 'agent:rework' }, { name: 'agent:review' }]
                }];
            },
            addLabel: function(n, l) { prLabelsAdded.push({ number: n, label: l }); },
            removeLabel: function(n, l) { prLabelsRemoved.push({ number: n, label: l }); }
        } });
        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: 'Fix summary long enough to be a meaningful rework completion summary.',
            customParams: {}
        });
        return { result: result, resolved: resolved, moved: moved, comments: comments, removed: removed,
            prLabelsAdded: prLabelsAdded, prLabelsRemoved: prLabelsRemoved };
    }

    test('open threads + no production change: BLOCKED — nothing resolved, ticket moved to Blocked, response.md posted', function() {
        var r = run('');
        assert.equal(r.result.success, false);
        assert.equal(r.result.blocked, true);
        assert.equal(r.resolved.length, 0, 'threads must stay open');
        assert.deepEqual(r.moved.map(function(m) { return m.statusName; }), ['Blocked'], 'only the Blocked move, never In Review');
        assert.ok(r.comments.some(function(c) { return c.indexOf('blocked') !== -1 && c.indexOf('NOT resolved') !== -1; }), JSON.stringify(r.comments));
        assert.ok(r.comments.some(function(c) { return c.indexOf('Fix summary long enough') !== -1; }), 'the agent response.md is the explanation');
    });

    // gh-1060 (live dart gh-395 / PR #420, 2026-10-18): the issue-side
    // status:Blocked is read by NO SM rule — the SM's park vocabulary is the
    // PR-side `blocked` label (engine-level freeze in githubSource). A blocked
    // conclusion that only moves the issue leaves the PR armed (agent:rework)
    // and every tick re-dispatches a rework leg on the blocked ticket. The
    // post-action must do ONE atomic park: PR labeled blocked + the
    // agent:rework / agent:review arms stripped from BOTH carriers. With the
    // park in place the next tick dispatches nothing for the pair (the engine
    // filters `blocked` PRs in matchesGuards/queryPrs — AC3).
    test('gh-1060: BLOCKED parks the PR — `blocked` label on the PR, arms stripped from PR and issue (one atomic park)', function() {
        var r = run('');
        assert.equal(r.result.blocked, true);
        assert.deepEqual(r.prLabelsAdded, [{ number: 123, label: 'blocked' }],
            'PR must carry the SM park label');
        assert.deepEqual(r.prLabelsRemoved, [
            { number: 123, label: 'agent:rework' },
            { number: 123, label: 'agent:review' }
        ], 'both arms stripped from the PR so no rule re-arms a leg');
        var issueArms = r.removed.filter(function(a) {
            return a.label === 'agent:rework' || a.label === 'agent:review';
        }).map(function(a) { return a.label; });
        assert.deepEqual(issueArms.sort(), ['agent:review', 'agent:rework'],
            'both arms stripped from the issue carrier too');
    });

    test('a real production change keeps the normal flow (guard does not fire)', function() {
        var r = run('src/App.java\n');
        assert.equal(r.result.success, true);
        assert.equal(r.comments.filter(function(c) { return c.indexOf('NOT resolved') !== -1; }).length, 0);
    });
});

// ── gh-1061: the blocked comment delivers the agent's message, not a thread dump ──
suite('pushReworkChanges.buildBlockedReworkComment — comment composition (gh-1061 AC1/AC2/AC4)', function() {
    function commentFor(unaddressed, unaddressable, reason, runUrl) {
        return loadPushReworkChangesModule({}).mod.buildBlockedReworkComment(
            unaddressed.length, unaddressed, unaddressable, reason, runUrl,
            unaddressed.length + unaddressable.length);
    }

    test('AC1: response.md is the first block after the ⚠️ header — before any thread label or fold', function() {
        var c = commentFor(
            [ghThread('PRRT_1', 1), ghThread('PRRT_2', 2)], [],
            'I need a human decision: which public API should the fix expose?', 'https://example.com/run/1');
        assert.contains(c, '⚠️ Rework is **blocked**');
        assert.contains(c, 'I need a human decision: which public API should the fix expose?');
        assert.ok(c.indexOf('I need a human decision') < c.indexOf('<details>'),
            'the agent text must precede the thread fold');
        assert.ok(c.indexOf('I need a human decision') < c.indexOf('PRRT_1'),
            'the agent text must precede every thread label');
        assert.contains(c, '<details>');
    });

    test('AC2: 39-thread case — fold present, 3 previews + "…and 36 more", full list inside, < 2000 chars', function() {
        var threads = [];
        for (var i = 1; i <= 39; i++) {
            threads.push(ghThread('PRRT_' + i, i, { body: 'Finding number ' + i + ' needs a fix' }));
        }
        var c = commentFor(threads, [], 'Agent response asking for a human decision.', null);
        assert.ok(c.length < 2000, '39-thread blocked comment stays under ~2000 chars, got ' + c.length);
        assert.contains(c, '<details>');
        assert.contains(c, '…and 36 more');
        assert.contains(c, 'PRRT_1');
        assert.contains(c, 'PRRT_39', 'the full list is inside the fold');
        var beforeMore = c.substring(0, c.indexOf('…and'));
        assert.equal(beforeMore.split('- <code>').length - 1, 3, 'exactly 3 inline previews before "…and N more"');
    });

    test('review follow-up (gh-1063 thread 6): the fold remainder lines use the same bullet+<code> format as the 3 previews', function() {
        var threads = [];
        for (var i = 1; i <= 5; i++) {
            threads.push(ghThread('PRRT_' + i, i, { body: 'Finding number ' + i + ' needs a fix' }));
        }
        var c = commentFor(threads, [], 'reason text', null);
        var afterMore = c.substring(c.indexOf('…and'));
        assert.equal(afterMore.split('- <code>').length - 1, 2,
            'the 2 remainder lines after "…and N more" carry the same "- <code>…</code>" format as the 3 previews');
        var remainderLines = c.split('\n').filter(function(l) { return l.indexOf('PRRT_4') !== -1 || l.indexOf('PRRT_5') !== -1; });
        assert.equal(remainderLines.length, 2, 'both remainder threads are listed inside the fold');
        remainderLines.forEach(function(l) {
            assert.equal(l.indexOf('- <code>'), 0, 'remainder line is bulleted + code-formatted, got: ' + l);
        });
    });

    test('AC4: missing response.md — explicit placeholder with the run log url', function() {
        var c = commentFor([ghThread('PRRT_1', 1)], [], null,
            'https://github.com/acme/widgets/actions/runs/39156398849');
        assert.contains(c, 'agent wrote no response.md');
        assert.contains(c, 'https://github.com/acme/widgets/actions/runs/39156398849');
        var c2 = commentFor([ghThread('PRRT_1', 1)], [], '_(No fix summary generated)_', null);
        assert.contains(c2, 'agent wrote no response.md', 'the historical placeholder counts as "no response.md"');
    });

    test('AC3: null-id machine notices are reported inside the fold as informational context only', function() {
        var c = commentFor([ghThread('PRRT_1', 1)],
            [ghThread(null, null, { body: 'rework-consume payload notice' })],
            'reason text', null);
        assert.contains(c, 'excluded from the coverage gate');
        assert.contains(c, 'rework-consume payload');
        assert.ok(c.indexOf('rework-consume payload') > c.indexOf('<details>'),
            'null-id notice bodies live in the fold, not in the visible body');
    });

    test('review follow-up: the header counts addressable threads only and reconciles the total', function() {
        var c = commentFor([ghThread('PRRT_1', 1)],
            [ghThread(null, null, { body: 'machine notice' })],
            'reason text', null);
        assert.contains(c, '1 review thread(s) are still open',
            'the header counts addressable threads only — the same quantity the gate uses');
        assert.contains(c, '2 open in total', 'the total keeps the header and the fold reconcilable');
        assert.contains(c, 'machine-notice thread(s) excluded from the coverage gate');
    });

    test('review follow-up: no machine notices — header names the plain open count with no total clause', function() {
        var c = commentFor([ghThread('PRRT_1', 1), ghThread('PRRT_2', 2)], [],
            'reason text', null);
        assert.contains(c, '2 review thread(s) are still open');
        assert.notContains(c, 'open in total', 'no reconciliation clause when there is nothing to reconcile');
    });
});

suite('pushReworkChanges.buildReplyCoverage — null-id threads out of the gate denominator (gh-1061 AC3)', function() {
    function mod() { return loadPushReworkChangesModule({}).mod; }

    test('UT-4 mixed null-id + addressable: the denominator counts only addressable threads', function() {
        var coverage = mod().buildReplyCoverage([
            ghThread('PRRT_a', 1),
            ghThread(null, null, { body: 'machine notice one' }),
            ghThread(null, null, { body: 'machine notice two' })
        ], []);
        assert.equal(coverage.openCount, 1, 'null-id notices are not gate obligations');
        assert.equal(coverage.unaddressed.length, 1);
        assert.equal(coverage.unaddressable.length, 2, 'null-id notices reported as informational context');
        assert.equal(coverage.totalOpenCount, 3, 'total open count still visible for reporting');
    });

    test('UT-2 all open threads null-id: openCount 0 / unaddressed 0 — the gate is satisfiable', function() {
        var m = mod();
        var coverage = m.buildReplyCoverage([
            ghThread(null, null, { body: 'red-head marker' }),
            ghThread(null, null, { body: 'prior blocked comment' })
        ], []);
        assert.equal(coverage.openCount, 0);
        assert.equal(coverage.unaddressed.length, 0);
        var d = m.evaluateAuditResolveGate(false, false, coverage.openCount, coverage.unaddressed.length);
        assert.equal(d.blocked, false, 'all-null-id PR must NOT enter the blocked path on coverage grounds');
        assert.equal(d.auditResolve, false, 'nothing addressable to audit-resolve — normal completion');
    });

    test('REG-1: addressable unaddressed threads still block (gh-957 semantics unchanged)', function() {
        var m = mod();
        var coverage = m.buildReplyCoverage([ghThread('PRRT_a', 1), ghThread('PRRT_b', 2)], []);
        assert.equal(coverage.openCount, 2);
        assert.equal(coverage.unaddressed.length, 2);
        var d = m.evaluateAuditResolveGate(false, false, coverage.openCount, coverage.unaddressed.length);
        assert.equal(d.blocked, true, 'addressable threads with no targeted reply still block');
    });

    test('an id-less thread is still accountable when it carries a rootCommentId (addressable via inReplyToId)', function() {
        var coverage = mod().buildReplyCoverage(
            [ghThread(null, 77, { body: 'thread without GraphQL id' })],
            [{ inReplyToId: 77, reply: 'Fixed.' }]);
        assert.equal(coverage.openCount, 1, 'rootCommentId alone makes a thread addressable');
        assert.equal(coverage.unaddressed.length, 0);
        assert.equal(coverage.unaddressable.length, 0);
    });
});

suite('pushReworkChanges.action — gh-1061 blocked-loop gate (UT-1/UT-2/UT-4/AC4)', function() {
    var BASE = 'c'.repeat(40);

    // Suite-level stubs (CRAP split, review thread 1): runCase used to inline
    // these three mocks — a 14.1-CRAP body plus an 11-CC file_read dispatch.
    // Each mock is a single-responsibility named helper now.
    function runCaseCliStub(diffOut) {
        return function(a) {
            if (a.command === 'git branch --show-current') return 'bug/PROJ-123\n';
            if (a.command.indexOf('git ls-remote --heads origin') === 0) {
                return '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/bug/PROJ-123\n';
            }
            if (a.command.indexOf('git diff --name-only') === 0) return diffOut;
            return '';
        };
    }

    function runCaseInputFor(p, threads) {
        if (!p) return null;
        if (p.indexOf('rework_setup_failed.md') !== -1) throw new Error('File does not exist');
        if (p.indexOf('pr_info.md') !== -1) return '**Branch**: `bug/PROJ-123` → `develop`';
        if (p.indexOf('rework_base_head.txt') !== -1) return BASE;
        if (p.indexOf('pr_discussions_raw.json') !== -1) return JSON.stringify({ threads: threads });
        return null;
    }

    function runCaseFileStub(threads) {
        return function(a) {
            return runCaseInputFor(a && (a.path || a), threads);
        };
    }

    function runCaseScmStub(threads, comments) {
        return {
            addComment: function(n, body) { comments.push(body); },
            resolveThread: function() {},
            replyToThread: function() {},
            listReviews: function() { return []; },
            fetchDiscussions: function() {
                return { rawThreads: { threads: threads } };
            }
        };
    }

    function runCase(diffOut, threads, response) {
        var comments = [], moved = [], removed = [];
        var loaded = loadPushReworkChangesForAction({
            cli_execute_command: runCaseCliStub(diffOut),
            file_read: runCaseFileStub(threads),
            jira_move_to_status: function(a) { moved.push(a); },
            jira_remove_label: function(a) { removed.push(a); },
            github_remove_label: function() { return '{}'; }
        }, {
            scm: runCaseScmStub(threads, comments)
        });
        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: response,
            customParams: {}
        });
        return { result: result, comments: comments, moved: moved, removed: removed };
    }

    function blockedComment(r) {
        return r.comments.filter(function(c) { return c.indexOf('Rework is **blocked**') !== -1; })[0] || '';
    }

    test('UT-1: 39-thread blocked case — comment < 2000 chars, response.md first, fold present', function() {
        var threads = [];
        for (var i = 1; i <= 39; i++) {
            threads.push(ghThread('PRRT_' + i, i, { body: 'Finding number ' + i + ' needs a fix' }));
        }
        var r = runCase('', threads, 'Agent needs a human decision before it can proceed.');
        assert.equal(r.result.success, false);
        assert.equal(r.result.blocked, true);
        var c = blockedComment(r);
        assert.ok(c, 'a blocked comment was posted');
        assert.ok(c.length < 2000, 'comment body under ~2000 chars, got ' + c.length);
        assert.ok(c.indexOf('Agent needs a human decision') < c.indexOf('<details>'),
            'response.md leads; the thread dump is folded away');
        assert.contains(c, '<details>');
        assert.contains(c, '…and 36 more');
        assert.deepEqual(r.moved.map(function(m) { return m.statusName; }), ['Blocked']);
    });

    test('UT-2: all open threads null-id — blocked path NOT taken on coverage grounds', function() {
        var threads = [
            ghThread(null, null, { body: 'red-head marker notice' }),
            ghThread(null, null, { body: 'prior blocked comment payload' })
        ];
        var r = runCase('', threads,
            'Only machine notices remain open — there is nothing actionable to reply to.');
        assert.equal(r.result.success, true, 'must complete normally, not loop back into Blocked');
        assert.equal(r.result.blocked, undefined);
        assert.equal(blockedComment(r), '', 'no blocked comment on the PR');
        assert.deepEqual(r.moved.map(function(m) { return m.statusName; }), ['In Review'],
            'ticket moves to In Review — the gh-395 week-long blocked loop is broken');
    });

    test('UT-4/REG-1: mixed null-id + addressable unaddressed threads — still blocked', function() {
        var threads = [
            ghThread('PRRT_real', 42, { body: 'A real unaddressed finding' }),
            ghThread(null, null, { body: 'machine notice' })
        ];
        var r = runCase('', threads, 'Some response that does not address the real finding.');
        assert.equal(r.result.blocked, true, 'one addressable unaddressed thread keeps the gate closed');
        var c = blockedComment(r);
        assert.contains(c, 'PRRT_real');
        assert.contains(c, 'excluded from the coverage gate', 'the null-id notice is reported as informational');
        assert.deepEqual(r.moved.map(function(m) { return m.statusName; }), ['Blocked']);
    });

    test('review follow-up (thread 3): the blocked header counts addressable threads only — the same quantity the gate uses', function() {
        var threads = [
            ghThread('PRRT_real', 42, { body: 'A real unaddressed finding' }),
            ghThread(null, null, { body: 'machine notice' })
        ];
        var r = runCase('', threads, 'Some response that does not address the real finding.');
        var c = blockedComment(r);
        assert.contains(c, '1 review thread(s) are still open',
            'header and gate must count the same quantity — addressable threads only');
        assert.contains(c, '2 open in total', 'the all-open total is reconciled in the header, not hidden');
    });

    test('AC4: no response.md on a blocked pass — the comment says so explicitly', function() {
        var threads = [ghThread('PRRT_real', 42, { body: 'A real unaddressed finding' })];
        var r = runCase('', threads, '');
        assert.equal(r.result.blocked, true);
        var c = blockedComment(r);
        assert.contains(c, 'agent wrote no response.md',
            'a silent omission re-arms the loop — the missing file must be called out');
    });
});

suite('pushReworkChanges.handleReworkBlocked — coverage-object snapshot (gh-1063 review thread 5)', function() {
    // The 11-positional-arg signature grew once per follow-up; the coverage
    // snapshot (open/unaddressed/unaddressable/total) now travels as ONE
    // buildReplyCoverage result — the same object the lap gate evaluates.
    function runBlocked(coverage) {
        var comments = [], moved = [], prLabelsAdded = [], prLabelsRemoved = [];
        var mod = loadPushReworkChangesModule({}).mod;
        var scm = {
            addComment: function(n, body) { comments.push(body); },
            addLabel: function(n, l) { prLabelsAdded.push(l); },
            removeLabel: function(n, l) { prLabelsRemoved.push(l); }
        };
        var tracker = {
            moveToStatus: function(key, status) { moved.push({ statusName: status }); },
            removeLabel: function() {}
        };
        var result = mod.handleReworkBlocked(scm, tracker,
            { number: 7, labels: [{ name: 'agent:rework' }, { name: 'agent:review' }] }, 'PROJ-9',
            { BLOCKED: 'Blocked' }, 'the agent reason', coverage, { metadata: {} });
        return { result: result, comments: comments, moved: moved,
            prLabelsAdded: prLabelsAdded, prLabelsRemoved: prLabelsRemoved };
    }

    function coverageOf(openThreads, unaddressed, unaddressable) {
        return {
            openCount: openThreads,
            targetedCount: openThreads - unaddressed.length,
            unaddressed: unaddressed,
            unaddressable: unaddressable,
            totalOpenCount: openThreads + unaddressable.length
        };
    }

    test('takes ONE coverage object: header count, fold, Blocked move and gh-1060 park all derive from it', function() {
        var r = runBlocked(coverageOf(1, [ghThread('PRRT_x', 5, { body: 'a real finding' })],
            [ghThread(null, null, { body: 'machine notice' })]));
        assert.equal(r.result.blocked, true);
        assert.equal(r.result.success, false);
        var c = r.comments.filter(function(x) { return x.indexOf('Rework is **blocked**') !== -1; })[0] || '';
        assert.contains(c, '1 review thread(s) are still open',
            'the header count comes from coverage.openCount — a positional openCount can no longer drift from the fold');
        assert.contains(c, '2 open in total', 'coverage.totalOpenCount reconciles the header');
        assert.contains(c, 'PRRT_x', 'coverage.unaddressed feeds the fold');
        assert.contains(c, 'excluded from the coverage gate', 'coverage.unaddressable is reported as informational');
        assert.deepEqual(r.moved.map(function(m) { return m.statusName; }), ['Blocked'],
            'the ticket still moves to Blocked');
        assert.deepEqual(r.prLabelsAdded, ['blocked'], 'the gh-1060 park still labels the PR blocked');
        assert.deepEqual(r.prLabelsRemoved.sort(), ['agent:review', 'agent:rework'],
            'both arms are stripped from the PR');
    });

    test('a no-notice coverage object renders the plain header with no reconciliation clause', function() {
        var r = runBlocked(coverageOf(2, [ghThread('PRRT_a', 1), ghThread('PRRT_b', 2)], []));
        var c = r.comments.filter(function(x) { return x.indexOf('Rework is **blocked**') !== -1; })[0] || '';
        assert.contains(c, '2 review thread(s) are still open');
        assert.notContains(c, 'open in total');
    });
});

// ── gh-957: the lap gate — a failed diff probe must never mislabel a progress lap ──
suite('pushReworkChanges.evaluateAuditResolveGate — failed probe (null) semantics (gh-957)', function() {

    function loadGate() {
        return loadPushReworkChangesForAction({}).mod.evaluateAuditResolveGate;
    }

    test('confirmed change (probe true) — progress lap, never blocked, no audit line', function() {
        var gate = loadGate();
        var d = gate(true, false, 2, 0);
        assert.equal(d.lapPushed, true);
        assert.equal(d.blocked, false);
        assert.equal(d.auditResolve, false);
        assert.equal(gate(true, true, 2, 1).lapPushed, true, 'either change signal marks progress');
    });

    test('confirmed no-change + incomplete coverage — blocked (agents#827 path unchanged)', function() {
        var gate = loadGate();
        var d = gate(false, false, 2, 1);
        assert.equal(d.blocked, true);
        assert.equal(d.auditResolve, false);
        assert.equal(d.lapPushed, false);
    });

    test('confirmed no-change + full coverage — audit-resolve (resolution only with the audit line)', function() {
        var gate = loadGate();
        var d = gate(false, false, 2, 0);
        assert.equal(d.blocked, false);
        assert.equal(d.auditResolve, true);
        assert.equal(d.lapPushed, false);
    });

    test('FAILED probe + landed commits — progress lap (the thread-5 fix: no false no-op escalation)', function() {
        var gate = loadGate();
        var d = gate(null, true, 2, 0);
        assert.equal(d.lapPushed, true, 'commitAndPush() knows real commits landed even when the diff probe failed');
        assert.equal(d.auditResolve, false, 'commits landed — the "no code change" audit claim would be a lie');
        assert.equal(d.blocked, false);
    });

    test('FAILED probe + no commits + full coverage — assumed no-change, audit line required', function() {
        var gate = loadGate();
        var d = gate(null, false, 2, 0);
        assert.equal(d.lapPushed, false);
        assert.equal(d.auditResolve, true, 'no commits and an unknown diff — resolution needs the audit trail');
        assert.equal(d.blocked, false, 'fail-open on a failed probe (agents#827 doctrine), not the blocked path');
    });

    test('no open threads — no audit-resolve regardless of the probe result', function() {
        var gate = loadGate();
        assert.equal(gate(null, false, 0, 0).auditResolve, false);
        assert.equal(gate(false, false, 0, 0).auditResolve, false);
    });

    test('inconsistent signals (probe says no change but a commit landed) — treated as progress, never a false audit claim', function() {
        var gate = loadGate();
        var d = gate(false, true, 2, 0);
        assert.equal(d.lapPushed, true);
        assert.equal(d.auditResolve, false);
        assert.equal(d.blocked, false);
    });
});

// ── gh-969: completion-tail helpers extracted from action for the CRAP ratchet ──
// Each helper is a behavior-preserving slice of the old action tail; these
// tests pin the observable behavior (comments posted, labels touched, SM
// triggers) so the extraction cannot drift.
suite('pushReworkChanges completion-tail helpers (gh-969 CRAP split)', function() {

    function loadTail(mocks, opts) {
        return loadPushReworkChangesForAction(mocks || {}, opts || {});
    }

    function prMock(extra) {
        return Object.assign({ number: 123, html_url: 'https://example.com/pr/123', head: { sha: 'f'.repeat(40) } }, extra || {});
    }

    test('postCompletionPrComment — replies posted posts only the gate-warning block and returns false', function() {
        var comments = [];
        var loaded = loadTail();
        var posted = loaded.mod.postCompletionPrComment(
            { addComment: function(n, b) { comments.push(b); } },
            prMock(), 'PROJ-123',
            'a fix summary', 'a fix summary', 2, '\n\n- warn 1', true);
        assert.equal(posted, false);
        assert.equal(comments.length, 1);
        assert.ok(comments[0].indexOf('## ⚠️ Non-blocking gate warnings') === 0);
        assert.ok(comments[0].indexOf('- warn 1') !== -1);
    });

    test('postCompletionPrComment — no replies + landed commits posts the summary via postPRComment', function() {
        var comments = [];
        var loaded = loadTail();
        var posted = loaded.mod.postCompletionPrComment(
            { addComment: function(n, b) { comments.push(b); } },
            prMock(), 'PROJ-123',
            'a fix summary with warnings', 'a fix summary with warnings', 0, '', true);
        assert.equal(posted, true, 'postPRComment reports the comment landed');
        assert.equal(comments.length, 1);
        assert.ok(comments[0].indexOf('a fix summary with warnings') !== -1);
    });

    test('postCompletionPrComment — nothing to say posts nothing and returns false', function() {
        var comments = [];
        var loaded = loadTail();
        var posted = loaded.mod.postCompletionPrComment(
            { addComment: function(n, b) { comments.push(b); } },
            prMock(), 'PROJ-123', 'short', 'short', 0, '', false);
        assert.equal(posted, false);
        assert.equal(comments.length, 0);
    });

    test('postCompletionPrComment — no replies + meaningful summary (no commits) still posts', function() {
        var comments = [];
        var loaded = loadTail();
        var longSummary = 'x'.repeat(60);
        var posted = loaded.mod.postCompletionPrComment(
            { addComment: function(n, b) { comments.push(b); } },
            prMock(), 'PROJ-123', longSummary, longSummary, 0, '', false);
        assert.equal(posted, true);
        assert.equal(comments.length, 1);
    });

    test('finalizeTicketState — moves status, assigns initiator, removes WIP + SM labels', function() {
        var moves = [], assigns = [], removed = [];
        var loaded = loadTail();
        var handTracker = {
            moveToStatus: function(k, s) { moves.push({ key: k, status: s }); },
            assignTo: function(k, id) { assigns.push({ key: k, id: id }); },
            removeLabel: function(k, l) { removed.push({ key: k, label: l }); }
        };
        loaded.mod.finalizeTicketState(handTracker, 'PROJ-123', { IN_REVIEW: 'In Review' },
            { initiator: 'u-1', metadata: { contextId: 'ctx' } }, {});
        assert.deepEqual(moves, [{ key: 'PROJ-123', status: 'In Review' }]);
        assert.deepEqual(assigns, [{ key: 'PROJ-123', id: 'u-1' }]);
        assert.deepEqual(removed, [{ key: 'PROJ-123', label: 'ctx_wip' }]);
    });

    test('noopLapDecisions — gate open with zero resolutions re-arms agent:rework with the no-op comment', function() {
        var labels = [], comments = [];
        var loaded = loadTail();
        var tracker = { addLabel: function(k, l) { labels.push(l); } };
        var scm = { addComment: function(n, b) { comments.push(b); } };
        assert.equal(loaded.mod.latchGateOpen(false, false, prMock()), true);
        loaded.mod.noopLapDecisions(scm, tracker, prMock(), 'PROJ-123', false, false, 0);
        assert.deepEqual(labels, ['agent:rework']);
        assert.equal(comments.length, 1);
        assert.ok(comments[0].indexOf('no new commits') !== -1);
    });

    test('noopLapDecisions — resolutions this lap suppress the re-arm; a fresh review leaves it quiet', function() {
        var labels = [], comments = [];
        var loaded = loadTail();
        var tracker = { addLabel: function(k, l) { labels.push(l); } };
        var scm = { addComment: function(n, b) { comments.push(b); } };
        loaded.mod.noopLapDecisions(scm, tracker, prMock(), 'PROJ-123', false, false, 3);
        assert.equal(labels.length, 0, 'resolved laps are owned by the threadsResolved sweep');
        loaded.mod.noopLapDecisions(scm, tracker, prMock(), 'PROJ-123', false, true, 0);
        assert.equal(labels.length, 0, 'fresh review wanted — no re-arm');
        assert.equal(loaded.mod.latchGateOpen(false, true, prMock()), false);
        assert.equal(loaded.mod.latchGateOpen(true, false, prMock()), false);
    });

    test('stickyApprovalNotice — posts the sticky-approval comment once', function() {
        var comments = [];
        var loaded = loadTail();
        loaded.mod.stickyApprovalNotice({ addComment: function(n, b) { comments.push(b); } }, prMock(), true);
        assert.equal(comments.length, 1);
        assert.ok(comments[0].indexOf('sticky') !== -1);
        loaded.mod.stickyApprovalNotice({ addComment: function(n, b) { comments.push(b); } }, prMock(), false);
        assert.equal(comments.length, 1, 'not sticky — no notice');
    });

    test('rearmNoopRework — a MERGED PR is never re-armed (fresh probe at re-arm time)', function() {
        var labels = [], comments = [];
        var loaded = loadTail({
            github_get_pr: function() {
                return JSON.stringify({ number: 123, state: 'closed', merged: true });
            }
        });
        var tracker = { addLabel: function(k, l) { labels.push(l); } };
        var scm = { addComment: function(n, b) { comments.push(b); } };
        loaded.mod.rearmNoopRework(scm, tracker, prMock(), 'PROJ-123', { owner: 'acme', repo: 'widget' });

        assert.equal(labels.length, 0, 'no agent:rework on a merged PR');
        assert.equal(comments.length, 0, 'no no-op rework comment on a merged PR');
    });

    test('rearmNoopRework — a CLOSED (not merged) PR is terminal too', function() {
        var labels = [], comments = [];
        var loaded = loadTail({
            github_get_pr: function() {
                return JSON.stringify({ number: 123, state: 'closed', merged: false });
            }
        });
        var tracker = { addLabel: function(k, l) { labels.push(l); } };
        var scm = { addComment: function(n, b) { comments.push(b); } };
        loaded.mod.rearmNoopRework(scm, tracker, prMock(), 'PROJ-123', { owner: 'acme', repo: 'widget' });

        assert.equal(labels.length, 0, 'no agent:rework on a closed PR');
        assert.equal(comments.length, 0, 'no comment on a closed PR');
    });

    test('rearmNoopRework — an OPEN PR re-arms exactly as before (regression)', function() {
        var labels = [], comments = [];
        var loaded = loadTail({
            github_get_pr: function() {
                return JSON.stringify({ number: 123, state: 'open', merged: false });
            }
        });
        var tracker = { addLabel: function(k, l) { labels.push(l); } };
        var scm = { addComment: function(n, b) { comments.push(b); } };
        loaded.mod.rearmNoopRework(scm, tracker, prMock(), 'PROJ-123', { owner: 'acme', repo: 'widget' });

        assert.deepEqual(labels, ['agent:rework'], 'the re-arm lands on an open PR');
        assert.equal(comments.length, 1, 'the no-op comment posts');
    });

    test('rearmNoopRework — probe failure fails OPEN (legacy re-arm semantics)', function() {
        var labels = [], comments = [];
        var loaded = loadTail({
            github_get_pr: function() { throw new Error('github_get_pr failed'); }
        });
        var tracker = { addLabel: function(k, l) { labels.push(l); } };
        var scm = { addComment: function(n, b) { comments.push(b); } };
        loaded.mod.rearmNoopRework(scm, tracker, prMock(), 'PROJ-123', { owner: 'acme', repo: 'widget' });

        assert.deepEqual(labels, ['agent:rework'], 'fail-open: unknown terminality keeps the re-arm');
        assert.equal(comments.length, 1);
    });

    // gh-1369 rework round 2 (thread PRRT_kwDORYAuYs60bFYN, the CI `crap`
    // ratchet): the terminal-guard branch raised rearmNoopRework's CC while
    // its two catch paths had zero coverage — CRAP 8.5 broke the
    // "CRAP may only decrease" ratchet. Both throws are pinned non-fatal
    // here: a label/comment API failure must never abort the no-op notice.
    test('rearmNoopRework — addLabel failure is non-fatal (CRAP coverage)', function() {
        var comments = [];
        var loaded = loadTail({ github_get_pr: function() { return JSON.stringify({ state: 'open' }); } });
        var tracker = { addLabel: function() { throw new Error('label api down'); } };
        var scm = { addComment: function(n, b) { comments.push(b); } };
        loaded.mod.rearmNoopRework(scm, tracker, prMock(), 'PROJ-123', { owner: 'acme', repo: 'widget' });
        assert.equal(comments.length, 1, 'the no-op comment still posts after a label failure');
    });

    test('rearmNoopRework — addComment failure is non-fatal (CRAP coverage)', function() {
        var labels = [];
        var loaded = loadTail({ github_get_pr: function() { return JSON.stringify({ state: 'open' }); } });
        var tracker = { addLabel: function(k, l) { labels.push(l); } };
        var scm = { addComment: function() { throw new Error('comment api down'); } };
        loaded.mod.rearmNoopRework(scm, tracker, prMock(), 'PROJ-123', { owner: 'acme', repo: 'widget' });
        assert.deepEqual(labels, ['agent:rework'], 'the re-arm label still lands after a comment failure');
    });

    test('noopLapDecisions — repoInfo reaches the guard: merged probe suppresses, resolutions path unaffected', function() {
        var labels = [], comments = [];
        var loaded = loadTail({
            github_get_pr: function() {
                return JSON.stringify({ number: 123, state: 'closed', merged: true });
            }
        });
        var tracker = { addLabel: function(k, l) { labels.push(l); } };
        var scm = { addComment: function(n, b) { comments.push(b); } };
        loaded.mod.noopLapDecisions(scm, tracker, prMock(), 'PROJ-123', false, false, 0,
            { owner: 'acme', repo: 'widget' });
        assert.equal(labels.length, 0, 'terminal probe suppresses the re-arm through noopLapDecisions');

        loaded.mod.noopLapDecisions(scm, tracker, prMock(), 'PROJ-123', false, false, 3,
            { owner: 'acme', repo: 'widget' });
        assert.equal(labels.length, 0, 'resolved laps still suppress on their own');
    });

    test('clearAiReviewedLatch — no fresh review wanted is a quiet no-op (no github_remove_label global in the harness)', function() {
        var loaded = loadTail();
        // must not throw even with a null repoInfo and no global stub
        loaded.mod.clearAiReviewedLatch(prMock(), false, null);
        loaded.mod.clearAiReviewedLatch(prMock(), true, { owner: 'o', repo: 'r' });
    });

    test('autoStartReviewSkipReason — the three skip reasons and the go-ahead', function() {
        var loaded = loadTail();
        var reason = loaded.mod.autoStartReviewSkipReason;
        assert.equal(reason(false, false, { fields: { labels: [] } }), 'rework pushed no new commits (token guard)');
        assert.equal(reason(true, true, { fields: { labels: [] } }), 'pr_approved is sticky on the PR (owner rule 2026-09-21)');
        assert.equal(reason(true, false, { fields: { labels: ['pr_approved'] } }), 'ticket has pr_approved label');
        assert.equal(reason(true, false, { fields: { labels: [] } }), null);
    });

    test('runAutoStartReview — not configured only wakes the SM; configured + clean triggers the workflow', function() {
        var smIdle = 0, triggered = 0;
        var autoStartMock = {
            triggerSmIfIdle: function() { smIdle++; },
            triggerConfiguredWorkflowForTicket: function() { triggered++; return true; }
        };
        var loaded = loadTail({}, { autoStart: autoStartMock });
        var params = { ticket: { key: 'PROJ-123', fields: { labels: [] } } };
        var started = loaded.mod.runAutoStartReview(prMock(), {}, 'PROJ-123', params, params,
            { autoStartReview: true, autoStartReviewConfigFile: 'review.yml' }, true, false);
        assert.equal(started, true);
        assert.equal(triggered, 1);
        assert.equal(smIdle, 0, 'a started review must not also wake the SM');
        started = loaded.mod.runAutoStartReview(prMock(), {}, 'PROJ-123', params, params, {}, true, false);
        assert.equal(started, false);
        assert.equal(smIdle, 1, 'not configured — SM idles wake');
        started = loaded.mod.runAutoStartReview(prMock(), {}, 'PROJ-123', params, params,
            { autoStartReview: true, autoStartReviewConfigFile: 'review.yml' }, false, false);
        assert.equal(started, false);
        assert.equal(smIdle, 2, 'skipped (token guard) — SM idles wake');
    });

    test('runAutoStartReview — a throwing trigger degrades to the SM wake', function() {
        var smIdle = 0;
        var autoStartMock = {
            triggerSmIfIdle: function() { smIdle++; },
            triggerConfiguredWorkflowForTicket: function() { throw new Error('boom'); }
        };
        var loaded = loadTail({}, { autoStart: autoStartMock });
        var params = { ticket: { key: 'PROJ-123', fields: { labels: [] } } };
        var started = loaded.mod.runAutoStartReview(prMock(), {}, 'PROJ-123', params, params,
            { autoStartReview: true, autoStartReviewConfigFile: 'review.yml' }, true, false);
        assert.equal(started, false);
        assert.equal(smIdle, 1);
    });

    test('stampCompletionLapMarker — stamps a machine lap marker on the PR', function() {
        var comments = [];
        var loaded = loadTail();
        var scm = { addComment: function(n, b) { comments.push(b); } };
        loaded.mod.stampCompletionLapMarker(scm, prMock(), 'PROJ-123',
            { lapPushed: true }, { resolved: 2 });
        assert.equal(comments.length, 1);
        assert.ok(comments[0].indexOf('dmtools:rework-lap') !== -1);
        assert.ok(comments[0].indexOf('pushed 1') !== -1, 'a real change landed — the lap is not a no-op');
    });

    test('postCompletionTokenUsage + cacheCompletionArtifacts — never throw on the completion path', function() {
        var loaded = loadTail();
        loaded.mod.cacheCompletionArtifacts({ ticket: { key: 'PROJ-123' } });
        loaded.mod.postCompletionTokenUsage({ initiator: 'u-1' }, 'PROJ-123');
        assert.deepEqual(loaded.mod.resolveCustomParams({ customParams: { a: 1 } }, null, {}), { a: 1 });
        assert.deepEqual(loaded.mod.resolveCustomParams({}, null, { patch: { customParams: { b: 2 } } }), { b: 2 });
        assert.deepEqual(loaded.mod.resolveCustomParams({}, null, {}), {});
    });
});

suite('pushReworkChanges.action — failed diff probe never stamps a false no-op lap (gh-957)', function() {
    var BASE = 'd'.repeat(40);

    // The leg always lands on its expected branch and pushes fine; only the
    // hasRealCodeChanges diff probe is parameterized.
    function lapGateCli(diffProbe) {
        return function(a) {
            if (a.command === 'git branch --show-current') return 'bug/PROJ-123\n';
            if (a.command.indexOf('git ls-remote --heads origin') === 0) {
                return '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/bug/PROJ-123\n';
            }
            if (a.command.indexOf('git diff --name-only') === 0 && diffProbe === 'THROW') throw new Error('git failed');
            return '';
        };
    }

    // One open thread in the input snapshot, fully covered by the reply below.
    function lapGateFileRead() {
        return function(a) {
            var p = a && (a.path || a);
            if (p.indexOf('rework_setup_failed.md') !== -1) throw new Error('nope');
            if (p.indexOf('pr_info.md') !== -1) return '**Branch**: `bug/PROJ-123` → `develop`';
            if (p.indexOf('rework_base_head.txt') !== -1) return BASE;
            if (p.indexOf('pr_discussions_raw.json') !== -1) {
                return JSON.stringify({ threads: [{ threadId: 'T1', rootCommentId: 11, resolved: false }] });
            }
            return null;
        };
    }

    function lapGateScm(capture) {
        return {
            addComment: function(n, body) { capture.comments.push(String(body)); },
            resolveThread: function(n, t) { capture.resolved.push(t); },
            replyToThread: function(n, thread, text) { capture.replies.push(String(text)); }
        };
    }

    function lapGateOutputFiles() {
        return {
            readOutputFile: function(name) {
                if (name === 'review_replies.json') {
                    return JSON.stringify({ replies: [
                        { inReplyToId: 11, threadId: 'T1', reply: 'Already addressed on this head.' }
                    ] });
                }
                return null;
            }
        };
    }

    // diffProbe 'THROW' makes the hasRealCodeChanges probe fail (null);
    // noCommits: the leg's own commit lands nothing.
    function runLapGateAction(diffProbe, opts) {
        opts = opts || {};
        var capture = { resolved: [], replies: [], comments: [] };
        var loaded = loadPushReworkChangesForAction({
            cli_execute_command: lapGateCli(diffProbe),
            file_read: lapGateFileRead()
        }, {
            stagedDiffStat: opts.noCommits ? function() { return ''; } : undefined,
            scm: lapGateScm(capture),
            outputFiles: lapGateOutputFiles()
        });
        capture.result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: 'Fix summary long enough to be a meaningful rework completion summary.',
            customParams: {}
        });
        return capture;
    }

    test('probe failed but commits landed: the lap marker records pushed=1 and replies carry NO audit line', function() {
        var r = runLapGateAction('THROW', {});
        assert.equal(r.result.success, true);
        assert.equal(r.resolved.length, 1, 'the covered thread is resolved');
        assert.equal(r.replies.length, 1);
        assert.notContains(r.replies[0], 'Audit (gh-957)', 'changes landed — no "no code change required" claim');
        var marker = r.comments.filter(function(c) { return c.indexOf('📓 rework lap on head') !== -1; });
        assert.equal(marker.length, 1, 'exactly one lap marker was stamped');
        assert.contains(marker[0], 'pushed 1', 'a genuine progress lap — the SM guard must not count it as a no-op');
    });

    test('probe failed and no commits landed: replies carry the audit line and the marker records pushed=0', function() {
        var r = runLapGateAction('THROW', { noCommits: true });
        assert.equal(r.result.success, true);
        assert.equal(r.resolved.length, 1, 'full reply coverage — audit-resolve is allowed');
        assert.equal(r.replies.length, 1);
        assert.contains(r.replies[0], 'Audit (gh-957)', 'resolution without a confirmed change needs the audit trail');
        var marker = r.comments.filter(function(c) { return c.indexOf('📓 rework lap on head') !== -1; });
        assert.equal(marker.length, 1);
        assert.contains(marker[0], 'pushed 0', 'no commits landed — this IS an empty lap');
    });
});


// ── agents#895: squash the timer's WIP auto-save commits (opt-in) ────────────
suite('pushReworkChanges.commitAndPush — squashReworkWip (agents#895)', function() {

    function run(subjects, customParams, opts) {
        opts = opts || {};
        var commands = [];
        var mod = loadPushReworkChangesForCommitAndPush({
            file_read: function(args) {
                if (args.path.indexOf('pr_info.md') !== -1) return '**Branch**: `bug/PROJ-123` → `develop`';
                if (args.path.indexOf('rework_base_head.txt') !== -1) return opts.noBase ? null : 'abc1234\n';
                return null;
            },
            cli_execute_command: function(args) {
                commands.push(args.command);
                if (args.command === 'git branch --show-current') return 'bug/PROJ-123\n';
                if (args.command.indexOf('git rev-list --merges') === 0) return opts.merge ? 'deadbeef\n' : '';
                if (args.command.indexOf('git log --format=%s') === 0) return subjects.join('\n') + '\n';
                if (args.command.indexOf('git ls-remote --heads origin bug/PROJ-123') === 0) return '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/bug/PROJ-123\n';
                return '';
            }
        });
        mod.commitAndPush('PROJ-123', baseConfig(), customParams);
        return commands;
    }
    function has(cmds, part) { return cmds.some(function(c) { return c.indexOf(part) !== -1; }); }

    function gitStubFromTable(commands, table) {
        return function(args) {
            commands.push(args.command);
            for (var key in table) {
                if (args.command.indexOf(key) !== -1) {
                    var v = table[key];
                    if (v && v.__throw) throw new Error(v.__throw);
                    return v;
                }
            }
            return '';
        };
    }

    test('gh-1553: a git failure inside the squash inspection is caught — history untouched', function() {
        var commands = [];
        var mod = loadPushReworkChangesForCommitAndPush({
            file_read: function(args) {
                if (args.path.indexOf('pr_info.md') !== -1) return '**Branch**: `bug/PROJ-123` → `develop`';
                if (args.path.indexOf('rework_base_head.txt') !== -1) return 'abc1234\n';
                return null;
            },
            cli_execute_command: gitStubFromTable(commands, {
                'git branch --show-current': 'bug/PROJ-123\n',
                'git rev-list': { __throw: 'git boom' },
                'git log': { __throw: 'git boom' },
                'git ls-remote --heads origin bug/PROJ-123': '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/bug/PROJ-123\n'
            })
        });
        mod.commitAndPush('PROJ-123', baseConfig(), { squashReworkWip: true });
        assert.ok(!has(commands, 'git reset --soft'), 'a failed inspection never rewrites history');
        assert.ok(has(commands, 'git push'), 'the squash failure is non-fatal: the normal push still proceeds');
    });

    test('gh-1553: a self-heal base merge in the range survives the squash — reset targets the merge, not the pre-merge base', function() {
        var commands = [];
        var mod = loadPushReworkChangesForCommitAndPush({
            file_read: function(args) {
                if (args.path.indexOf('pr_info.md') !== -1) return '**Branch**: `bug/PROJ-123` → `develop`';
                if (args.path.indexOf('rework_base_head.txt') !== -1) return 'abc1234\n';
                return null;
            },
            cli_execute_command: gitStubFromTable(commands, {
                'git branch --show-current': 'bug/PROJ-123\n',
                '--no-merges --format=%s': 'PROJ-123 WIP auto-save a\nPROJ-123 WIP auto-save b\n',
                '--merges --format=%s': "Merge remote-tracking branch 'origin/main' into ai/PROJ-123\n",
                '--merges abc1234..HEAD': 'deadbee\n',
                'git log --format=%s': 'PROJ-123 WIP auto-save a\nPROJ-123 WIP auto-save b\n',
                'git ls-remote --heads origin bug/PROJ-123': '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/bug/PROJ-123\n'
            })
        });
        mod.commitAndPush('PROJ-123', baseConfig(), { squashReworkWip: true });
        assert.ok(has(commands, 'git reset --soft deadbee'), 'reset targets the self-heal merge — the merge commit survives the squash');
        assert.ok(!has(commands, 'git reset --soft abc1234'), 'the pre-merge base is never the reset target (would flatten base content into the PR diff)');
        assert.ok(has(commands, 'git commit -m "PROJ-123 rework"'));
        assert.ok(has(commands, '--force-with-lease'));
    });

    test('only WIP auto-save commits since the base: soft reset, one rework commit, force-with-lease push', function() {
        var cmds = run(['PROJ-123 WIP auto-save 2026-10-13T21-52-12', 'PROJ-123 WIP auto-save 2026-10-13T21-58-01'], { squashReworkWip: true });
        assert.ok(has(cmds, 'git reset --soft abc1234'));
        assert.ok(has(cmds, 'git commit -m "PROJ-123 rework"'));
        assert.ok(has(cmds, 'git push -u --force-with-lease origin bug/PROJ-123'));
    });

    test('default (option omitted): squashes WIP auto-save commits by default (gh-1472)', function() {
        var cmds = run(['PROJ-123 WIP auto-save a', 'PROJ-123 WIP auto-save b'], {});
        assert.ok(has(cmds, 'git reset --soft abc1234'));
        assert.ok(has(cmds, '--force-with-lease'));
    });

    test('explicitly disabled (squashReworkWip: false): history untouched, plain push', function() {
        var cmds = run(['PROJ-123 WIP auto-save a', 'PROJ-123 WIP auto-save b'], { squashReworkWip: false });
        assert.ok(!has(cmds, 'git reset --soft'));
        assert.ok(!has(cmds, '--force-with-lease'));
    });

    test('a foreign commit in the range: nothing is squashed', function() {
        var cmds = run(['PROJ-123 WIP auto-save a', 'someone else fixed it'], { squashReworkWip: true });
        assert.ok(!has(cmds, 'git reset --soft'));
        assert.ok(!has(cmds, '--force-with-lease'));
    });

    test('missing rework base marker or a non-self-heal merge commit: nothing is squashed', function() {
        var a = run(['PROJ-123 WIP auto-save a', 'PROJ-123 WIP auto-save b'], { squashReworkWip: true }, { noBase: true });
        assert.ok(!has(a, 'git reset --soft'));
        var b = run(['PROJ-123 WIP auto-save a', 'PROJ-123 WIP auto-save b'], { squashReworkWip: true }, { merge: true });
        assert.ok(!has(b, 'git reset --soft'));
    });

    test('a single WIP commit is left as is (nothing to squash)', function() {
        var cmds = run(['PROJ-123 WIP auto-save a'], { squashReworkWip: true });
        assert.ok(!has(cmds, 'git reset --soft'));
    });

    test('self-heal merge commit + mixed ticket/WIP commits are squashed cleanly (gh-1472)', function() {
        var commands = [];
        var mod = loadPushReworkChangesForCommitAndPush({
            file_read: function(args) {
                if (args.path.indexOf('pr_info.md') !== -1) return '**Branch**: `bug/PROJ-123` → `develop`';
                if (args.path.indexOf('rework_base_head.txt') !== -1) return 'abc1234\n';
                return null;
            },
            cli_execute_command: function(args) {
                commands.push(args.command);
                if (args.command === 'git branch --show-current') return 'bug/PROJ-123\n';
                if (args.command.indexOf('git rev-list --merges') === 0) return 'mergesha\n';
                if (args.command.indexOf('git log --merges --format=%s') === 0) {
                    return "Merge branch 'origin/bug/PROJ-123' into bug/PROJ-123\n";
                }
                if (args.command.indexOf('git log --no-merges --format=%s') === 0) {
                    return 'PROJ-123 WIP auto-save 1\nPROJ-123 address review thread\n';
                }
                if (args.command.indexOf('git ls-remote --heads origin bug/PROJ-123') === 0) {
                    return '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/bug/PROJ-123\n';
                }
                return '';
            }
        });
        mod.commitAndPush('PROJ-123', baseConfig(), {});
        // gh-1553: the squash still happens across a self-heal merge, but the reset
        // now targets the MERGE (so it survives as a merge commit) instead of the
        // pre-merge base (which flattened base-branch content into the PR diff).
        assert.ok(has(commands, 'git reset --soft mergesha'));
        assert.ok(!has(commands, 'git reset --soft abc1234'));
        assert.ok(has(commands, 'git commit -m "PROJ-123 rework"'));
        assert.ok(has(commands, 'git push -u --force-with-lease origin bug/PROJ-123'));
    });

    test('gh-1501: clean working tree + local commits ahead of origin still squashes prior WIP auto-save + agent commits and force-pushes', function() {
        var commands = [];
        var mod = loadCommitAndPush1082({
            file_read: function(args) {
                if (args.path.indexOf('pr_info.md') !== -1) return '**Branch**: `bug/PROJ-123` → `develop`';
                if (args.path.indexOf('rework_base_head.txt') !== -1) return 'abc1234\n';
                return null;
            },
            cli_execute_command: function(args) {
                commands.push(args.command);
                if (args.command === 'git branch --show-current') return 'bug/PROJ-123\n';
                if (args.command.indexOf('git rev-list --merges') === 0) return '';
                if (args.command.indexOf('git log --format=%s') === 0) {
                    return 'PROJ-123: fix review thread\nPROJ-123 WIP auto-save 2026-11-15T16-00-00\n';
                }
                if (args.command.indexOf('git log origin/bug/PROJ-123..HEAD --oneline') === 0) {
                    return 'deadbee PROJ-123: fix review thread\n';
                }
                if (args.command.indexOf('git ls-remote --heads origin bug/PROJ-123') === 0) {
                    return '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/bug/PROJ-123\n';
                }
                return '';
            }
        }, {
            './common/pullRequest.js': Object.assign({}, PR_HELPER_REAL, {
                readStagedDiffStat: function() { return ''; },
                syncBranchWithBase: function() { return { success: true, updated: false }; }
            })
        });
        var res = mod.commitAndPush('PROJ-123', baseConfig(), {});
        assert.equal(res.hasChanges, true);
        assert.ok(has(commands, 'git reset --soft abc1234'));
        assert.ok(has(commands, 'git commit -m "PROJ-123 rework"'));
        assert.ok(has(commands, 'git push -u --force-with-lease origin bug/PROJ-123'));
    });
});

// ── gh-1011: action stage helpers (pre/post-push gates, commit recovery) ────
// Characterization tests pinning the failure/resume branches of the extracted
// stage helpers: gate failures throw into the outer catch, one resume attempt
// is made per failure mode, and every failure posts its specific comment.

function statefulFeedbackLoop(behavior) {
    var calls = { quality: 0, policy: 0, postPublish: 0, resume: 0 };
    return {
        runQualityGates: function() {
            calls.quality++;
            return behavior.quality(calls.quality);
        },
        runPolicyGates: function() {
            calls.policy++;
            return behavior.policy(calls.policy);
        },
        runPostPublishGates: function() {
            calls.postPublish++;
            return behavior.postPublish(calls.postPublish);
        },
        resumeAgent: function() {
            calls.resume++;
            return behavior.resume(calls.resume);
        },
        calls: calls
    };
}

function happyGates() {
    return { success: true };
}

suite('pushReworkChanges.action — stage gates and commit recovery (gh-1011)', function() {

    test('a failing pre-push quality gate fails the step with the gate error and an error comment', function() {
        var fl = statefulFeedbackLoop({
            quality: function() { return { success: false, failedGate: 'unit-tests', error: '3 tests red' }; },
            policy: happyGates,
            postPublish: happyGates,
            resume: function() { return { attempted: false }; }
        });
        var loaded = loadPushReworkChangesForAction({}, { feedbackLoop: fl });

        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: 'Some fix summary.'
        });

        assert.equal(result.success, false);
        assert.contains(result.error, 'Quality gate failed before rework push: unit-tests');
        assert.contains(result.error, '3 tests red');
        assert.equal(loaded.resumeAgentCalls.length, 1, 'one outer-catch resume attempt');
        assert.equal(fl.calls.postPublish, 0, 'post-publish gates never run after a pre-push gate failure');
        assert.ok(
            loaded.jiraPostCommentCalls.some(function(c) {
                return c.comment.indexOf('❌ Rework Workflow Error') !== -1 &&
                    c.comment.indexOf('Quality gate failed before rework push') !== -1;
            }),
            'the tracker carries the error comment, got: ' + JSON.stringify(loaded.jiraPostCommentCalls)
        );
    });

    test('a failing pre-push policy gate fails the step with the policy error', function() {
        var fl = statefulFeedbackLoop({
            quality: happyGates,
            policy: function() { return { success: false, failedGate: 'no-todo-markers', error: 'found TODO' }; },
            postPublish: happyGates,
            resume: function() { return { attempted: false }; }
        });
        var loaded = loadPushReworkChangesForAction({}, { feedbackLoop: fl });

        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: 'Some fix summary.'
        });

        assert.equal(result.success, false);
        assert.contains(result.error, 'Policy gate failed before rework push: no-todo-markers');
        assert.ok(
            loaded.jiraPostCommentCalls.some(function(c) {
                return c.comment.indexOf('Policy gate failed before rework push') !== -1;
            }),
            'the tracker carries the policy-gate error'
        );
    });

    test('non-blocking gate failures do not block the push but appear in the completion comment', function() {
        var prComments = [];
        var fl = statefulFeedbackLoop({
            quality: function() { return { success: true, nonBlockingFailures: [{ name: 'spotbugs', error: '2 findings' }] }; },
            policy: function() { return { success: true, nonBlockingFailures: [{ name: 'dep-scan', error: '1 warn' }] }; },
            postPublish: happyGates,
            resume: function() { return { attempted: false }; }
        });
        var loaded = loadPushReworkChangesForAction({}, {
            feedbackLoop: fl,
            scm: {
                addComment: function(prNumber, body) { prComments.push({ prNumber: prNumber, body: body }); }
            }
        });

        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: 'Some fix summary that should be pushed normally.'
        });

        assert.equal(result.success, true, 'non-blocking failures never fail the step');
        assert.equal(result.branchName, 'bug/PROJ-123');
        var combined = prComments.map(function(c) { return c.body; }).join('\n---\n');
        assert.contains(combined, '⚠️ **Non-blocking gate warnings** (did not block this push):');
        assert.contains(combined, '- **spotbugs**: 2 findings');
        assert.contains(combined, '- **dep-scan**: 1 warn');
    });

    test('a git failure during commitAndPush posts the rework-push-failed comment and returns the error', function() {
        var fl = statefulFeedbackLoop({
            quality: happyGates,
            policy: happyGates,
            postPublish: happyGates,
            resume: function() { return { attempted: false }; }
        });
        var loaded = loadPushReworkChangesForAction({
            cli_execute_command: function(args) {
                var c = args.command || '';
                if (c === 'git branch --show-current') return 'bug/PROJ-123\n';
                if (c.indexOf('git ls-remote --heads origin') === 0) {
                    return '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/bug/PROJ-123\n';
                }
                if (c.indexOf('git commit') === 0) {
                    throw new Error('commit boom: nothing to commit after filter');
                }
                return '';
            },
            jira_post_comment: function(args) { throw new Error('tracker down'); }
        }, { feedbackLoop: fl });

        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: 'Some fix summary.'
        });

        assert.equal(result.success, false);
        assert.contains(result.error, 'commit boom', 'the git error is surfaced verbatim');
        assert.equal(fl.calls.resume, 1, 'one resume attempt on the git failure');
        assert.equal(fl.calls.postPublish, 0, 'post-publish gates never run after a push failure');
    });

    test('a git failure with a granted resume re-enters the action once, then fails honestly', function() {
        var fl = statefulFeedbackLoop({
            quality: happyGates,
            policy: happyGates,
            postPublish: happyGates,
            resume: function(n) { return { attempted: n === 1 }; }
        });
        var loaded = loadPushReworkChangesForAction({
            cli_execute_command: function(args) {
                var c = args.command || '';
                if (c === 'git branch --show-current') return 'bug/PROJ-123\n';
                if (c.indexOf('git ls-remote --heads origin') === 0) {
                    return '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/bug/PROJ-123\n';
                }
                if (c.indexOf('git commit') === 0) {
                    throw new Error('commit boom');
                }
                return '';
            }
        }, { feedbackLoop: fl });

        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: 'Some fix summary.'
        });

        assert.equal(fl.calls.resume, 2, 'first failure resumes, re-entered action fails again and resumes no more');
        assert.equal(result.success, false);
        assert.contains(result.error, 'commit boom');
        assert.ok(
            loaded.jiraPostCommentCalls.some(function(c) {
                return c.comment.indexOf('❌ Rework Push Failed') !== -1;
            }),
            'the re-entered failure posts the rework-push-failed comment, got: ' +
                JSON.stringify(loaded.jiraPostCommentCalls)
        );
    });

    test('a failing post-publish gate posts the quality-gate-failed comment and returns the gate error', function() {
        var fl = statefulFeedbackLoop({
            quality: happyGates,
            policy: happyGates,
            postPublish: function() { return { success: false, failedGate: 'integration-probe', error: 'probe red' }; },
            resume: function() { return { attempted: false }; }
        });
        var loaded = loadPushReworkChangesForAction({}, { feedbackLoop: fl });

        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: 'Some fix summary.'
        });

        assert.equal(result.success, false);
        assert.contains(result.error, 'Post-publish quality gate failed: integration-probe');
        assert.contains(result.error, 'probe red');
        assert.equal(fl.calls.resume, 0, 'the post-publish failure path has no resume of its own');
        assert.ok(
            loaded.jiraPostCommentCalls.some(function(c) {
                return c.comment.indexOf('❌ Rework Quality Gate Failed') !== -1 &&
                    c.comment.indexOf('Post-publish quality gate failed') !== -1;
            }),
            'the tracker carries the post-publish gate comment'
        );
    });

    test('a post-publish gate requesting a resume re-enters the action, which then completes', function() {
        var fl = statefulFeedbackLoop({
            quality: happyGates,
            policy: happyGates,
            postPublish: function(n) {
                if (n === 1) return { success: false, failedGate: 'flaky-probe', error: 'timeout', resumeAttempted: true };
                return { success: true };
            },
            resume: function() { return { attempted: false }; }
        });
        var loaded = loadPushReworkChangesForAction({}, { feedbackLoop: fl });

        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: 'Some fix summary that should be pushed normally.'
        });

        assert.equal(fl.calls.postPublish, 2, 'the gate re-runs after the resume');
        assert.equal(result.success, true, 'the re-entered action completes normally');
        assert.equal(result.branchName, 'bug/PROJ-123');
    });

    test('an error before the tracker is probed rebuilds one from config for the error comment', function() {
        var fl = statefulFeedbackLoop({
            quality: happyGates,
            policy: happyGates,
            postPublish: happyGates,
            resume: function() { return { attempted: false }; }
        });
        var explodingConfig = {};
        Object.defineProperty(explodingConfig, 'jira', {
            enumerable: true,
            get: function() { throw new Error('config boom'); }
        });
        var loaded = loadPushReworkChangesForAction({}, { config: explodingConfig, feedbackLoop: fl });

        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: 'Some fix summary.'
        });

        assert.equal(result.success, false);
        assert.contains(result.error, 'config boom');
        assert.equal(loaded.resumeAgentCalls.length, 1, 'the outer catch still attempts one resume');
        assert.equal(loaded.jiraPostCommentCalls.length, 0, 'tracker rebuild fails the same way — no error comment, never a rethrow');
    });
});

// ── gh-1119 AC6b: owned CI violations may not be dismissed as unrelated ──────

suite('pushReworkChanges.readInputViolations (gh-1119)', function() {

    function loadWithFiles(fileMap) {
        return loadModule(
            'js/pushReworkChanges.js',
            makeRequire({
                './common/labelList.js': loadModule('js/common/labelList.js', makeRequire({}), {}),
                './common/prLookup.js': loadModule('js/common/prLookup.js', makeRequire({}), {}),
                './common/prTerminalState.js': loadModule('js/common/prTerminalState.js'),
                './common/toolchainSummary.js': { withToolchainLine: stubToolchainLine },
                './common/gitStaging.js': gitStagingModule,
                './common/developmentModePlan.js': developmentModePlanShared,
                './forkCheckout.js': forkCheckoutModule,
                './configLoader.js': configLoaderModule,
                './config.js': configModule,
                './common/scm.js': {},
                './common/submodules.js': {},
                './common/pullRequest.js': PR_HELPER_REAL,
                './common/githubHelpers.js': githubHelpersModule,
                './common/feedbackLoop.js': {},
                './common/autoStart.js': {},
                './common/outputFiles.js': { readOutputFile: function() { return null; } },
                './common/trackers.js': makeTrackersModule({}),
                './cacheToReleases.js': {},
                './common/tokenUsageComment.js': stubTokenUsageComment,
                './common/ticketKeyShapes.js': ticketKeyShapesModule,
                './common/commentMarkup.js': commentMarkupModule,
                './common/reworkLoopGuard.js': loadModule('js/common/reworkLoopGuard.js', makeRequire({
                './machineAuthor.js': machineAuthorReal(),
                './reviewVerdicts.js': reviewVerdictsReal()
            })),
                './common/ciViolations.js': loadModule('js/common/ciViolations.js')
            }),
            {
                file_read: function(args) {
                    var p = args && (args.path || args);
                    return fileMap[p] !== undefined ? fileMap[p] : null;
                }
            }
        );
    }

    var SNAPSHOT = JSON.stringify({ owned: 1, foreign: 0, unknown: 0, violations: [
        { check: 'gate', rule: 'method_size', path: 'test/js/require_base_resolution_test.dart',
            line: 13, detail: 'main has 100 lines > max 60', ownership: 'owned' }
    ] });

    test('reads and parses the setup-time ci_violations.json snapshot', function() {
        var mod = loadWithFiles({ 'input/PROJ-123/ci_violations.json': SNAPSHOT });
        var violations = mod.readInputViolations('PROJ-123', null);
        assert.equal(violations.length, 1);
        assert.equal(violations[0].ownership, 'owned');
        assert.equal(violations[0].path, 'test/js/require_base_resolution_test.dart');
    });

    test('missing or garbage snapshot → [] (the gate stays off, never throws)', function() {
        var mod = loadWithFiles({});
        assert.deepEqual(mod.readInputViolations('PROJ-123', null), []);
        var mod2 = loadWithFiles({ 'input/PROJ-123/ci_violations.json': 'not json {' });
        assert.deepEqual(mod2.readInputViolations('PROJ-123', null), []);
    });

    test('falls back to the workingDir-relative input path', function() {
        var mod = loadWithFiles({ 'dependencies/proj/input/PROJ-123/ci_violations.json': SNAPSHOT });
        var violations = mod.readInputViolations('PROJ-123', 'dependencies/proj');
        assert.equal(violations.length, 1);
    });
});

suite('pushReworkChanges.runOwnedViolationsGate (gh-1119 AC6b / UT-8 wiring)', function() {

    var OWNED = [{ check: 'gate', rule: 'method_size', path: 'test/js/require_base_resolution_test.dart',
        line: 13, detail: 'main has 100 lines > max 60', ownership: 'owned' }];

    function loadGate(fileMap, scmCalls) {
        return loadModule(
            'js/pushReworkChanges.js',
            makeRequire({
                './common/labelList.js': loadModule('js/common/labelList.js', makeRequire({}), {}),
                './common/prLookup.js': loadModule('js/common/prLookup.js', makeRequire({}), {}),
                './common/prTerminalState.js': loadModule('js/common/prTerminalState.js'),
                './common/toolchainSummary.js': { withToolchainLine: stubToolchainLine },
                './common/gitStaging.js': gitStagingModule,
                './common/developmentModePlan.js': developmentModePlanShared,
                './forkCheckout.js': forkCheckoutModule,
                './configLoader.js': configLoaderModule,
                './config.js': configModule,
                './common/scm.js': {},
                './common/submodules.js': {},
                './common/pullRequest.js': PR_HELPER_REAL,
                './common/githubHelpers.js': githubHelpersModule,
                './common/feedbackLoop.js': {},
                './common/autoStart.js': {},
                './common/outputFiles.js': { readOutputFile: function() { return null; } },
                './common/trackers.js': makeTrackersModule({}),
                './cacheToReleases.js': {},
                './common/tokenUsageComment.js': stubTokenUsageComment,
                './common/ticketKeyShapes.js': ticketKeyShapesModule,
                './common/commentMarkup.js': commentMarkupModule,
                './common/reworkLoopGuard.js': loadModule('js/common/reworkLoopGuard.js', makeRequire({
                './machineAuthor.js': machineAuthorReal(),
                './reviewVerdicts.js': reviewVerdictsReal()
            })),
                './common/ciViolations.js': loadModule('js/common/ciViolations.js')
            }),
            {
                file_read: function(args) {
                    var p = args && (args.path || args);
                    return fileMap[p] !== undefined ? fileMap[p] : null;
                },
                console: { log: function() {}, warn: function() {}, error: function() {} }
            }
        );
    }

    function makeScm(calls) {
        return {
            addComment: function(prId, text) { calls.push({ prId: prId, text: text }); }
        };
    }

    var FILE_MAP = { 'input/PROJ-123/ci_violations.json': JSON.stringify({ owned: 1, violations: OWNED }) };
    var PR = { number: 123, head: { ref: 'bug/PROJ-123', sha: 'abc1234def5678' } };

    test('no violations snapshot → gate passes', function() {
        var mod = loadGate({});
        var gate = mod.runOwnedViolationsGate('PROJ-123', { workingDir: null }, makeScm([]), null, PR, 'any summary');
        assert.notOk(gate.rejected);
    });

    test('dismissal summary with an owned violation open → rejected, PR comment + empty lap marker', function() {
        var calls = [];
        var mod = loadGate(FILE_MAP);
        var gate = mod.runOwnedViolationsGate('PROJ-123', { workingDir: null }, makeScm(calls), null, PR,
            'The method_size failure is not caused by this PR — none of my files exceed the limit.');
        assert.ok(gate.rejected);
        assert.equal(gate.result.success, false);
        assert.equal(gate.result.path, 'owned-violations-rejected');
        assert.equal(calls.length, 2, 'PR comment + lap marker');
        assert.contains(calls[0].text, 'Rework rejected');
        assert.contains(calls[0].text, 'test/js/require_base_resolution_test.dart:13');
        assert.contains(calls[0].text, 'not caused by this PR');
        assert.contains(calls[1].text, 'pushed 0', 'the no-op loop guard counts the lap');
    });

    test('fixed accounting summary → gate passes, nothing posted', function() {
        var calls = [];
        var mod = loadGate(FILE_MAP);
        var gate = mod.runOwnedViolationsGate('PROJ-123', { workingDir: null }, makeScm(calls), null, PR,
            '## Owned CI violations\n- fixed: test/js/require_base_resolution_test.dart main() split into helpers\n');
        assert.notOk(gate.rejected);
        assert.equal(calls.length, 0);
    });

    test('foreign-only snapshot never rejects (do-not-chase reds are free to mention)', function() {
        var calls = [];
        var FOREIGN_ONLY = JSON.stringify({ owned: 0, foreign: 1, violations: [
            { check: 'agents-gate', rule: 'test', path: 'js/unit-tests/test_recoverDirtyReviewTestCase.js',
                line: null, detail: 'partition mismatch', ownership: 'foreign' }
        ] });
        var mod = loadGate({ 'input/PROJ-123/ci_violations.json': FOREIGN_ONLY });
        var gate = mod.runOwnedViolationsGate('PROJ-123', { workingDir: null }, makeScm(calls), null, PR,
            'The red is unrelated to this PR.');
        assert.notOk(gate.rejected);
        assert.equal(calls.length, 0);
    });
});

// Shared file_read mock for the AC6b rejection-path tests below. Table-driven
// so complexity stays ≤ 8: the quality ratchet (crap4js, CRAP_THRESHOLD=8)
// fails the PR on any NEW function with CRAP > 8, and the two former inline
// copies were cyclomatic-complexity 9 (CRAP 9 at full coverage).
function makeOwnedGateFileRead(owned) {
    var snapshot = JSON.stringify({ owned: 1, foreign: 0, unknown: 0, violations: owned });
    var routes = [
        ['ci_violations.json', function() { return snapshot; }],
        ['rework_setup_failed.md', function() { throw new Error('File does not exist'); }],
        ['pr_info.md', function() { return '**Branch**: `bug/PROJ-123` → `develop`'; }]
    ];
    return function(args) {
        var p = args && (args.path || args);
        for (var i = 0; i < routes.length; i++) {
            if (p && p.indexOf(routes[i][0]) !== -1) return routes[i][1]();
        }
        return null;
    };
}

// ── gh-1082 characterization: commitAndPush branch decisions ─────────────────
// Pins every decision branch of commitAndPush() BEFORE its CRAP decomposition:
// pr_info parsing (head + base), the forced-checkout decision, the base-branch
// refusal, the staged-diff commit gate, the squash opt-in, the sync gate, and
// the push retry ladder. Every test must keep passing byte-identically.

function loadCommitAndPush1082(mocks, moduleOverrides) {
    return loadModule(
        'js/pushReworkChanges.js',
        makeRequire(Object.assign({
            './common/labelList.js': loadModule('js/common/labelList.js', makeRequire({}), {}),
            './common/prLookup.js': loadModule('js/common/prLookup.js', makeRequire({}), {}),
            './common/prTerminalState.js': loadModule('js/common/prTerminalState.js'),
            './common/toolchainSummary.js': { withToolchainLine: stubToolchainLine },
            './common/gitStaging.js': gitStagingModule,
            './common/developmentModePlan.js': developmentModePlanShared,
            './forkCheckout.js': forkCheckoutModule,
            './configLoader.js': configLoaderModule,
            './config.js': configModule,
            './common/ciViolations.js': loadModule('js/common/ciViolations.js'),
            './common/scm.js': {},
            './common/submodules.js': { pushManagedSubmodules: function() {} },
            './common/pullRequest.js': Object.assign({}, PR_HELPER_REAL, {
                readStagedDiffStat: function() { return 'M file.txt\n'; },
                syncBranchWithBase: function() { return { success: true, updated: false }; }
            }),
            './common/githubHelpers.js': githubHelpersModule,
            './common/feedbackLoop.js': {
                runQualityGates: function() { return { success: true }; },
                runPolicyGates: function() { return { success: true }; },
                runPostPublishGates: function() { return { success: true }; },
                resumeAgent: function() { return { attempted: false }; }
            },
            './common/autoStart.js': { triggerSmIfIdle: function() {} },
            './common/outputFiles.js': { readOutputFile: function() { return null; } },
            './common/trackers.js': makeTrackersModule({}),
            './cacheToReleases.js': {},
            './common/tokenUsageComment.js': stubTokenUsageComment,
            './common/ticketKeyShapes.js': ticketKeyShapesModule,
            './common/commentMarkup.js': commentMarkupModule,
            './common/reworkLoopGuard.js': loadModule('js/common/reworkLoopGuard.js', makeRequire({
                './machineAuthor.js': machineAuthorReal(),
                './reviewVerdicts.js': reviewVerdictsReal()
            }))
        }, moduleOverrides || {})),
        Object.assign({
            cli_execute_command: function() { return ''; },
            file_read: function() { return null; },
            jira_post_comment: function() {},
            jira_move_to_status: function() {},
            jira_remove_label: function() {}
        }, mocks || {})
    );
}

function happyReworkCli(commands, branches) {
    if (typeof branches === 'string') branches = [branches];
    return function(args) {
        commands.push(args.command);
        if (args.command === 'git branch --show-current') return branches[0] + '\n';
        for (var i = 0; i < branches.length; i++) {
            if (args.command.indexOf('git ls-remote --heads origin ' + branches[i]) === 0) {
                return '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/' + branches[i] + '\n';
            }
        }
        return '';
    };
}

function prInfoReader(text) {
    return function(args) {
        if (args.path.indexOf('pr_info.md') !== -1) return text;
        return null;
    };
}

suite('pushReworkChanges.action — owned-violations rejection marks the leg failed (gh-1119 AC6b)', function() {

    var OWNED = [{ check: 'gate', rule: 'method_size', path: 'test/js/require_base_resolution_test.dart',
        line: 13, detail: 'main has 100 lines > max 60', ownership: 'owned' }];

    test('a dismissal summary over owned violations fails the leg BEFORE the completion path', function() {
        var prComments = [];
        var loaded = loadPushReworkChangesForAction({
            file_read: makeOwnedGateFileRead(OWNED)
        }, {
            scm: {
                listPrs: function() {
                    return [{
                        number: 123,
                        title: 'PROJ-123: rework fix',
                        head: { ref: 'bug/PROJ-123', sha: 'abc1234def5678' },
                        html_url: 'https://github.com/IstiN/dmtools-agents/pull/123'
                    }];
                },
                addComment: function(prId, text) { prComments.push({ prId: prId, text: text }); }
            }
        });

        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: '## Approach\nThe gate failure is not caused by this PR. None of my files exceed the limits.'
        });

        assert.equal(result.success, false, 'the leg is marked failed');
        assert.equal(result.path, 'owned-violations-rejected');
        assert.ok(prComments.length >= 1, 'a rejection comment was posted on the PR');
        assert.contains(prComments[0].text, 'Rework rejected');
        assert.contains(prComments[0].text, 'test/js/require_base_resolution_test.dart:13');
        assert.ok(prComments.some(function(c) { return c.text.indexOf('pushed 0') !== -1; }),
            'the empty lap marker counts toward the no-op loop guard');
        assert.equal(
            loaded.jiraMoveToStatusCalls.filter(function(c) { return c.statusName === 'In Review'; }).length, 0,
            'the completion path never ran');
    });

    test('with the violations fixed and accounted, the normal completion path is unchanged', function() {
        var loaded = loadPushReworkChangesForAction({
            file_read: makeOwnedGateFileRead(OWNED)
        });

        var result = loaded.mod.action({
            ticket: { key: 'PROJ-123', fields: { labels: [] } },
            response: '## Owned CI violations\n- fixed: test/js/require_base_resolution_test.dart main() split into helpers.\n## Test Coverage\nall green.'
        });

        assert.equal(result.success, true, 'normal completion: ' + JSON.stringify(result));
        assert.ok(
            loaded.jiraMoveToStatusCalls.some(function(c) { return c.statusName === 'In Review'; }),
            'still moves to In Review');
    });
});

suite('pushReworkChanges.commitAndPush — branch decisions (gh-1082 characterization)', function() {

    test('pr_info.md without a **Branch** header refuses before any git command', function() {
        var commands = [];
        var mod = loadCommitAndPush1082({
            file_read: prInfoReader('no branch marker here\n'),
            cli_execute_command: happyReworkCli(commands, 'bug/PROJ-123')
        });

        var err = null;
        try {
            mod.commitAndPush('PROJ-123', baseConfig(), {});
        } catch (e) { err = e; }

        assert.ok(err, 'throws when the branch header is missing');
        assert.equal(
            err.message,
            'Could not determine expected PR branch from input/PROJ-123/pr_info.md; refusing to commit or push.'
        );
        assert.equal(commands.length, 0, 'no git command runs without a known expected branch');
    });

    test('a branch mismatch with a working forced checkout commits on the expected branch', function() {
        var commands = [];
        var mod = loadCommitAndPush1082({
            file_read: prInfoReader('**Branch**: `bug/PROJ-123` → `develop`'),
            cli_execute_command: happyReworkCli(commands, ['bug/wrong', 'bug/PROJ-123'])
        });

        var result = mod.commitAndPush('PROJ-123', baseConfig(), {});

        assert.equal(result.branch, 'bug/PROJ-123', 'the expected branch wins after the forced checkout');
        assert.equal(result.hasChanges, true);
        assert.ok(commands.indexOf('git checkout bug/PROJ-123') !== -1, 'forced checkout ran');
        assert.ok(commands.some(function(c) { return c.indexOf('git commit -m "PROJ-123 rework"') === 0; }));
        assert.ok(commands.indexOf('git push -u origin bug/PROJ-123') !== -1);
    });

    test('a failed branch sync with base refuses to push with the sync error', function() {
        var commands = [];
        var mod = loadCommitAndPush1082(
            {
                file_read: prInfoReader('**Branch**: `bug/PROJ-123` → `develop`'),
                cli_execute_command: happyReworkCli(commands, 'bug/PROJ-123')
            },
            {
                './common/pullRequest.js': Object.assign({}, PR_HELPER_REAL, {
                    readStagedDiffStat: function() { return 'M f\n'; },
                    syncBranchWithBase: function() { return { success: false, error: 'diverged' }; }
                })
            }
        );

        var err = null;
        try {
            mod.commitAndPush('PROJ-123', baseConfig(), {});
        } catch (e) { err = e; }

        assert.ok(err, 'throws when the sync fails');
        assert.equal(
            err.message,
            'Could not sync PR branch with origin/develop before rework push: diverged'
        );
        assert.ok(commands.every(function(c) { return c.indexOf('git push') !== 0; }), 'never pushes after a failed sync');
    });

    test('a failing runtime-artifact untrack cleanup still stages and pushes', function() {
        var commands = [];
        var mod = loadCommitAndPush1082(
            {
                file_read: prInfoReader('**Branch**: `bug/PROJ-123` → `develop`'),
                cli_execute_command: happyReworkCli(commands, 'bug/PROJ-123')
            },
            {
                './common/gitStaging.js': {
                    untrackRuntimeArtifacts: function() { throw new Error('cleanup boom'); },
                    buildStagingPathspecs: function() { return ':!factory-kit'; }
                }
            }
        );

        var result = mod.commitAndPush('PROJ-123', baseConfig(), {});

        assert.equal(result.hasChanges, true);
        assert.ok(commands.indexOf('git add . -- :!factory-kit') !== -1, 'staging proceeds after the cleanup failure');
        assert.ok(commands.indexOf('git push -u origin bug/PROJ-123') !== -1);
    });

    test('an empty staged diff skips the commit but still pushes existing commits', function() {
        var commands = [];
        var mod = loadCommitAndPush1082(
            {
                file_read: prInfoReader('**Branch**: `bug/PROJ-123` → `develop`'),
                cli_execute_command: happyReworkCli(commands, 'bug/PROJ-123')
            },
            {
                './common/pullRequest.js': Object.assign({}, PR_HELPER_REAL, {
                    readStagedDiffStat: function() { return ''; },
                    syncBranchWithBase: function() { return { success: true, updated: false }; }
                })
            }
        );

        var result = mod.commitAndPush('PROJ-123', baseConfig(), {});

        assert.equal(result.hasChanges, false, 'no commit made — pushing existing commits only');
        assert.equal(commands.some(function(c) { return c.indexOf('git commit') === 0; }), false, 'no git commit command');
        assert.ok(commands.indexOf('git push -u origin bug/PROJ-123') !== -1, 'still pushes');
    });

    test('config.workingDir is forwarded as workingDirectory on every git command', function() {
        var argsSeen = [];
        var mod = loadCommitAndPush1082({
            file_read: prInfoReader('**Branch**: `bug/PROJ-123` → `develop`'),
            cli_execute_command: function(args) {
                argsSeen.push(args);
                if (args.command === 'git branch --show-current') return 'bug/PROJ-123\n';
                if (args.command.indexOf('git ls-remote --heads origin bug/PROJ-123') === 0) {
                    return '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/bug/PROJ-123\n';
                }
                return '';
            }
        });

        var cfg = baseConfig({ workingDir: '/repo/work' });
        var result = mod.commitAndPush('PROJ-123', cfg, {});

        assert.equal(result.branch, 'bug/PROJ-123');
        assert.ok(argsSeen.length >= 4);
        argsSeen.forEach(function(a) {
            assert.equal(a.workingDirectory, '/repo/work', 'workingDirectory on: ' + a.command);
        });
    });

    test('base-branch refusal message format is pinned (checkout failed, still on base)', function() {
        var commands = [];
        var mod = loadCommitAndPush1082({
            file_read: prInfoReader('**Branch**: `bug/PROJ-123` → `develop`'),
            cli_execute_command: function(args) {
                commands.push(args.command);
                if (args.command === 'git branch --show-current') return 'develop\n';
                if (args.command === 'git checkout bug/PROJ-123') {
                    throw new Error('error: pathspec did not match any file(s)');
                }
                return '';
            }
        });

        var err = null;
        try {
            mod.commitAndPush('PROJ-123', baseConfig(), {});
        } catch (e) { err = e; }

        assert.ok(err);
        assert.equal(
            err.message,
            'Refusing to commit/push: current branch "develop" is the base branch (develop), ' +
            'not the expected PR branch "bug/PROJ-123".'
        );
    });

    test('gh-1082 extraction surface: pure parse/build/decide helpers', function() {
        var mod = loadCommitAndPush1082({}, {});

        // cmd option bag
        assert.deepEqual(mod.reworkCmdOpts(null), {});
        assert.deepEqual(mod.reworkCmdOpts(undefined), {});
        assert.deepEqual(mod.reworkCmdOpts('/w'), { workingDirectory: '/w' });

        // pr_info read + head-branch parse (module-global file_read)
        var readerMod = loadCommitAndPush1082(
            { file_read: prInfoReader('**Branch**: `bug/x` → `dev`\nmore') },
            {}
        );
        var ctx = readerMod.readReworkPrInfoHeadBranch('PROJ-9');
        assert.equal(ctx.headBranch, 'bug/x');
        assert.contains(ctx.prInfo, 'bug/x');

        var threw = null;
        try {
            loadCommitAndPush1082({ file_read: function() { throw new Error('gone'); } }, {})
                .readReworkPrInfoHeadBranch('PROJ-9');
        } catch (e) { threw = e; }
        assert.ok(threw);
        assert.equal(
            threw.message,
            'Missing PR context file input/PROJ-9/pr_info.md. Rework setup did not find or checkout a PR; refusing to commit or push.'
        );

        // base-branch parse + resolution
        assert.equal(mod.parseReworkBaseBranch('**Branch**: `bug/x` → `dev`'), 'dev');
        assert.equal(mod.parseReworkBaseBranch('**Branch**: `bug/x`'), null);
        assert.equal(mod.resolveReworkBaseBranch(baseConfig(), '**Branch**: `b` → `dev`'), 'dev');
        assert.equal(mod.resolveReworkBaseBranch(baseConfig(), 'no base line'), 'develop');
        assert.equal(mod.resolveReworkBaseBranch({}, 'no base line'), 'main');

        // decisions
        assert.equal(mod.reworkBranchMismatch('bug/x', 'bug/y'), true);
        assert.equal(mod.reworkBranchMismatch('bug/x', 'bug/x'), false);
        assert.equal(mod.reworkBranchMismatch(null, 'bug/x'), false);
        assert.equal(mod.isBaseBranchViolation('develop', 'develop'), true);
        assert.equal(mod.isBaseBranchViolation('bug/1', 'develop'), false);
        assert.equal(mod.isBaseBranchViolation(null, 'develop'), false);
        assert.equal(mod.hasStagedChanges(' M f'), true);
        assert.equal(mod.hasStagedChanges('   '), false);
        assert.equal(mod.squashEnabled({ squashReworkWip: true }), true);
        assert.equal(mod.squashEnabled({ squashReworkWip: false }), false);
        assert.equal(mod.squashEnabled({ squashReworkWip: 'yes' }), false, 'non-boolean explicit value disables');
        assert.equal(mod.squashEnabled({}), true, 'enabled by default (gh-1472)');
        assert.equal(mod.squashEnabled(null), true, 'enabled by default when customParams is null');

        // messages
        assert.equal(
            mod.baseBranchRefusalMessage('develop', 'develop', 'bug/1'),
            'Refusing to commit/push: current branch "develop" is the base branch (develop), not the expected PR branch "bug/1".'
        );
        var cfg = baseConfig({ formats: { commitMessage: { rework: '{ticketKey} Rework [skip ci]' } } });
        assert.equal(mod.buildReworkCommitMessage(cfg, 'PROJ-9'), 'PROJ-9 Rework');

        // sync gate + squash dispatch (gh-1082 extraction surface)
        mod.assertReworkBranchSynced({ success: true }, 'develop');
        var syncErr = null;
        try {
            mod.assertReworkBranchSynced({ success: false, error: 'diverged' }, 'develop');
        } catch (e) { syncErr = e; }
        assert.ok(syncErr);
        assert.equal(syncErr.message, 'Could not sync PR branch with origin/develop before rework push: diverged');

        assert.equal(mod.squashReworkWipIfEnabled(function() {}, 'P-1', baseConfig(), null, { squashReworkWip: false }), false,
            'explicit false: history untouched');
        assert.equal(mod.squashReworkWipIfEnabled(function() {}, 'P-1', baseConfig(), null, {}), false,
            'default on, but no rework_base_head.txt -> false');
        assert.equal(mod.squashReworkWipIfEnabled(function() {}, 'P-1', baseConfig(), null, null), false);
        assert.equal(
            mod.squashReworkWipIfEnabled(function() { throw new Error('must not run'); }, 'P-1', baseConfig(), null, { squashReworkWip: 'x' }),
            false,
            'non-boolean explicit value disables'
        );
        var squashCalls = [];
        var squashingCli = function(args) {
            squashCalls.push(args.command);
            if (args.command === 'git branch --show-current') return 'bug/PROJ-123\n';
            if (args.command.indexOf('git rev-list --merges') === 0) return '';
            if (args.command.indexOf('git log --format=%s') === 0) {
                return 'PROJ-123 WIP auto-save a\nPROJ-123 WIP auto-save b\n';
            }
            return '';
        };
        var squashMod = loadCommitAndPush1082({
            file_read: function(args) {
                if (args.path.indexOf('pr_info.md') !== -1) return '**Branch**: `bug/PROJ-123` → `develop`';
                if (args.path.indexOf('rework_base_head.txt') !== -1) return 'abc1234';
                return null;
            }
        }, {});
        assert.equal(
            squashMod.squashReworkWipIfEnabled(function(command) { return squashingCli({ command: command }); },
                'PROJ-123', baseConfig(), null, { squashReworkWip: true }),
            true,
            'opt-in on: all-WIP range squashed'
        );
        assert.ok(squashCalls.indexOf('git reset --soft abc1234') !== -1, 'soft reset ran');
        assert.ok(squashCalls.indexOf('git commit -m "PROJ-123 rework"') !== -1, 'one rework commit');
    });
});

// ── gh-1195 CRAP ratchet: characterization of the remote-url parse ───────────
// getGitHubRepoInfo() was the one fully-uncovered function left in the module
// (CRAP 20 at 0% coverage). These tests pin the git-remote → {owner, repo}
// contract BEFORE the pure parse helper is extracted, so the extraction is
// provably behavior-preserving.
suite('pushReworkChanges.getGitHubRepoInfo — remote parse (gh-1195 characterization)', function() {

    function loadWithRemote(remoteOutput, throwOnProbe) {
        var commands = [];
        var loaded = loadPushReworkChangesForAction({
            cli_execute_command: function(args) {
                commands.push(args.command);
                if (throwOnProbe) throw new Error('git not found');
                return remoteOutput;
            }
        });
        return { mod: loaded.mod, commands: commands };
    }

    test('parses an ssh remote (git@github.com:owner/repo) — trailing .git stripped', function() {
        var loaded = loadWithRemote('git@github.com:acme/widgets.git\n');
        var info = loaded.mod.getGitHubRepoInfo();
        assert.deepEqual(info, { owner: 'acme', repo: 'widgets' });
        assert.equal(loaded.commands[0], 'git config --get remote.origin.url');
    });

    test('parses an https remote (https://github.com/owner/repo.git)', function() {
        var loaded = loadWithRemote('https://github.com/acme/widgets.git\n');
        assert.deepEqual(loaded.mod.getGitHubRepoInfo(), { owner: 'acme', repo: 'widgets' });
    });

    test('parses a remote without a .git suffix', function() {
        var loaded = loadWithRemote('https://github.com/acme/widgets\n');
        assert.deepEqual(loaded.mod.getGitHubRepoInfo(), { owner: 'acme', repo: 'widgets' });
    });

    test('a non-github remote yields null (no throw)', function() {
        var loaded = loadWithRemote('git@gitlab.com:acme/widgets.git\n');
        assert.equal(loaded.mod.getGitHubRepoInfo(), null);
    });

    test('an empty remote output yields null', function() {
        var loaded = loadWithRemote('');
        assert.equal(loaded.mod.getGitHubRepoInfo(), null);
    });

    test('a failed git probe is swallowed → null (fail-open caller semantics unchanged)', function() {
        var loaded = loadWithRemote(null, true);
        assert.equal(loaded.mod.getGitHubRepoInfo(), null);
    });
});

// ── gh-1195 CRAP ratchet: handleReworkBlocked branch characterization ────────
// Pins the three fail-quiet branches (PR comment post failure, Blocked move
// failure, WIP-label removal incl. its tolerated throw) before the
// best-effort helpers are extracted.
suite('pushReworkChanges.handleReworkBlocked — fail-quiet branches (gh-1195 characterization)', function() {

    function blockedCoverage() {
        return {
            openCount: 2,
            targetedCount: 0,
            unaddressed: [ghThread('PRRT_a', 1), ghThread('PRRT_b', 2)],
            unaddressable: [],
            totalOpenCount: 2
        };
    }

    test('a failed PR comment post is warned about and never blocks the Blocked close', function() {
        var warnings = [];
        var origWarn = console.warn;
        console.warn = function(msg) { warnings.push(msg); };
        try {
            var moved = [];
            var mod = loadPushReworkChangesModule({}).mod;
            var scm = { addComment: function() { throw new Error('graphql exploded'); } };
            var tracker = {
                moveToStatus: function(key, s) { moved.push(s); },
                removeLabel: function() {}
            };
            var result = mod.handleReworkBlocked(scm, tracker, { number: 9 }, 'PROJ-9',
                { BLOCKED: 'Blocked' }, 'reason', blockedCoverage(), { metadata: {} });
            assert.equal(result.blocked, true, 'the leg still concludes blocked');
            assert.deepEqual(moved, ['Blocked'], 'the Blocked move still happens');
        } finally {
            console.warn = origWarn;
        }
        assert.ok(warnings.join('\n').indexOf('Failed to post blocked rework comment on PR #9') !== -1,
            'the failure is logged, never rethrown');
    });

    test('a failed Blocked move is warned about and never blocks the park + result', function() {
        var warnings = [];
        var origWarn = console.warn;
        console.warn = function(msg) { warnings.push(msg); };
        try {
            var commented = [];
            var mod = loadPushReworkChangesModule({}).mod;
            var scm = { addComment: function(n, body) { commented.push(body); } };
            var tracker = { moveToStatus: function() { throw new Error('transition rejected'); } };
            var result = mod.handleReworkBlocked(scm, tracker, { number: 9 }, 'PROJ-9',
                { BLOCKED: 'Blocked' }, 'reason', blockedCoverage(), { metadata: {} });
            assert.equal(result.blocked, true, 'the leg still concludes blocked');
            assert.equal(commented.length, 1, 'the PR comment was still posted');
        } finally {
            console.warn = origWarn;
        }
        assert.ok(warnings.join('\n').indexOf('Failed to move PROJ-9 to Blocked') !== -1,
            'the move failure is logged, never rethrown');
    });

    test('statuses without BLOCKED falls back to the literal "Blocked" status name', function() {
        var moved = [];
        var mod = loadPushReworkChangesModule({}).mod;
        var scm = { addComment: function() {} };
        var tracker = {
            moveToStatus: function(key, s) { moved.push(s); },
            removeLabel: function() {}
        };
        mod.handleReworkBlocked(scm, tracker, { number: 9 }, 'PROJ-9', null, 'reason',
            blockedCoverage(), { metadata: {} });
        assert.deepEqual(moved, ['Blocked'], 'the historical default status name');
    });

    test('the context WIP label (<contextId>_wip) is removed from the ticket', function() {
        var removedLabels = [];
        var mod = loadPushReworkChangesModule({}).mod;
        var scm = { addComment: function() {} };
        var tracker = {
            moveToStatus: function() {},
            removeLabel: function(key, label) { removedLabels.push(label); }
        };
        mod.handleReworkBlocked(scm, tracker, { number: 9 }, 'PROJ-9', { BLOCKED: 'Blocked' },
            'reason', blockedCoverage(), { metadata: { contextId: 'pr_rework' } });
        assert.ok(removedLabels.indexOf('pr_rework_wip') !== -1,
            'the leg-context WIP label is stripped (alongside the gh-1060 arm strip)');
    });

    test('a failing WIP-label removal is tolerated (non-fatal)', function() {
        var mod = loadPushReworkChangesModule({}).mod;
        var scm = { addComment: function() {} };
        var tracker = {
            moveToStatus: function() {},
            removeLabel: function() { throw new Error('label api down'); }
        };
        var result = mod.handleReworkBlocked(scm, tracker, { number: 9 }, 'PROJ-9',
            { BLOCKED: 'Blocked' }, 'reason', blockedCoverage(), { metadata: { contextId: 'pr_rework' } });
        assert.equal(result.blocked, true, 'a non-fatal label failure never breaks the blocked close');
    });

    test('no actualParams (or no metadata) → no WIP label removal attempted', function() {
        var removedLabels = [];
        var mod = loadPushReworkChangesModule({}).mod;
        var scm = { addComment: function() {} };
        var tracker = {
            moveToStatus: function() {},
            removeLabel: function(key, label) { removedLabels.push(label); }
        };
        mod.handleReworkBlocked(scm, tracker, { number: 9 }, 'PROJ-9', { BLOCKED: 'Blocked' },
            'reason', blockedCoverage(), null);
        mod.handleReworkBlocked(scm, tracker, { number: 9 }, 'PROJ-9', { BLOCKED: 'Blocked' },
            'reason', blockedCoverage(), { metadata: {} });
        assert.deepEqual(removedLabels.filter(function(l) { return l.indexOf('_wip') !== -1; }), [],
            'no context id → no WIP label removal (the gh-1060 arm strip still runs)');
    });
});

// ── gh-1195 CRAP ratchet: completion comment suffix pins ─────────────────────
// The "fix summary posted" trailer is wording-dependent (clean path has no
// leading newline). Pinned per wording so the suffix extraction stays
// byte-identical.
suite('pushReworkChanges.buildReworkCompletionComment — prCommentPosted suffix per wording (gh-1195)', function() {

    var md = commentMarkupModule.forFlavor('markdown');

    function baseCtx(overrides) {
        return Object.assign({
            ticketKey: 'PROJ-123',
            prUrl: 'https://github.com/acme/widgets/pull/1420',
            branchName: 'ai/gh-1420',
            prCommentPosted: true,
            codeChangesCommitted: true,
            liveOpenThreads: [],
            inputThreads: [],
            unaddressed: [],
            verdict: null
        }, overrides || {});
    }

    test('open-threads wording: trailer appended after a newline', function() {
        var loaded = loadPushReworkChangesModule({});
        var out = loaded.mod.buildReworkCompletionComment(md, baseCtx({
            liveOpenThreads: [ghThread('PRRT_1', 1)],
            inputThreads: [ghThread('PRRT_1', 1)]
        }));
        assert.ok(out.indexOf('\nA fix summary has been posted as a comment on the Pull Request.') !== -1,
            'non-clean wordings lead the trailer with a newline');
        assert.ok(out.lastIndexOf('A fix summary has been posted') === out.length - 'A fix summary has been posted as a comment on the Pull Request.'.length,
            'the trailer is the last text of the comment');
    });

    test('unaddressed-replies wording: trailer appended after a newline', function() {
        var loaded = loadPushReworkChangesModule({});
        var out = loaded.mod.buildReworkCompletionComment(md, baseCtx({
            codeChangesCommitted: true,
            inputThreads: [ghThread('PRRT_1', 1)],
            unaddressed: [ghThread('PRRT_1', 1)]
        }));
        assert.ok(out.indexOf('\nA fix summary has been posted as a comment on the Pull Request.') !== -1);
    });

    test('changes-requested-verdict wording: trailer appended after a newline', function() {
        var loaded = loadPushReworkChangesModule({});
        var out = loaded.mod.buildReworkCompletionComment(md, baseCtx({
            codeChangesCommitted: false,
            verdict: 'CHANGES_REQUESTED'
        }));
        assert.ok(out.indexOf('\nA fix summary has been posted as a comment on the Pull Request.') !== -1);
    });

    test('clean wording: trailer appended WITHOUT a leading newline (historical byte shape)', function() {
        var loaded = loadPushReworkChangesModule({});
        var out = loaded.mod.buildReworkCompletionComment(md, baseCtx({
            prCommentPosted: true,
            codeChangesCommitted: false
        }));
        assert.ok(out.indexOf('are required.\nA fix summary has been posted') !== -1,
            'the clean path joins the trailer with a single newline after the closing sentence');
    });

    test('prCommentPosted false → no trailer on any wording', function() {
        var loaded = loadPushReworkChangesModule({});
        var open = loaded.mod.buildReworkCompletionComment(md, baseCtx({
            prCommentPosted: false,
            liveOpenThreads: [ghThread('PRRT_1', 1)],
            inputThreads: [ghThread('PRRT_1', 1)]
        }));
        var clean = loaded.mod.buildReworkCompletionComment(md, baseCtx({ prCommentPosted: false }));
        assert.notContains(open, 'A fix summary has been posted');
        assert.notContains(clean, 'A fix summary has been posted');
    });
});

// ── gh-1195 CRAP split: pure helper contracts ────────────────────────────────
suite('pushReworkChanges — extracted pure helpers (gh-1195)', function() {

    suite('parseGitHubRemoteUrl', function() {
        var parse = loadPushReworkChangesForAction({}).mod.parseGitHubRemoteUrl;

        test('ssh, https and no-suffix forms all parse; .git stripped', function() {
            assert.deepEqual(parse('git@github.com:acme/widgets.git'), { owner: 'acme', repo: 'widgets' });
            assert.deepEqual(parse('https://github.com/acme/widgets'), { owner: 'acme', repo: 'widgets' });
        });

        test('a port-form scp-ish remote parses exactly as the historical regex always did', function() {
            // Characterization (gh-1195): the regex is unchanged — the first
            // segment after github.com[:/] becomes the owner even when it is a
            // port number. Pinned so a future fix is a deliberate decision.
            assert.deepEqual(parse('ssh://git@github.com:2222/acme/widgets.git'),
                { owner: '2222', repo: 'acme' });
        });

        test('query strings, fragments and whitespace do not leak into the repo name', function() {
            assert.deepEqual(parse('https://github.com/acme/widgets.git#main'), { owner: 'acme', repo: 'widgets' });
            assert.deepEqual(parse('https://github.com/acme/widgets?token=x'), { owner: 'acme', repo: 'widgets' });
        });

        test('non-github and empty remotes yield null', function() {
            assert.equal(parse('git@gitlab.com:acme/widgets.git'), null);
            assert.equal(parse(''), null);
            assert.equal(parse(null), null);
        });
    });

    suite('completionPrCommentSuffix', function() {
        var suffix = loadPushReworkChangesForAction({}).mod.completionPrCommentSuffix;

        test('the clean wording flows straight on; every other wording leads with a newline', function() {
            assert.equal(suffix('clean'), 'A fix summary has been posted as a comment on the Pull Request.');
            assert.equal(suffix('open-threads'), '\nA fix summary has been posted as a comment on the Pull Request.');
            assert.equal(suffix('unaddressed-replies'), '\nA fix summary has been posted as a comment on the Pull Request.');
            assert.equal(suffix('changes-requested-verdict'), '\nA fix summary has been posted as a comment on the Pull Request.');
        });
    });
});

// ── gh-1220: characterization of the CRAP-target thread helpers ──────────────
// Pins the branch behavior of replyTargetsThread / threadLabel /
// readInputRawThreads / buildOpenThreadAccountingBlock / concludedReviewsSorted
// and postThreadReplies' combined-comment failure path on the branches the
// suite had not exercised, BEFORE the gh-1220 CRAP extraction. They must stay
// green across the refactor — any behavior drift is a regression, not a
// cleanup.

suite('pushReworkChanges.replyTargetsThread — targeting matrix (gh-1220 characterization)', function() {

    function rtt() {
        return loadPushReworkChangesModule({}).mod.replyTargetsThread;
    }

    test('a missing reply or a missing thread targets nothing', function() {
        var targets = rtt();
        assert.equal(targets(null, ghThread('PRRT_a', 1)), false, 'no reply → not targeted');
        assert.equal(targets({ threadId: 'PRRT_a' }, null), false, 'no thread → not targeted');
        assert.equal(targets(null, null), false, 'neither → not targeted');
    });

    test('threadId match wins, coercing number ids to strings in both directions', function() {
        var targets = rtt();
        assert.equal(targets({ threadId: 'PRRT_a' }, ghThread('PRRT_a', 1)), true);
        assert.equal(targets({ threadId: 'PRRT_a' }, { threadId: 'PRRT_a' }), true, 'thread without a root id still matches by threadId');
        assert.equal(targets({ threadId: 42 }, { threadId: '42' }), true, 'numeric reply id vs string thread id');
        assert.equal(targets({ threadId: '42' }, { threadId: 42 }), true, 'string reply id vs numeric thread id');
    });

    test('after a threadId mismatch the root ids are still consulted (historical fall-through)', function() {
        var targets = rtt();
        assert.equal(
            targets({ threadId: 'PRRT_other', rootCommentId: 1 }, ghThread('PRRT_a', 1)),
            true,
            'characterization: the threadId check does not short-circuit — a matching rootCommentId still targets');
        assert.equal(
            targets({ threadId: 'PRRT_other', inReplyToId: 1 }, ghThread('PRRT_a', 1)),
            true,
            'same fall-through for inReplyToId');
        assert.equal(
            targets({ threadId: 'PRRT_other', rootCommentId: 9 }, ghThread('PRRT_a', 1)),
            false,
            'mismatched ids on both spaces → not targeted');
    });

    test('a thread with no threadId and no rootCommentId is untargetable by anything', function() {
        var targets = rtt();
        assert.equal(targets({ threadId: 'PRRT_a' }, { threadId: null, rootCommentId: null }), false);
        assert.equal(targets({ threadId: 'PRRT_a' }, { threadId: null, rootCommentId: undefined }), false);
        assert.equal(targets({ rootCommentId: 1 }, { threadId: null, rootCommentId: null }), false);
    });

    test('reply.rootCommentId targets the thread root id (post-enrichment parity)', function() {
        var targets = rtt();
        assert.equal(targets({ rootCommentId: 5550001 }, { threadId: null, rootCommentId: 5550001 }), true);
        assert.equal(targets({ rootCommentId: '5550001' }, { threadId: null, rootCommentId: 5550001 }), true, 'numeric thread id vs string reply id');
    });

    test('reply.inReplyToId targets the thread root id', function() {
        var targets = rtt();
        assert.equal(targets({ inReplyToId: 770001 }, { threadId: null, rootCommentId: 770001 }), true);
        assert.equal(targets({ inReplyToId: '770001' }, { threadId: null, rootCommentId: 770001 }), true, 'numeric thread id vs string inReplyToId');
    });

    test('unrelated root ids do not target (2+ non-matching replies case)', function() {
        var targets = rtt();
        var thread = { threadId: null, rootCommentId: 100 };
        assert.equal(targets({ rootCommentId: 200 }, thread), false);
        assert.equal(targets({ inReplyToId: 300 }, thread), false);
        assert.equal(targets({ rootCommentId: 200, inReplyToId: 300 }, thread), false, 'both present, neither matches');
        assert.equal(targets({}, thread), false, 'reply with no ids at all');
    });
});

suite('pushReworkChanges.threadLabel — label shapes (gh-1220 characterization)', function() {

    function labelOf(t) {
        return loadPushReworkChangesModule({}).mod.threadLabel(t);
    }

    test('null/undefined thread labels as unknown', function() {
        assert.equal(labelOf(null), '(unknown thread)');
        assert.equal(labelOf(undefined), '(unknown thread)');
    });

    test('full shape: id (location) — "title"', function() {
        assert.equal(
            labelOf(ghThread('PRRT_a', 1, { path: 'src/a.dart', line: 12, body: 'Fix the null deref here' })),
            'PRRT_a (src/a.dart:12) — "Fix the null deref here"');
    });

    test('a path without a line renders the bare path; no path renders no location', function() {
        assert.equal(
            labelOf(ghThread('PRRT_a', 1, { path: 'README.md', line: null })),
            'PRRT_a (README.md) — "Fix the null deref here"');
        assert.equal(
            labelOf(ghThread('PRRT_a', 1, { path: null })),
            'PRRT_a — "Fix the null deref here"');
    });

    test('no threadId falls back to comment#<rootCommentId>; nothing at all to no-id', function() {
        assert.equal(
            labelOf({ threadId: null, rootCommentId: 42, body: 'b' }),
            'comment#42 — "b"');
        assert.equal(
            labelOf({ threadId: null, rootCommentId: undefined, body: 'b' }),
            'no-id — "b"');
    });

    test('only the first body line is used', function() {
        assert.equal(
            labelOf({ threadId: 'PRRT_a', body: 'First line\nsecond line\nthird' }),
            'PRRT_a — "First line"');
    });

    test('a body over 120 chars is truncated to 117 + ellipsis', function() {
        var long = new Array(130 + 1).join('x');
        var label = labelOf({ threadId: 'PRRT_a', body: long });
        assert.ok(label.indexOf('...') !== -1, 'truncation ellipsis present');
        assert.equal(label, 'PRRT_a — "' + long.substring(0, 117) + '..."');
        assert.equal(label.length, 131, 'label stays bounded');
    });

    test('an empty body renders no body segment', function() {
        assert.equal(labelOf({ threadId: 'PRRT_a', body: '' }), 'PRRT_a');
        assert.equal(labelOf({ threadId: 'PRRT_a' }), 'PRRT_a');
    });
});

suite('pushReworkChanges.readInputRawThreads — snapshot shapes (gh-1220 characterization)', function() {

    test('a null/missing ticket key reads nothing', function() {
        var loaded = loadPushReworkChangesModule({
            'input/PROJ-123/pr_discussions_raw.json': JSON.stringify({ threads: [ghThread('PRRT_a', 1)] })
        });
        assert.deepEqual(loaded.mod.readInputRawThreads(null, {}), []);
        assert.deepEqual(loaded.mod.readInputRawThreads(undefined, {}), []);
    });

    test('the {"threads": [...]} snapshot shape returns the threads (2+ items)', function() {
        var loaded = loadPushReworkChangesModule({
            'input/PROJ-123/pr_discussions_raw.json': JSON.stringify({ threads: [ghThread('PRRT_a', 1), ghThread('PRRT_b', 2)] })
        });
        var threads = loaded.mod.readInputRawThreads('PROJ-123', {});
        assert.equal(threads.length, 2);
        assert.equal(threads[0].threadId, 'PRRT_a');
    });

    test('a top-level array snapshot shape returns the array', function() {
        var loaded = loadPushReworkChangesModule({
            'input/PROJ-123/pr_discussions_raw.json': JSON.stringify([ghThread('PRRT_a', 1), ghThread('PRRT_b', 2)])
        });
        var threads = loaded.mod.readInputRawThreads('PROJ-123', {});
        assert.equal(threads.length, 2, 'bare array export is honored');
    });

    test('the zero-threads contract placeholder yields []', function() {
        var loaded = loadPushReworkChangesModule({
            'input/PROJ-123/pr_discussions_raw.json': JSON.stringify({ threads: [] })
        });
        assert.deepEqual(loaded.mod.readInputRawThreads('PROJ-123', {}), []);
    });

    test('a snapshot object with neither threads nor array shape yields []', function() {
        var loaded = loadPushReworkChangesModule({
            'input/PROJ-123/pr_discussions_raw.json': JSON.stringify({ something: 'else' })
        });
        assert.deepEqual(loaded.mod.readInputRawThreads('PROJ-123', {}), []);
    });

    test('blank and unparsable files yield [] without throwing', function() {
        var loaded = loadPushReworkChangesModule({
            'input/PROJ-123/pr_discussions_raw.json': '   '
        });
        assert.deepEqual(loaded.mod.readInputRawThreads('PROJ-123', {}), []);

        var broken = loadPushReworkChangesModule({
            'input/PROJ-123/pr_discussions_raw.json': '{not json'
        });
        assert.deepEqual(broken.mod.readInputRawThreads('PROJ-123', {}), []);
    });

    test('a missing snapshot yields []', function() {
        var loaded = loadPushReworkChangesModule({});
        assert.deepEqual(loaded.mod.readInputRawThreads('PROJ-123', {}), []);
    });

    test('the workingDir-relative candidate is read when the job-root candidate is absent', function() {
        var loaded = loadPushReworkChangesModule({
            'dependencies/proj/input/PROJ-123/pr_discussions_raw.json':
                JSON.stringify({ threads: [ghThread('PRRT_wd', 1), ghThread('PRRT_wd2', 2)] })
        });
        var threads = loaded.mod.readInputRawThreads('PROJ-123', { workingDir: 'dependencies/proj' });
        assert.equal(threads.length, 2, 'the setup snapshot written under workingDir is found');
        assert.equal(threads[0].threadId, 'PRRT_wd');
    });

    test('the job-root candidate wins over the workingDir copy', function() {
        var loaded = loadPushReworkChangesModule({
            'input/PROJ-123/pr_discussions_raw.json': JSON.stringify({ threads: [ghThread('PRRT_root', 1)] }),
            'dependencies/proj/input/PROJ-123/pr_discussions_raw.json': JSON.stringify({ threads: [ghThread('PRRT_wd', 1)] })
        });
        var threads = loaded.mod.readInputRawThreads('PROJ-123', { workingDir: 'dependencies/proj' });
        assert.equal(threads[0].threadId, 'PRRT_root', 'first candidate order preserved');
    });
});

suite('pushReworkChanges.buildOpenThreadAccountingBlock — per-thread reasons (gh-1220 characterization)', function() {

    var md = commentMarkupModule.forFlavor('markdown');

    function block(liveOpen, inputThreads, unaddressed) {
        return loadPushReworkChangesModule({}).mod.buildOpenThreadAccountingBlock(md, liveOpen, inputThreads, unaddressed);
    }

    test('every live open thread is listed with drift / unaddressed / still-open accounting', function() {
        var inputThreads = [ghThread('PRRT_old', 1), ghThread('PRRT_un', 2), ghThread('PRRT_re', 3)];
        var unaddressed = [ghThread('PRRT_un', 2)];
        var out = block(
            [
                ghThread('PRRT_new', 9, { path: 'src/new.dart', line: 7, body: 'Late finding' }),
                ghThread('PRRT_un', 2, { path: 'src/un.dart', line: 8, body: 'Never answered' }),
                ghThread('PRRT_re', 3, { path: 'src/re.dart', line: 9, body: 'Replied but open' })
            ],
            inputThreads,
            unaddressed);
        var lines = out.split('\n');
        assert.equal(lines.length, 4, 'three bullets + trailing newline, got: ' + JSON.stringify(lines));
        assert.contains(lines[0], 'PRRT_new');
        assert.contains(lines[0], 'appeared mid-run');
        assert.contains(lines[1], 'PRRT_un');
        assert.contains(lines[1], 'not addressed by any reply in');
        assert.contains(lines[1], 'outputs/review_replies.json');
        assert.contains(lines[2], 'PRRT_re');
        assert.contains(lines[2], 'reply posted, thread still open');
        assert.equal(out.lastIndexOf('\n'), out.length - 1, 'block ends with exactly one newline');
    });

    test('a thread with no GraphQL id is labeled comment#<rootId> and can still be drift-accounted', function() {
        var out = block(
            [{ threadId: null, rootCommentId: 77, path: 'src/x.dart', line: 3, body: 'No graphql id' }],
            [{ threadId: null, rootCommentId: 77, path: 'src/x.dart', line: 3, body: 'No graphql id' }],
            []);
        assert.contains(out, 'comment#77');
        assert.contains(out, 'reply posted, thread still open', 'matched into the input snapshot by the comment id');
    });

    test('a path without a line and a body over 120 chars stay bounded in the block', function() {
        var long = new Array(140 + 1).join('y');
        var out = block(
            [{ threadId: 'PRRT_long', rootCommentId: 1, path: 'src/long.dart', line: null, body: long }],
            [ghThread('PRRT_long', 1)],
            []);
        assert.contains(out, 'src/long.dart', 'bare path location rendered');
        assert.ok(out.indexOf('...') !== -1, 'long body truncated');
        assert.ok(out.length < 300, 'block stays bounded, got length ' + out.length);
    });

    test('an id-less thread is labeled no-id and accounted as drift', function() {
        var out = block(
            [{ threadId: null, rootCommentId: null, body: 'machine notice' }],
            [],
            []);
        assert.contains(out, 'no-id');
        assert.contains(out, 'appeared mid-run');
    });
});

suite('pushReworkChanges.concludedReviewsSorted — verdict probe (gh-1220 characterization)', function() {

    function sortedOf(reviews, scmExtra) {
        var scm = scmExtra || { listReviews: function() { return reviews; } };
        return loadPushReworkChangesModule({}).mod.concludedReviewsSorted(scm, { number: 5 });
    }

    test('keeps only CHANGES_REQUESTED / APPROVED, oldest first (2+ items, out of order)', function() {
        var out = sortedOf([
            { state: 'CHANGES_REQUESTED', submitted_at: '2026-01-03T00:00:00Z' },
            { state: 'COMMENTED', submitted_at: '2026-01-02T00:00:00Z' },
            { state: 'APPROVED', submitted_at: '2026-01-01T00:00:00Z' }
        ]);
        assert.equal(out.length, 2, 'COMMENTED is not a concluded verdict');
        assert.equal(out[0].state, 'APPROVED', 'oldest first');
        assert.equal(out[1].state, 'CHANGES_REQUESTED');
    });

    test('missing submitted_at sorts as the empty string (oldest)', function() {
        var out = sortedOf([
            { state: 'APPROVED', submitted_at: '2026-01-01T00:00:00Z' },
            { state: 'CHANGES_REQUESTED' }
        ]);
        assert.equal(out[0].state, 'CHANGES_REQUESTED', 'no timestamp → sorts first');
        assert.equal(out[1].state, 'APPROVED');
    });

    test('equal submitted_at keeps both entries (comparator never drops entries)', function() {
        var out = sortedOf([
            { state: 'APPROVED', submitted_at: 'same' },
            { state: 'CHANGES_REQUESTED', submitted_at: 'same' }
        ]);
        assert.equal(out.length, 2);
    });

    test('fail-open: no probe, no PR, null reviews, and a throwing probe all return []', function() {
        var mod = loadPushReworkChangesModule({}).mod;
        assert.deepEqual(mod.concludedReviewsSorted({}, { number: 5 }), [], 'scm without listReviews');
        assert.deepEqual(mod.concludedReviewsSorted({ listReviews: function() { return []; } }, null), [], 'no PR');
        assert.deepEqual(mod.concludedReviewsSorted({ listReviews: function() { return []; } }, {}), [], 'PR without a number');
        assert.deepEqual(sortedOf(null), [], 'null review list');
        assert.deepEqual(sortedOf([], { listReviews: function() { throw new Error('boom'); } }), [], 'probe failure');
    });
});

suite('pushReworkChanges.postThreadReplies — combined untargeted comment failure (gh-1220 characterization)', function() {

    test('a failed combined untargeted comment is warned, never thrown, and posts 0', function() {
        var loaded = loadPushReworkChangesModule({
            'outputs/review_replies.json': JSON.stringify({
                replies: [
                    { body: 'no ids at all on this one' },
                    { body: 'nor on this one', threadId: null }
                ]
            })
        });
        loaded.scm.addComment = function() { throw new Error('comment post rejected'); };

        var posted = loaded.mod.postThreadReplies(loaded.scm, '123', {});

        assert.equal(posted, 0, 'the failed combined comment does not count as posted');
        assert.equal(loaded.replyCalls.length, 0, 'no threaded reply was possible');
    });

    test('no outputOptions at all degrades to the empty reply file path (posted 0, no crash)', function() {
        var loaded = loadPushReworkChangesModule({});
        var posted = loaded.mod.postThreadReplies(loaded.scm, '123');
        assert.equal(posted, 0);
        assert.equal(loaded.replyCalls.length, 0);
    });
});

suite('pushReworkChanges — gh-1287 cross-anchor label stripping (PR + linked issue)', function() {

    test('parseLinkedIssueFromText and resolveLinkedIssueKeyForPr resolve issue keys from body, branch, and title', function() {
        var loaded = loadPushReworkChangesModule({});
        var mod = loaded.mod;

        assert.equal(mod.parseLinkedIssueFromText('Closes #1931'), 'gh-1931');
        assert.equal(mod.parseLinkedIssueFromText('fixes #42'), 'gh-42');
        assert.equal(mod.parseLinkedIssueFromText('Resolves #7'), 'gh-7');
        assert.equal(mod.parseLinkedIssueFromText('ai/gh-0099'), 'gh-99');
        assert.equal(mod.parseLinkedIssueFromText('no ref here'), null);
        assert.equal(mod.parseLinkedIssueFromText(null), null);

        assert.equal(mod.resolveLinkedIssueKeyForPr(null), null);
        assert.equal(mod.resolveLinkedIssueKeyForPr({ body: 'Closes #1931', head: { ref: 'ai/gh-1' }, title: 'gh-2' }), 'gh-1931');
        assert.equal(mod.resolveLinkedIssueKeyForPr({ body: '', head: { ref: 'ai/gh-1931' }, title: 'gh-2' }), 'gh-1931');
        assert.equal(mod.resolveLinkedIssueKeyForPr({ body: '', head: 'ai/gh-1931', title: '' }), 'gh-1931');
        assert.equal(mod.resolveLinkedIssueKeyForPr({ body: '', head: { ref: 'feature/x' }, title: 'fix(gh-1931): bug' }), 'gh-1931');
        assert.equal(mod.resolveLinkedIssueKeyForPr({ body: '', head: { ref: 'feature/x' }, title: 'plain title' }), null);
    });

    test('removeConfiguredLabels on PR-anchored run (pr-1940) strips PR #1940 and linked issue gh-1931', function() {
        var loaded = loadPushReworkChangesModule({});
        var mod = loaded.mod;
        var trackerRemovals = [];
        var scmRemovals = [];
        var tracker = {
            removeLabel: function(key, label) {
                if (/^pr-/.test(key)) throw new Error('trackers: cannot parse GitHub issue key: ' + key);
                trackerRemovals.push({ key: key, label: label });
            }
        };
        var scm = {
            removeLabel: function(prId, label) {
                scmRemovals.push({ prId: prId, label: label });
            }
        };
        var pr = { number: 1940, body: 'Closes #1931', head: { ref: 'ai/gh-1931' } };

        mod.removeConfiguredLabels(tracker, 'pr-1940', { removeLabels: ['agent:rework'] }, scm, pr);

        assert.deepEqual(trackerRemovals, [{ key: 'gh-1931', label: 'agent:rework' }]);
        assert.deepEqual(scmRemovals, [{ prId: 1940, label: 'agent:rework' }]);
    });

    test('removeConfiguredLabels on issue-anchored run (gh-1931) strips both issue gh-1931 and PR #1940, and tolerates errors', function() {
        var loaded = loadPushReworkChangesModule({});
        var mod = loaded.mod;
        var trackerRemovals = [];
        var scmRemovals = [];
        var tracker = {
            removeLabel: function(key, label) {
                trackerRemovals.push({ key: key, label: label });
            }
        };
        var scm = {
            removeLabel: function(prId, label) {
                scmRemovals.push({ prId: prId, label: label });
                throw new Error('404 not on PR');
            }
        };
        var pr = { number: 1940, body: 'Closes #1932', head: { ref: 'ai/gh-1931' } };

        mod.removeConfiguredLabels(tracker, 'gh-1931', { removeLabel: 'agent:rework' }, scm, pr);

        assert.deepEqual(trackerRemovals, [
            { key: 'gh-1931', label: 'agent:rework' },
            { key: 'gh-1932', label: 'agent:rework' }
        ]);
        assert.deepEqual(scmRemovals, [{ prId: 1940, label: 'agent:rework' }]);
    });

    test('removeOneConfiguredLabel handles failing linked-issue fallback and non-PR anchor failures gracefully', function() {
        var loaded = loadPushReworkChangesModule({});
        var mod = loaded.mod;
        var failingTracker = {
            removeLabel: function() { throw new Error('always fails'); }
        };
        var pr = { number: 1940, body: 'Closes #1931' };

        assert.equal(mod.canStripPrLabel(null, pr), false);
        assert.equal(mod.canStripPrLabel({}, pr), false);
        assert.equal(mod.canStripPrLabel({ removeLabel: function() {} }, null), false);
        assert.equal(mod.canStripPrLabel({ removeLabel: function() {} }, pr), true);
        assert.equal(mod.isPrAnchoredKey('pr-1940'), true);
        assert.equal(mod.isPrAnchoredKey('gh-1931'), false);
        assert.equal(mod.isPrAnchoredKey(null), false);
        mod.removeTrackerLabelQuietly(failingTracker, '', 'agent:rework', '');
        mod.stripLinkedIssueCounterpart(failingTracker, 'gh-1931', 'gh-1931', 'agent:rework');
        mod.removeOneConfiguredLabel(failingTracker, 'pr-1940', 'agent:rework', null, pr);
        mod.removeOneConfiguredLabel(failingTracker, 'PROJ-1', 'agent:rework', null, null);
    });

    test('parkBlockedPr on PR-anchored run strips arms from linked issue when pr-N tracker removeLabel throws', function() {
        var loaded = loadPushReworkChangesModule({});
        var mod = loaded.mod;
        var trackerRemovals = [];
        var scmRemovals = [];
        var scmAdds = [];
        var tracker = {
            removeLabel: function(key, label) {
                if (/^pr-/.test(key)) throw new Error('cannot parse GitHub issue key: ' + key);
                trackerRemovals.push({ key: key, label: label });
            }
        };
        var scm = {
            addLabel: function(prId, label) { scmAdds.push({ prId: prId, label: label }); },
            removeLabel: function(prId, label) { scmRemovals.push({ prId: prId, label: label }); }
        };
        var pr = { number: 1940, body: 'Fixes #1931', labels: [{ name: 'agent:rework' }] };

        mod.parkBlockedPr(scm, tracker, pr, 'pr-1940');

        assert.deepEqual(scmAdds, [{ prId: 1940, label: 'blocked' }]);
        assert.deepEqual(scmRemovals, [
            { prId: 1940, label: 'agent:rework' },
            { prId: 1940, label: 'agent:review' }
        ]);
        assert.deepEqual(trackerRemovals, [
            { key: 'gh-1931', label: 'agent:rework' },
            { key: 'gh-1931', label: 'agent:review' }
        ]);

        var alwaysFailTracker = { removeLabel: function() { throw new Error('boom'); } };
        mod.stripArmFromIssue(alwaysFailTracker, 'pr-1940', 'agent:rework', pr);
    });
});

suite('pushReworkChanges — gh-1521 token usage posted on failure and early exit paths', function() {

    test('posts token usage comment when rework push / merge fails in pushAndPublishOrFail', function() {
        var tokenUsageCalls = [];
        var origSafely = stubTokenUsageComment.postTokenUsageSafely;
        stubTokenUsageComment.postTokenUsageSafely = function(key, p) {
            tokenUsageCalls.push({ key: key, params: p });
        };
        try {
            var loaded = loadPushReworkChangesForAction({
                cli_execute_command: function(args) {
                    var c = args && args.command;
                    if (c === 'git branch --show-current') return 'bug/PROJ-123\n';
                    if (c.indexOf('git push') === 0) {
                        throw new Error('! [rejected] bug/PROJ-123 -> bug/PROJ-123 (non-fast-forward)');
                    }
                    if (c.indexOf('git merge') === 0) {
                        throw new Error('CONFLICT (content): Merge conflict in AccountGroupControllerTest.java');
                    }
                    return '';
                }
            });

            var res = loaded.mod.action({
                ticket: { key: 'PROJ-123', fields: { labels: [] } },
                response: 'Fixed tests',
                customParams: {}
            });

            assert.equal(res.success, false, 'rework push must report failure');
            assert.ok(loaded.jiraPostCommentCalls.some(function(c) { return c.comment.indexOf('Rework Push Failed') !== -1; }),
                'failure comment posted on ticket');
            assert.equal(tokenUsageCalls.length, 1, 'postCompletionTokenUsage must still run in finally when rework push fails');
            assert.equal(tokenUsageCalls[0].key, 'PROJ-123');
        } finally {
            stubTokenUsageComment.postTokenUsageSafely = origSafely;
        }
    });

    test('configureGitAuthor passes workingDirectory when config.workingDir is set and action(null) fails gracefully', function() {
        var cliArgs = [];
        var loaded = loadPushReworkChangesForAction({
            cli_execute_command: function(args) {
                cliArgs.push(args);
                return '';
            }
        });
        var ok = loaded.mod.configureGitAuthor({
            workingDir: 'dependencies/PostNL-commercial',
            git: { authorName: 'PostNL-AI', authorEmail: 'ai.teammate@postnl.nl' }
        });
        assert.equal(ok, true);
        assert.deepEqual(cliArgs, [
            { workingDirectory: 'dependencies/PostNL-commercial', command: 'git config user.name "PostNL-AI"' },
            { workingDirectory: 'dependencies/PostNL-commercial', command: 'git config user.email "ai.teammate@postnl.nl"' }
        ]);
        var nullRes = loaded.mod.action(null);
        assert.equal(nullRes.success, false, 'action(null) returns graceful failure without throwing out of catch');
    });
});

// ── gh-1521: the usage comment posts on EVERY rework outcome ────────────────
suite('pushReworkChanges — gh-1521 usage comment on failure outcomes', function () {

    function failLoader(failStub) {
        return loadPushReworkChangesForAction({}, { tokenUsageComment: failStub });
    }

    test('handleActionError posts the usage comment (deduped by postedInRun) before recovery', function () {
        var posted = [];
        var mod = failLoader({
            postTokenUsageComments: function () {},
            postTokenUsageSafely: function (key, params) { posted.push({ key: key, params: params }); },
            customParamsOf: function (p) { return (p && p.customParams) || {}; }
        }).mod;
        var params = { ticket: { key: 'PROJ-1521' } };
        var res = mod.handleActionError(params, new Error('push failed'), null);
        assert.equal(res.success, false);
        assert.deepEqual(posted, [{ key: 'PROJ-1521', params: params }],
            'the failure outcome posts usage exactly once');
    });

    test('handleActionError: no ticket key → no post, no crash', function () {
        var posted = [];
        var mod = failLoader({
            postTokenUsageComments: function () {},
            postTokenUsageSafely: function (key) { posted.push(key); },
            customParamsOf: function (p) { return (p && p.customParams) || {}; }
        }).mod;
        var res = mod.handleActionError({}, new Error('boom'), null);
        assert.equal(res.success, false);
        assert.deepEqual(posted, [], 'nothing to post on when the leg never knew a ticket');
    });
});

suite('pushReworkChanges — no-op rework lap skips empty base merge push & moves linked issue on PR-anchored rework', function () {
    test('hasRealCodeChanges returns false when only merge commits exist since rework_base_head.txt and non-merge commits are empty', function () {
        var loaded = loadPushReworkChangesForAction({
            file_read: function (args) {
                if (String(args.path).indexOf('rework_base_head.txt') !== -1) return 'abcdef1234567\n';
                return '';
            },
            cli_execute_command: function (args) {
                var c = String(args.command || '');
                if (c.indexOf('git diff --name-only abcdef1234567 HEAD') !== -1) return 'lib/foo.dart\n';
                if (c.indexOf('git rev-list --merges abcdef1234567..HEAD') !== -1) return 'deadbeef1111\n';
                if (c.indexOf('git log --no-merges --format=%s abcdef1234567..HEAD') !== -1) return '';
                return '';
            }
        });
        assert.equal(loaded.mod.hasRealCodeChanges('pr-2454', {}), false);
    });

    test('hasRealCodeChanges returns true when a non-merge commit modified code alongside a merge commit', function () {
        var loaded = loadPushReworkChangesForAction({
            file_read: function (args) {
                if (String(args.path).indexOf('rework_base_head.txt') !== -1) return 'abcdef1234567\n';
                return '';
            },
            cli_execute_command: function (args) {
                var c = String(args.command || '');
                if (c.indexOf('git diff --name-only abcdef1234567 HEAD') !== -1) return 'lib/foo.dart\n';
                if (c.indexOf('git rev-list --merges abcdef1234567..HEAD') !== -1) return 'deadbeef1111\n';
                if (c.indexOf('git log --no-merges --format=%s abcdef1234567..HEAD') !== -1) return 'fix: address review\n';
                if (c.indexOf('git log --no-merges --name-only --format= abcdef1234567..HEAD') !== -1) return 'lib/foo.dart\n';
                return '';
            }
        });
        assert.equal(loaded.mod.hasRealCodeChanges('pr-2454', {}), true);
    });

    test('commitAndPush skips syncBranchWithBase and push when rework lap made no code changes', function () {
        var pushed = false;
        var synced = false;
        var mod = loadCommitAndPush1082({
            file_read: function (args) {
                if (String(args.path).indexOf('pr_info.md') !== -1) return '**Branch**: `ai/gh-2427-fix` → `main`\n';
                if (String(args.path).indexOf('rework_base_head.txt') !== -1) return 'abcdef1234567\n';
                return '';
            },
            cli_execute_command: function (args) {
                var c = String(args.command || '');
                if (c.indexOf('git branch --show-current') !== -1) return 'ai/gh-2427-fix\n';
                if (c.indexOf('git diff --cached --stat') !== -1) return '';
                if (c.indexOf('git diff --name-only abcdef1234567 HEAD') !== -1) return '';
                if (c.indexOf('git push') !== -1) pushed = true;
                return '';
            }
        }, {
            './common/pullRequest.js': Object.assign({}, PR_HELPER_REAL, {
                readStagedDiffStat: function () { return ''; },
                syncBranchWithBase: function () { synced = true; return { success: true }; }
            })
        });
        var res = mod.commitAndPush('pr-2454', baseConfig({ git: { baseBranch: 'main' } }), {});
        assert.equal(res.hasChanges, false);
        assert.equal(pushed, false, 'must not push an empty merge commit on a 0-change rework lap');
        assert.equal(synced, false);
    });

    test('finalizeTicketState moves linked issue to In Review when ticketKey is PR-anchored (pr-N)', function () {
        var moved = [];
        var loaded = loadPushReworkChangesForAction({});
        var tracker = {
            moveToStatus: function (k, s) { moved.push({ key: k, status: s }); },
            assignTo: function () {},
            removeLabel: function () {}
        };
        loaded.mod.finalizeTicketState(
            tracker,
            'pr-2454',
            { IN_REVIEW: 'In Review' },
            {},
            {},
            null,
            { number: 2454, title: 'feat(acp): #2427', head: { ref: 'ai/gh-2427-fix' }, body: 'Closes #2427' }
        );
        assert.deepEqual(moved, [
            { key: 'pr-2454', status: 'In Review' },
            { key: 'gh-2427', status: 'In Review' }
        ]);
    });

    test('finalizeTicketState handles moveToStatus and assignTo/removeLabel errors gracefully', function () {
        var loaded = loadPushReworkChangesForAction({});
        var tracker = {
            moveToStatus: function () { throw new Error('move err'); },
            assignTo: function () { throw new Error('assign err'); },
            removeLabel: function () { throw new Error('label err'); }
        };
        loaded.mod.finalizeTicketState(
            tracker,
            'PROJ-99',
            { IN_REVIEW: 'In Review' },
            { initiator: 'u1', metadata: { contextId: 'ctx' } },
            {},
            null,
            null
        );
    });
});

suite('pushReworkChanges — cacheCompletionArtifacts interLegGitDelta hook', function () {
    test('records finalized HEAD via interLegGitDelta and swallows failures non-fatally', function () {
        var recorded = [];
        var modOk = loadCommitAndPush1082({}, {
            './common/interLegGitDelta.js': {
                recordFinalizedHead: function (ctx) { recorded.push(ctx); }
            }
        });
        modOk.cacheCompletionArtifacts({}, 'pr-42', { owner: 'acme', repo: 'app' }, '/repo');
        assert.equal(recorded.length, 1);
        assert.equal(recorded[0].ticketKey, 'pr-42');
        assert.equal(recorded[0].repo, 'acme/app');
        assert.equal(recorded[0].workingDir, '/repo');

        var modThrow = loadCommitAndPush1082({}, {
            './common/interLegGitDelta.js': {
                recordFinalizedHead: function () { throw new Error('disk full'); }
            }
        });
        assert.doesNotThrow(function () {
            modThrow.cacheCompletionArtifacts({}, 'pr-42', null, null);
        });
    });
});
