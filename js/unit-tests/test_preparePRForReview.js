/**
 * Unit tests for js/preparePRForReview.js (gh-927 CRAP refactor).
 *
 * Two layers:
 *  1. Characterization tests on action() — pin the current behaviour of PR
 *     context assembly, PR-anchored (pr-N / jobParams.prNumber|pr) variants,
 *     missing-data fallbacks, failure comments, tracker/SCM call order.
 *  2. Direct tests of the extracted parse, build and resolve helpers.
 */

// Hermetic DEFAULT_TRACKER (the test_buildEncodedConfig pattern): the
// deployment-level env var leaks through the REAL Java bridge on the dmtools
// host (java.lang.System.getenv) and flips trackers.js to the github
// provider, whose jira_* recording globals these suites never mock. The shim
// answers null for DEFAULT_TRACKER — createTracker falls through to
// config/customParams (jira here) — and defers every other name to the real
// bridge. File-scoped for isolated runs; in run_all the same shim semantics
// already come from test_buildEncodedConfig.js.
var __scope__ = typeof globalThis !== 'undefined' ? globalThis : (typeof global !== 'undefined' ? global : this);
var __realJava__ = __scope__ ? __scope__.java : undefined;
__scope__.java = {
    lang: { System: { getenv: function(name) {
        if (name === 'DEFAULT_TRACKER') { return null; }
        try { return __realJava__.lang.System.getenv(name); } catch (eEnv) { return null; }
    } } }
};

function prTrackersWith(mocks) {
    return loadModule('js/common/trackers.js', makeRequire({
        '../config.js': configModule,
        './ticketKeyShapes.js': loadModule('js/common/ticketKeyShapes.js')
    }), mocks);
}

function prCommentMarkup() {
    return loadModule('js/common/commentMarkup.js',
        makeRequire({ './ticketKeyShapes.js': loadModule('js/common/ticketKeyShapes.js') }));
}

// gh-1404: the real diff-of-diff module with its own dependency chain.
function prNewHunksReal() {
    var machineAuthor = machineAuthorReal();
    var reviewVerdicts = loadModule('js/common/reviewVerdicts.js',
        makeRequire({ './machineAuthor.js': machineAuthor }), {});
    return loadModule('js/common/prNewHunks.js',
        makeRequire({
            './machineAuthor.js': machineAuthor,
            './reviewVerdicts.js': reviewVerdicts
        }), {});
}

// gh-1404: a real machine verdict-record comment body for one head, authored
// by the allowlisted machine identity.
function verdictCommentBody(head, at) {
    var machineAuthor = machineAuthorReal();
    var reviewVerdicts = loadModule('js/common/reviewVerdicts.js',
        makeRequire({ './machineAuthor.js': machineAuthor }), {});
    return reviewVerdicts.buildVerdictComment({
        head: head, verdict: 'REQUEST_CHANGES',
        blocking: 1, important: 0, suggestions: 0, nits: 0, digest: 0,
        at: at || '2026-11-08T10:00:00Z', source: 'pr_review.json'
    });
}

// A real machine finding-registry comment body (gh-1332) — file-scope so the
// gh-1404 suites can build one for direct-call tests too.
function registryCommentBodyFor() {
    var fr = loadModule('js/common/findingRegistry.js', makeRequire({
        './machineAuthor.js': machineAuthorReal(),
        './reviewVerdicts.js': loadModule('js/common/reviewVerdicts.js',
            makeRequire({ './machineAuthor.js': machineAuthorReal() }), {})
    }), {});
    var policy = fr.resolveIdentityPolicy({}, null);
    var outcome = fr.applyRound(null, { at: '2026-11-03T10:00:00Z', findings: [
        { file: 'src/auth.ts', claim: 'nothing validates a token', severity: 'BLOCKING', line: 45 }
    ] }, policy);
    return fr.buildRegistryComment(Object.assign(outcome.registry, { at: '2026-11-03T10:00:00Z' }));
}

function prRecorder() {
    return { comments: [], gitOps: [], ghCalls: [], parentCalls: [], configCalls: [], autoStartCalls: [] };
}

// gh-1471: the real reviewer-pool chain (pure modules, no dmtools globals).
function prPoolPolicyReal() {
    var machineAuthor = machineAuthorReal();
    var reviewVerdicts = loadModule('js/common/reviewVerdicts.js',
        makeRequire({ './machineAuthor.js': machineAuthor }), {});
    return loadModule('js/common/reviewPolicy.js',
        makeRequire({ './reviewVerdicts.js': reviewVerdicts }), {});
}

function prReviewPoolReal() {
    return loadModule('js/common/reviewPool.js', makeRequire({
        './reviewPolicy.js': prPoolPolicyReal(),
        './reviewPoolSchema.js': loadModule('js/common/reviewPoolSchema.js', makeRequire({}), {})
    }), {});
}

function prReviewPoolMarkersReal() {
    var machineAuthor = machineAuthorReal();
    var reviewVerdicts = loadModule('js/common/reviewVerdicts.js',
        makeRequire({ './machineAuthor.js': machineAuthor }), {});
    return loadModule('js/common/reviewPoolMarkers.js',
        makeRequire({ './reviewVerdicts.js': reviewVerdicts }), {});
}

// gh-1471: the IN-JOB round executor (the fire-and-forget dispatcher module
// is gone — this is the real one, pure modules only).
function prReviewPoolInJobReal() {
    return loadModule('js/common/reviewPoolInJob.js', makeRequire({
        './reviewPoolCandidates.js': loadModule('js/common/reviewPoolCandidates.js', makeRequire({
            './machineAuthor.js': machineAuthorReal(),
            './reviewPolicy.js': prPoolPolicyReal()
        }), {})
    }), {});
}



function prGhMocks(opts, record) {
    return {
        findPRForTicket: function(scm, ticketKey, options) {
            record.ghCalls.push({ fn: 'findPRForTicket', ticketKey: ticketKey, options: options });
            return opts.findPRResult !== undefined ? opts.findPRResult :
                { number: 42, title: 'TS-42 change', head: { ref: 'ai/TS-42', sha: 'abc123def' } };
        },
        getPRDetails: function(scm, prNumber) {
            record.ghCalls.push({ fn: 'getPRDetails', prNumber: prNumber });
            if (opts.prDetails !== undefined) return opts.prDetails;
            // Echo the requested PR number — the real helper returns the
            // full PR object for the id it fetched.
            return {
                number: prNumber,
                html_url: 'https://example.com/pull/' + prNumber,
                head: { ref: 'ai/TS-42', sha: 'abc123def' },
                base: { ref: 'main' },
                changed_files: 3
            };
        },
        fetchDiscussionsAndRawData: function(scm, prNumber) {
            record.ghCalls.push({ fn: 'fetchDiscussionsAndRawData', prNumber: prNumber });
            return opts.discussions !== undefined ? opts.discussions :
                { markdown: '# PR Discussion History', rawThreads: [{ index: 1, body: 'x' }] };
        },
        detectFailedChecks: function(scm, headSha, inputFolder, jenkinsBasePath, diffText) {
            record.ghCalls.push({ fn: 'detectFailedChecks', headSha: headSha,
                inputFolder: inputFolder, jenkinsBasePath: jenkinsBasePath, diffText: diffText });
            return opts.failedChecks || [];
        }
    };
}

// gh-1404 rework (review thread 🚨 CRAP ratchet): the diff-of-diff mock
// builders live in their own factory — keeping them inside prGitOpsMocks
// pushed that factory past the CRAP threshold (CC 10 > 8). Splitting keeps
// every mock factory under the gate; the merged shape is identical.
function prNewHunksGitOpsMocks(opts, record) {
    return {
        // gh-1404: the diff-of-diff for pr_new_hunks.txt (re-review rounds).
        getDiffBetweenCommits: function(fromSha, toSha, workingDir) {
            record.gitOps.push({ fn: 'getDiffBetweenCommits', fromSha: fromSha,
                toSha: toSha, workingDir: workingDir });
            if (opts.diffBetweenCommitsError) throw opts.diffBetweenCommitsError;
            return opts.diffBetweenCommits !== undefined ? opts.diffBetweenCommits : '+ rework hunk line';
        },
        trimLargeTextForInput: function(content, label, maxChars) {
            record.gitOps.push({ fn: 'trimLargeTextForInput', label: label,
                length: content ? content.length : 0 });
            return content || '';
        }
    };
}

function prGitOpsMocks(opts, record) {
    return Object.assign({
        checkoutPRBranch: function(branchName, workingDir, baseBranch, pullRef) {
            var entry = { fn: 'checkoutPRBranch', branchName: branchName,
                workingDir: workingDir, baseBranch: baseBranch };
            if (pullRef !== undefined && pullRef !== null) entry.pullRef = pullRef;
            record.gitOps.push(entry);
            if (opts.checkoutError) throw opts.checkoutError;
        },
        getPRDiff: function(baseBranch, headBranch, workingDir) {
            record.gitOps.push({ fn: 'getPRDiff', baseBranch: baseBranch,
                headBranch: headBranch, workingDir: workingDir });
            return opts.diffText !== undefined ? opts.diffText : 'diff --git a/x b/x';
        },
        writePRContext: function(inputFolder, prDetails, diff, markdown, rawThreads) {
            record.gitOps.push({ fn: 'writePRContext', inputFolder: inputFolder,
                prNumber: prDetails && prDetails.number, diff: diff,
                markdown: markdown, rawThreads: rawThreads });
        },
        writeInputFile: function(path, content, label) {
            record.gitOps.push({ fn: 'writeInputFile', path: path, content: content, label: label });
        }
    }, prNewHunksGitOpsMocks(opts, record));
}

function prTrackerGlobals(record, trackerThrows) {
    var g = {
        jira_post_comment: function(a) { record.comments.push({ tool: 'jira_post_comment', args: a }); },
        jira_add_label: function(a) { record.comments.push({ tool: 'jira_add_label', args: a }); },
        // gh-1540: the non-verdict exits clear the carrier from the ticket —
        // recorded so the suites can assert the both-anchors clear.
        jira_remove_label: function(a) { record.comments.push({ tool: 'jira_remove_label', args: a }); },
        ado_add_work_item_comment: function(a) { record.comments.push({ tool: 'ado_add_work_item_comment', args: a }); }
    };
    if (trackerThrows) {
        g.jira_post_comment = function() { throw new Error('tracker down'); };
    }
    return g;
}

function prConfigLoader(opts, record) {
    return {
        loadProjectConfig: function(params) {
            record.configCalls.push(params);
            if (opts.configError) throw opts.configError;
            return opts.config || {};
        },
        createScm: function() {
            return Object.assign({
                getRemoteRepoInfo: function() {
                    return opts.remoteRepoInfo !== undefined ? opts.remoteRepoInfo :
                        { owner: 'acme', repo: 'widget' };
                }
            }, opts.scm || {});
        }
    };
}

function prParentMock(opts, record) {
    return {
        action: function(params) {
            record.parentCalls.push(params);
            if (opts.parentError) throw opts.parentError;
        }
    };
}

// gh-1351: the expected review_policy.md body for the built-in default policy
// (the real policy chain, same as production).
function reviewPolicyContextContent() {
    var machineAuthor = machineAuthorReal();
    var reviewVerdicts = loadModule('js/common/reviewVerdicts.js',
        makeRequire({ './machineAuthor.js': machineAuthor }), {});
    var reviewPolicy = loadModule('js/common/reviewPolicy.js',
        makeRequire({ './reviewVerdicts.js': reviewVerdicts }), {});
    return reviewPolicy.policyInputContextMarkdown(reviewPolicy.defaultPolicy());
}

/**
 * Loads js/preparePRForReview.js with injected fakes.
 * See the suites below for the opts each test uses.
 */
/** gh-1471: the reviewer-pool resolution reads the filesystem — tests that
 * exercise the dispatcher serve the skill files through this map (absent →
 * no globals change, the existing suites stay untouched). */
function applyPoolFileMocks(globalMocks, opts) {
    if (!opts.poolFileMap) return;
    globalMocks.file_read = function(args) {
        var p = args && (args.path || args);
        if (opts.poolFileMap[p] !== undefined) return opts.poolFileMap[p];
        return null;
    };
    globalMocks.file_list = function(args) {
        var dir = args && (args.path || args);
        if (opts.poolListings && opts.poolListings[dir]) return opts.poolListings[dir];
        return null;
    };
}

/** The gh-1471 pool execution chain, resolved for real (pure modules). */
function prReviewPoolLegSetupReal() {
    return loadModule('js/common/reviewPoolLegSetup.js', makeRequire({
        './branchSetup.js': loadModule('js/common/branchSetup.js'),
        './reviewPool.js': prReviewPoolReal(),
        './reviewPoolInJob.js': prReviewPoolInJobReal()
    }), {});
}

/** The forkCheckout module: real + the fork env reader when the suite
 * serves one (opts.forkEnv), real-defaulted otherwise. */
function forkCheckoutModuleOf(opts) {
    return loadModule('js/common/forkCheckout.js',
        makeRequire({ './validationLiveness.js': loadModule('js/common/validationLiveness.js') }),
        opts.forkEnv ? { get_env_variable: function(k) { return opts.forkEnv[k] || null; } } : {});
}

/** The autoStart module shim: the trigger is recorded, the trigger call succeeds. */
function autoStartModuleOf(opts, record) {
    return Object.assign({
        triggerConfiguredWorkflowForTicket: function(options) {
            record.autoStartCalls.push(options);
            return true;
        },
        triggerSmIfIdle: function() {}
    }, opts.autoStart || {});
}

/** prLoad's require map: the action's collaborators, shims where the suite
 * asserts on them, the real pure modules everywhere else. */
function prRequireMapOf(opts, record, globalMocks, actionMocks) {
    return {
        './config.js': configModule,
        './configLoader.js': prConfigLoader(opts, record),
        './common/githubHelpers.js': Object.assign(prGhMocks(opts, record), opts.gh || {}),
        './common/gitOps.js': Object.assign(prGitOpsMocks(opts, record), opts.gitOps || {}),
        './common/branchSetup.js': loadModule('js/common/branchSetup.js'),
        './common/commentMarkup.js': prCommentMarkup(),
        './fetchParentContextToInput.js': prParentMock(opts, record),
        './common/trackers.js': prTrackersWith(globalMocks),
        './common/machineAuthor.js': loadModule('js/common/machineAuthor.js', makeRequire({}), {}),
        './common/findingRegistry.js': loadModule('js/common/findingRegistry.js', makeRequire({
            './machineAuthor.js': machineAuthorReal(),
            './reviewVerdicts.js': loadModule('js/common/reviewVerdicts.js',
                makeRequire({ './machineAuthor.js': machineAuthorReal() }), {})
        }), {}),
        // gh-1404: the real diff-of-diff module — the pr_new_hunks.txt step
        // reads verdict records through it.
        './common/prNewHunks.js': prNewHunksReal(),
        // gh-1351: the real reviewPolicy chain — the leg-start validation and
        // the review_policy.md stamp read it.
        './common/reviewPolicy.js': loadModule('js/common/reviewPolicy.js', makeRequire({
            './reviewVerdicts.js': loadModule('js/common/reviewVerdicts.js',
                makeRequire({ './machineAuthor.js': machineAuthorReal() }), {})
        }), {}),
        './common/forkCheckout.js': forkCheckoutModuleOf(opts),
        // gh-1471: the real reviewer-pool execution chain — the leg dispatcher
        // (the gh-1471 pool wiring) resolves the pool + plans the round through
        // these pure modules.
        './common/reviewPool.js': prReviewPoolReal(),
        './common/reviewPoolInJob.js': prReviewPoolInJobReal(),
        './common/reviewPoolLegSetup.js': prReviewPoolLegSetupReal(),
        './common/outputFiles.js': loadModule('js/common/outputFiles.js', makeRequire({}), actionMocks),
        './common/autoStart.js': autoStartModuleOf(opts, record)
    };
}

function prLoad(opts) {
    opts = opts || {};
    var record = opts.record || prRecorder();
    var globalMocks = prTrackerGlobals(record, opts.trackerThrows);
    applyPoolFileMocks(globalMocks, opts);

    // The action's globals (the sandbox): shared by the module AND the real
    // common modules it loads (outputFiles reads through the file_read global).
    var actionMocks = Object.assign({}, globalMocks, opts.globals || {});
    var module = loadModule('js/preparePRForReview.js', makeRequire(
        prRequireMapOf(opts, record, globalMocks, actionMocks)), actionMocks);

    return { module: module, record: record };
}

// ── gh-1332: the finding-identity registry injection (pr_findings.md) ────────

suite('preparePRForReview — gh-1332 finding-registry injection', function() {

    function registryCommentBody() {
        var fr = loadModule('js/common/findingRegistry.js', makeRequire({
            './machineAuthor.js': machineAuthorReal(),
            './reviewVerdicts.js': loadModule('js/common/reviewVerdicts.js',
                makeRequire({ './machineAuthor.js': machineAuthorReal() }), {})
        }), {});
        var policy = fr.resolveIdentityPolicy({}, null);
        var outcome = fr.applyRound(null, { at: '2026-11-03T10:00:00Z', findings: [
            { file: 'src/auth.ts', claim: 'nothing validates a token', severity: 'BLOCKING', line: 45 }
        ] }, policy);
        return fr.buildRegistryComment(Object.assign(outcome.registry, { at: '2026-11-03T10:00:00Z' }));
    }

    test('a registry on the PR injects pr_findings.md into the input folder', function() {
        var rec = prRecorder();
        var body = registryCommentBody();
        var loaded = prLoad({
            record: rec,
            config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' }, machineAuthor: 'ai-teammate' },
            scm: { getPrComments: function() { return [{ body: body, user: { login: 'ai-teammate' } }]; } }
        });

        var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });
        assert.ok(result.success, 'the review start still succeeds');
        var write = rec.gitOps.filter(function(g) { return g.fn === 'writeInputFile' && g.path === 'input/TS-42/pr_findings.md'; });
        assert.equal(write.length, 1, 'exactly one pr_findings.md write');
        assert.contains(write[0].content, 'F1');
        assert.contains(write[0].content, 'verify fixed');
        assert.contains(write[0].content, 'nothing validates a token');
    });

    test('no registry on the PR → no pr_findings.md write', function() {
        var rec = prRecorder();
        var loaded = prLoad({
            record: rec,
            config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' } },
            scm: { getPrComments: function() { return []; } }
        });
        var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });
        assert.ok(result.success);
        assert.equal(rec.gitOps.filter(function(g) {
            return g.fn === 'writeInputFile' && String(g.path).indexOf('pr_findings.md') !== -1;
        }).length, 0, 'no pr_findings.md write (the gh-1351 review_policy.md stamp is a separate, intended write)');
    });

    test('a forged registry (non-machine author) is invisible — nothing injects', function() {
        var rec = prRecorder();
        var body = registryCommentBody();
        var loaded = prLoad({
            record: rec,
            config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' }, machineAuthor: 'ai-teammate' },
            scm: { getPrComments: function() { return [{ body: body, user: { login: 'random-user' } }]; } }
        });
        var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });
        assert.ok(result.success);
        assert.equal(rec.gitOps.filter(function(g) {
            return g.fn === 'writeInputFile' && String(g.path).indexOf('pr_findings.md') !== -1;
        }).length, 0, 'no pr_findings.md write (the gh-1351 review_policy.md stamp is a separate, intended write)');
    });

    test('comment-read failure is non-fatal', function() {
        var rec = prRecorder();
        var loaded = prLoad({
            record: rec,
            config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' }, machineAuthor: 'ai-teammate' },
            scm: { getPrComments: function() { throw new Error('api down'); } }
        });
        var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });
        assert.ok(result.success, 'the injection never breaks review setup');
        assert.equal(rec.gitOps.filter(function(g) {
            return g.fn === 'writeInputFile' && String(g.path).indexOf('pr_findings.md') !== -1;
        }).length, 0, 'no pr_findings.md write (the gh-1351 review_policy.md stamp is a separate, intended write)');
    });

    test('a provider without getPrComments skips the injection quietly', function() {
        var rec = prRecorder();
        var loaded = prLoad({
            record: rec,
            config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' } }
        });
        var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });
        assert.ok(result.success);
        assert.equal(rec.gitOps.filter(function(g) {
            return g.fn === 'writeInputFile' && String(g.path).indexOf('pr_findings.md') !== -1;
        }).length, 0, 'no pr_findings.md write (the gh-1351 review_policy.md stamp is a separate, intended write)');
    });
});

// ── gh-1404: the diff-of-diff injection (pr_new_hunks.txt) ───────────────────
// A re-review round reviews the hunks added since the last reviewed head;
// unchanged lines are frozen. The step is best-effort end to end: a first
// round (no verdict record), an unchanged head, a failed diff command or a
// provider without getPrComments leaves the input exactly as before.

suite('preparePRForReview — gh-1404 diff-of-diff injection (pr_new_hunks.txt)', function() {

    test('a moved head since the last review round injects pr_new_hunks.txt', function() {
        var rec = prRecorder();
        var loaded = prLoad({
            record: rec,
            poolFileMap: {}, poolListings: {}, // hermetic: no pool in this assertion (gh-1406 wire fix)
            config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' }, machineAuthor: 'ai-teammate' },
            // prDetails head is 'abc123def'; the last reviewed head differs.
            scm: { getPrComments: function() { return [
                { body: verdictCommentBody('bbb222ccc333'), user: { login: 'ai-teammate' } }
            ]; } }
        });

        var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });
        assert.ok(result.success, 'the review start still succeeds');
        var diffCall = rec.gitOps.filter(function(g) { return g.fn === 'getDiffBetweenCommits'; });
        assert.equal(diffCall.length, 1, 'exactly one diff-of-diff command');
        assert.equal(diffCall[0].fromSha, 'bbb222ccc333', 'diff FROM the last reviewed head');
        assert.equal(diffCall[0].toSha, 'abc123def', 'diff TO the current head');
        var write = rec.gitOps.filter(function(g) {
            return g.fn === 'writeInputFile' && g.path === 'input/TS-42/pr_new_hunks.txt';
        });
        assert.equal(write.length, 1, 'exactly one pr_new_hunks.txt write');
        assert.contains(write[0].content, 'bbb222ccc333');
        assert.contains(write[0].content, '+ rework hunk line');
        assert.contains(write[0].content, 'frozen');
    });

    test('no verdict record (first review round) → no pr_new_hunks.txt write', function() {
        var rec = prRecorder();
        var loaded = prLoad({
            record: rec,
            config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' }, machineAuthor: 'ai-teammate' },
            scm: { getPrComments: function() { return []; } }
        });
        var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });
        assert.ok(result.success);
        assert.equal(rec.gitOps.filter(function(g) {
            return g.fn === 'getDiffBetweenCommits' ||
                (g.fn === 'writeInputFile' && String(g.path).indexOf('pr_new_hunks') !== -1);
        }).length, 0, 'first round reviews the full diff — no diff-of-diff call, no write');
    });

    test('re-review at the SAME head → no pr_new_hunks.txt write (everything frozen)', function() {
        var rec = prRecorder();
        var loaded = prLoad({
            record: rec,
            config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' }, machineAuthor: 'ai-teammate' },
            scm: { getPrComments: function() { return [
                { body: verdictCommentBody('abc123def'), user: { login: 'ai-teammate' } }
            ]; } }
        });
        var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });
        assert.ok(result.success);
        assert.equal(rec.gitOps.filter(function(g) {
            return g.fn === 'getDiffBetweenCommits' ||
                (g.fn === 'writeInputFile' && String(g.path).indexOf('pr_new_hunks') !== -1);
        }).length, 0, 'same head — no new hunks, the full-diff review applies');
    });

    test('a forged verdict record (non-machine author) → no pr_new_hunks.txt write', function() {
        var rec = prRecorder();
        var body = verdictCommentBody('bbb222ccc333');
        var loaded = prLoad({
            record: rec,
            config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' }, machineAuthor: 'ai-teammate' },
            scm: { getPrComments: function() { return [{ body: body, user: { login: 'random-user' } }]; } }
        });
        var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });
        assert.ok(result.success);
        assert.equal(rec.gitOps.filter(function(g) {
            return g.fn === 'getDiffBetweenCommits' ||
                (g.fn === 'writeInputFile' && String(g.path).indexOf('pr_new_hunks') !== -1);
        }).length, 0);
    });

    test('a failed diff-of-diff command → no write, review start unaffected', function() {
        var rec = prRecorder();
        var loaded = prLoad({
            record: rec,
            config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' }, machineAuthor: 'ai-teammate' },
            diffBetweenCommits: '',
            scm: { getPrComments: function() { return [
                { body: verdictCommentBody('bbb222ccc333'), user: { login: 'ai-teammate' } }
            ]; } }
        });
        var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });
        assert.ok(result.success, 'the missing last-reviewed head degrades to the full-diff review');
        assert.equal(rec.gitOps.filter(function(g) {
            return g.fn === 'writeInputFile' && String(g.path).indexOf('pr_new_hunks') !== -1;
        }).length, 0);
    });

    test('comment-read failure is non-fatal', function() {
        var rec = prRecorder();
        var loaded = prLoad({
            record: rec,
            config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' }, machineAuthor: 'ai-teammate' },
            scm: { getPrComments: function() { throw new Error('api down'); } }
        });
        var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });
        assert.ok(result.success, 'the injection never breaks review setup');
        assert.equal(rec.gitOps.filter(function(g) {
            return g.fn === 'writeInputFile' && String(g.path).indexOf('pr_new_hunks') !== -1;
        }).length, 0);
    });

    test('a provider without getPrComments skips the injection quietly', function() {
        var rec = prRecorder();
        var loaded = prLoad({
            record: rec,
            config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' } }
        });
        var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });
        assert.ok(result.success);
        assert.equal(rec.gitOps.filter(function(g) {
            return g.fn === 'getDiffBetweenCommits' ||
                (g.fn === 'writeInputFile' && String(g.path).indexOf('pr_new_hunks') !== -1);
        }).length, 0);
    });

    test('a null PR-details head skips the injection quietly', function() {
        var loaded = prLoad({
            config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' }, machineAuthor: 'ai-teammate' }
        });
        var ctx = {
            scm: { getPrComments: function() { return []; } },
            config: { workingDir: '/w' },
            jp: {},
            inputFolder: 'input/TS-42'
        };
        assert.equal(loaded.module.writeNewHunksContext(ctx, { number: 42, head: { sha: null } }), false);
        assert.equal(loaded.module.writeNewHunksContext(ctx, null), false);
    });

    // gh-1404 rework (review thread ⚠️): steps 6.5 and 6.6 parse the SAME
    // comment payload (registry records / verdict records) — one provider
    // fetch serves both; a second getPrComments round-trip per round is a
    // wasted API budget line and a duplicated failure surface.
    test('steps 6.5+6.6 read the PR comment list ONCE per review round', function() {
        var rec = prRecorder();
        var fetches = 0;
        var loaded = prLoad({
            record: rec,
            config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' }, machineAuthor: 'ai-teammate' },
            scm: { getPrComments: function() { fetches++; return []; } }
        });
        var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });
        assert.ok(result.success);
        assert.equal(fetches, 1, 'one getPrComments round-trip serves the registry AND the diff-of-diff step');
    });

    test('one shared fetch still feeds BOTH injections when a moved head injects pr_new_hunks.txt', function() {
        var rec = prRecorder();
        var fetches = 0;
        var loaded = prLoad({
            record: rec,
            config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' }, machineAuthor: 'ai-teammate' },
            scm: { getPrComments: function() {
                fetches++;
                return [{ body: verdictCommentBody('bbb222ccc333'), user: { login: 'ai-teammate' } }];
            } }
        });
        var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });
        assert.ok(result.success);
        assert.equal(fetches, 1, 'still exactly one fetch on a re-review round');
        assert.equal(rec.gitOps.filter(function(g) {
            return g.fn === 'writeInputFile' && String(g.path).indexOf('pr_new_hunks') !== -1;
        }).length, 1, 'the diff-of-diff write still happens from the shared payload');
    });

    test('a shared-fetch transport failure is non-fatal and skips both steps quietly', function() {
        var rec = prRecorder();
        var loaded = prLoad({
            record: rec,
            config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' }, machineAuthor: 'ai-teammate' },
            scm: { getPrComments: function() { throw new Error('api down'); } }
        });
        var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });
        assert.ok(result.success, 'the review start never breaks on a comment-read failure');
        assert.equal(rec.gitOps.filter(function(g) {
            return g.fn === 'writeInputFile' &&
                (String(g.path).indexOf('pr_new_hunks') !== -1 || String(g.path).indexOf('pr_findings') !== -1);
        }).length, 0, 'both context injections skip when the shared fetch fails');
    });

    test('writeNewHunksContext honors a pre-fetched comment list (direct-call shape)', function() {
        var rec = prRecorder();
        var loaded = prLoad({ record: rec });
        var ctx = {
            scm: { getPrComments: function() { throw new Error('must not be called when comments are passed in'); } },
            config: { workingDir: '/w', machineAuthor: 'ai-teammate' },
            jp: {},
            inputFolder: 'input/TS-42'
        };
        var comments = [{ body: verdictCommentBody('bbb222ccc333'), user: { login: 'ai-teammate' } }];
        assert.equal(loaded.module.writeNewHunksContext(ctx, { number: 42, head: { sha: 'abc123def' } }, comments), true,
            'the moved-head round writes from the passed-in comments without a fetch');
        assert.equal(rec.gitOps.filter(function(g) { return g.fn === 'getDiffBetweenCommits'; }).length, 1);
    });

    // Direct-call coverage for the optional-comments contract both writers
    // share (gh-1404 rework): omitted → the step fetches its own list;
    // explicit null → the step skips quietly. Keeps the fallback branches
    // covered for the CRAP ratchet, too.
    test('writeFindingRegistryContext fetches its own list when comments are omitted (direct call)', function() {
        var rec = prRecorder();
        var loaded = prLoad({ record: rec });
        var ctx = {
            scm: { getPrComments: function() { return [
                { body: registryCommentBodyFor(), user: { login: "ai-teammate" } }
            ]; } },
            config: { machineAuthor: 'ai-teammate' },
            jp: {},
            inputFolder: 'input/TS-42'
        };
        assert.equal(loaded.module.writeFindingRegistryContext(ctx, 42), true,
            'the omitted-comments shape fetches and writes the registry');
        assert.equal(rec.gitOps.filter(function(g) {
            return g.fn === 'writeInputFile' && g.path === 'input/TS-42/pr_findings.md';
        }).length, 1);
    });

    test('writeFindingRegistryContext skips quietly on an explicit null comment list', function() {
        var rec = prRecorder();
        var loaded = prLoad({ record: rec });
        var ctx = {
            scm: { getPrComments: function() { throw new Error('must not be called when comments are passed in'); } },
            config: { machineAuthor: 'ai-teammate' },
            jp: {},
            inputFolder: 'input/TS-42'
        };
        assert.equal(loaded.module.writeFindingRegistryContext(ctx, 42, null), false);
        assert.equal(rec.gitOps.filter(function(g) { return g.fn === 'writeInputFile'; }).length, 0);
    });
});

suite('preparePRForReview.action — happy paths', function() {

test('ticket-anchored: assembles PR context, posts review-started comment, returns result', function() {
    var rec = prRecorder();
    var loaded = prLoad({
        record: rec,
        config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' } },
        failedChecks: [],
        poolFileMap: {}, poolListings: {} // hermetic: no pool in this assertion (gh-1406 wire fix)
    });

    var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });

    assert.deepEqual(result, {
        success: true,
        prNumber: 42,
        prUrl: 'https://example.com/pull/42',
        branchName: 'ai/TS-42',
        owner: 'acme',
        repo: 'widget'
    });
    assert.deepEqual(rec.gitOps, [
        { fn: 'checkoutPRBranch', branchName: 'ai/TS-42', workingDir: undefined, baseBranch: 'main' },
        { fn: 'getPRDiff', baseBranch: 'main', headBranch: 'ai/TS-42', workingDir: undefined },
        { fn: 'writePRContext', inputFolder: 'input/TS-42', prNumber: 42,
            diff: 'diff --git a/x b/x', markdown: '# PR Discussion History',
            rawThreads: [{ index: 1, body: 'x' }] },
        // gh-1351: the resolved reviewPolicy rides every review run context.
        { fn: 'writeInputFile', path: 'input/TS-42/review_policy.md',
            content: reviewPolicyContextContent(),
            label: 'review_policy.md (resolved review policy — gh-1351)' }
    ]);
    assert.deepEqual(rec.ghCalls.map(function(c) { return c.fn; }),
        ['findPRForTicket', 'getPRDetails', 'fetchDiscussionsAndRawData', 'detectFailedChecks']);
    assert.deepEqual(rec.ghCalls[3], { fn: 'detectFailedChecks', headSha: 'abc123def',
        inputFolder: 'input/TS-42', jenkinsBasePath: undefined,
        diffText: 'diff --git a/x b/x' });
    // One tracker comment: the "review started" notice (the gh-1540
    // ai_reviewing stamp rides the same record as its own jira_add_label
    // entry — filter the comment stream for the notice).
    var notice = rec.comments.filter(function(c) { return c.tool === 'jira_post_comment'; });
    assert.equal(notice.length, 1);
    var comment = notice[0].args.comment;
    assert.contains(comment, 'h3. 🔍 Automated PR Review Started');
    assert.contains(comment, '*Pull Request*: [PR #42|https://example.com/pull/42]');
    assert.contains(comment, '*Branch*: {code}ai/TS-42{code}');
    assert.contains(comment, '*Files Changed*: 3');
    assert.notContains(comment, 'CI checks failing');
    assert.contains(comment, '_Review results will be posted shortly..._');
    // Parent enrichment receives the original params.
    assert.equal(rec.parentCalls.length, 1);
    assert.equal(rec.parentCalls[0].inputFolderPath, 'input/TS-42');
});

test('failed CI checks are rendered as a jira panel with one line per check', function() {
    var rec = prRecorder();
    var loaded = prLoad({
        record: rec,
        config: { repository: { owner: 'acme', repo: 'widget' } },
        failedChecks: [{ name: 'build', conclusion: 'failure' }, { name: 'test', conclusion: 'timed_out' }]
    });

    var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });

    assert.equal(result.success, true);
    var ciNotice = rec.comments.filter(function(c) { return c.tool === 'jira_post_comment'; })[0];
    var comment = ciNotice.args.comment;
    assert.contains(comment, '*CI checks failing* — 2 check(s) did not pass');
    assert.contains(comment, '{panel:bgColor=#FFEBE6|borderColor=#DE350B}');
    assert.contains(comment, '* {code}build{code}');
    assert.contains(comment, '* {code}test{code}');
    assert.contains(comment, '{code}ci_failures.md{code} (summary) and {code}ci_failures_full.log{code} (full logs)');
});

test('pr-N anchored: no ticket lookup, no ticket comments, repo from git remote', function() {
    var rec = prRecorder();
    var loaded = prLoad({
        record: rec,
        config: {},
        remoteRepoInfo: { owner: 'octo', repo: 'app' }
    });

    var result = loaded.module.action({ inputFolderPath: 'input/pr-99', jobParams: {} });

    assert.deepEqual(result, {
        success: true,
        prNumber: 99,
        prUrl: 'https://example.com/pull/99',
        branchName: 'ai/TS-42',
        owner: 'octo',
        repo: 'app'
    });
    assert.deepEqual(rec.ghCalls.map(function(c) { return c.fn; }),
        ['getPRDetails', 'fetchDiscussionsAndRawData', 'detectFailedChecks']);
    assert.equal(rec.ghCalls[0].prNumber, 99);
    assert.equal(rec.comments.length, 0);
    assert.equal(rec.parentCalls.length, 0);
});

test('fork PR: checkoutPrBranch passes refs/pull/<N>/head pullRef to gitOps.checkoutPRBranch', function() {
    var rec = prRecorder();
    var loaded = prLoad({
        record: rec,
        config: { repository: { owner: 'IstiN', repo: 'dmtools-agents' }, git: { baseBranch: 'main' } },
        prDetails: {
            number: 1301,
            html_url: 'https://github.com/IstiN/dmtools-agents/pull/1301',
            head: { ref: 'feat/needs-input-upstream', sha: 'b06f1c57', repo: { full_name: 'ajaxspace/dmtools-agents' } },
            base: { ref: 'main', repo: { full_name: 'IstiN/dmtools-agents' } },
            changed_files: 6
        }
    });

    var result = loaded.module.action({ inputFolderPath: 'input/pr-1301', jobParams: {} });

    assert.equal(result.success, true);
    assert.deepEqual(rec.gitOps[0], {
        fn: 'checkoutPRBranch',
        branchName: 'feat/needs-input-upstream',
        workingDir: undefined,
        baseBranch: 'main',
        pullRef: 'refs/pull/1301/head'
    });
});

test('jobParams.prNumber and jobParams.pr act as PR anchors', function() {
    var loadedNumber = prLoad({ config: {} });
    var r1 = loadedNumber.module.action({ inputFolderPath: 'input/TS-77', jobParams: { prNumber: '77' } });
    assert.equal(r1.success, true);
    assert.equal(r1.prNumber, 77);
    assert.deepEqual(loadedNumber.record.ghCalls.map(function(c) { return c.fn; }),
        ['getPRDetails', 'fetchDiscussionsAndRawData', 'detectFailedChecks']);
    assert.equal(loadedNumber.record.ghCalls[0].prNumber, 77);

    var loadedPr = prLoad({ config: {} });
    var r2 = loadedPr.module.action({ inputFolderPath: 'input/TS-78', jobParams: { pr: '55' } });
    assert.equal(r2.success, true);
    assert.equal(r2.prNumber, 55);
});

test('config.prSearchFn is passed through to findPRForTicket', function() {
    var rec = prRecorder();
    var searchFn = function() { return null; };
    var loaded = prLoad({ record: rec, findPRResult: null,
        config: { repository: { owner: 'acme', repo: 'widget' }, prSearchFn: searchFn } });

    loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });

    assert.equal(rec.ghCalls[0].fn, 'findPRForTicket');
    assert.equal(rec.ghCalls[0].options.prSearchFn, searchFn);
});

});

suite('preparePRForReview.action — failure paths', function() {

test('repository resolution failure: jira comment + false', function() {
    var rec = prRecorder();
    var loaded = prLoad({ record: rec, config: {}, remoteRepoInfo: null });

    var result = loaded.module.action({ inputFolderPath: 'input/TS-3', jobParams: {} });

    assert.equal(result, false);
    assert.equal(rec.comments.length, 1);
    assert.equal(rec.comments[0].tool, 'jira_post_comment');
    assert.equal(rec.comments[0].args.key, 'TS-3');
    assert.equal(rec.comments[0].args.comment,
        'h3. ⚠️ PR Review Setup Failed\n\nCould not determine GitHub repository from git remote\n\n_Review cancelled — no PR to review._');
});

test('repository resolution failure on a pr-N anchor still posts the setup-failed comment', function() {
    var rec = prRecorder();
    var loaded = prLoad({ record: rec, config: {}, remoteRepoInfo: null });

    var result = loaded.module.action({ inputFolderPath: 'input/pr-9', jobParams: {} });

    assert.equal(result, false);
    assert.equal(rec.comments.length, 1);
    assert.contains(rec.comments[0].args.comment, 'Could not determine GitHub repository from git remote');
});

test('repository resolution failure with ado provider uses ado comment tool', function() {
    var rec = prRecorder();
    var loaded = prLoad({ record: rec, config: {}, remoteRepoInfo: null });

    var result = loaded.module.action({ inputFolderPath: 'input/33', jobParams: { customParams: { trackerProvider: 'ado' } } });

    assert.equal(result, false);
    assert.deepEqual(rec.comments.map(function(c) { return c.tool; }), ['ado_add_work_item_comment']);
    assert.equal(rec.comments[0].args.id, '33');
});

test('no open PR found: guidance comment + false', function() {
    var rec = prRecorder();
    var loaded = prLoad({ record: rec, config: { repository: { owner: 'acme', repo: 'widget' } }, findPRResult: null });

    var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });

    assert.equal(result, false);
    assert.equal(rec.comments.length, 1);
    assert.equal(rec.comments[0].args.comment,
        'h3. ⚠️ PR Review Setup Failed\n\nCould not find an open Pull Request associated with *TS-42*.\n\n' +
        'Please ensure:\n* A PR has been created with the ticket key in the title or branch name\n' +
        '* The PR is open and accessible\n\n_Review cancelled — no PR to review._');
});

test('PR details failure: comment + false, no context files written', function() {
    var rec = prRecorder();
    var loaded = prLoad({ record: rec, config: { repository: { owner: 'acme', repo: 'widget' } }, prDetails: null });

    var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });

    assert.equal(result, false);
    assert.equal(rec.comments.length, 1);
    assert.equal(rec.comments[0].args.comment,
        'h3. ⚠️ PR Review Setup Failed\n\nCould not fetch details for PR #42.\n\n_Review cancelled._');
    assert.equal(rec.gitOps.length, 0);
});

test('PR details failure on a pr-N anchor posts nothing', function() {
    var rec = prRecorder();
    var loaded = prLoad({ record: rec, config: {}, remoteRepoInfo: { owner: 'octo', repo: 'app' }, prDetails: null });

    var result = loaded.module.action({ inputFolderPath: 'input/pr-9', jobParams: {} });

    assert.equal(result, false);
    assert.equal(rec.comments.length, 0);
});

test('setup error (config load throws): false, no comment possible (tracker not yet created)', function() {
    var rec = prRecorder();
    var loaded = prLoad({ record: rec, configError: new Error('bad config') });

    var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: {} });

    assert.equal(result, false);
    assert.equal(rec.comments.length, 0);
});

test('setup error mid-flow (diff fails): error comment posted via tracker + false', function() {
    var rec = prRecorder();
    var loaded = prLoad({
        record: rec,
        config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' } },
        gitOps: {
            getPRDiff: function() { throw new Error('git exploded'); }
        }
    });

    var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: {} });

    assert.equal(result, false);
    // gh-1540: the leg stamps the ai_reviewing carrier right after the PR
    // details resolve — BEFORE the slow steps (checkout, diff) — so a
    // duplicate arming rule can only match for as long as the leg itself
    // runs. The stamp is a jira_add_label record in the shared mock
    // array; the error report is still the only COMMENT.
    var stamps = rec.comments.filter(function(c) { return c.tool === 'jira_add_label'; });
    assert.deepEqual(stamps.map(function(c) { return c.args.label; }), ['ai_reviewing'],
        'the carrier is stamped before the failing step');
    var comments = rec.comments.filter(function(c) { return c.tool === 'jira_post_comment'; });
    assert.equal(comments.length, 1);
    assert.equal(comments[0].args.key, 'TS-42');
    assert.equal(comments[0].args.comment,
        'h3. ❌ PR Review Setup Error\n\n{code}Error: git exploded{code}');
});

// gh-1540 rework (thread "stamp-then-die"): a leg that dies between the
// stamp and its post-action never reaches a verdict path — the carrier must
// come off BOTH anchors in the leg's own failure path, or every review
// arming rule skips on the stuck label forever and the naked-PR sweep
// refuses to re-arm under it.
test('failure path after the stamp clears the carrier from both anchors (ticket-anchored)', function() {
    var rec = prRecorder();
    rec.scmLabels = [];
    var loaded = prLoad({
        record: rec,
        scm: {
            addLabel: function(prId, label) { rec.scmLabels.push({ prId: prId, label: label }); },
            removeLabel: function(prId, label) { rec.scmLabels.push({ prId: prId, label: label, removed: true }); }
        },
        config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' } },
        gitOps: {
            getPRDiff: function() { throw new Error('git exploded'); }
        }
    });

    var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: {} });

    assert.equal(result, false);
    assert.ok(rec.scmLabels.some(function(l) {
        return l.prId === 42 && l.label === 'ai_reviewing' && l.removed === true;
    }), 'the PR carrier clears on the failure path: ' + JSON.stringify(rec.scmLabels));
    var ticketClears = rec.comments.filter(function(c) {
        return c.tool === 'jira_remove_label' && c.args.label === 'ai_reviewing';
    });
    assert.deepEqual(ticketClears.map(function(c) { return c.args.key; }), ['TS-42'],
        'the ticket carrier clears too — back to "review wanted, not running"');
});

test('failure path clears the PR and the branch-linked issue (PR-anchored, no ticket)', function() {
    var rec = prRecorder();
    rec.scmLabels = [];
    var loaded = prLoad({
        record: rec,
        scm: {
            addLabel: function(prId, label) { rec.scmLabels.push({ prId: prId, label: label }); },
            removeLabel: function(prId, label) { rec.scmLabels.push({ prId: prId, label: label, removed: true }); }
        },
        prDetails: {
            number: 33, html_url: 'https://example.com/pull/33',
            head: { ref: 'ai/gh-77', sha: 'abc123def' }, base: { ref: 'main' }, changed_files: 3
        },
        config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' } },
        gitOps: {
            getPRDiff: function() { throw new Error('git exploded'); }
        }
    });

    var result = loaded.module.action({ inputFolderPath: 'input/pr-33', jobParams: {} });

    assert.equal(result, false);
    var cleared = rec.scmLabels.filter(function(l) { return l.removed === true; });
    assert.deepEqual(cleared, [
        { prId: 33, label: 'ai_reviewing', removed: true },
        { prId: 77, label: 'ai_reviewing', removed: true }
    ], 'both PR anchors clear; a PR-anchored run has no ticket side: ' + JSON.stringify(rec.scmLabels));
    assert.equal(rec.comments.filter(function(c) { return c.tool === 'jira_remove_label'; }).length, 0,
        'no ticket-side writes on a PR-anchored leg');
});

test('setup error on a pr-N anchor posts nothing', function() {
    var rec = prRecorder();
    var loaded = prLoad({ record: rec, configError: new Error('bad config') });

    var result = loaded.module.action({ inputFolderPath: 'input/pr-5', jobParams: {} });

    assert.equal(result, false);
    assert.equal(rec.comments.length, 0);
});

test('missing inputFolderPath: false, no comment (nothing to report against)', function() {
    var rec = prRecorder();
    var loaded = prLoad({ record: rec, config: {} });

    var result = loaded.module.action({ jobParams: {} });

    assert.equal(result, false);
    assert.equal(rec.comments.length, 0);
});

});

suite('preparePRForReview.action — degraded data fallbacks', function() {

test('checkout failure is non-fatal: review continues', function() {
    var rec = prRecorder();
    var loaded = prLoad({
        record: rec,
        config: { repository: { owner: 'acme', repo: 'widget' }, workingDir: '/w', git: { baseBranch: 'main' } },
        checkoutError: new Error('local changes'),
        poolFileMap: {}, poolListings: {} // hermetic: no pool in this assertion (gh-1406 wire fix)
    });

    var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: {} });

    assert.equal(result.success, true);
    // gh-1351: checkout still fails → 3 git ops + the review_policy.md stamp.
    assert.equal(rec.gitOps.length, 4);
    assert.deepEqual(rec.gitOps[0], { fn: 'checkoutPRBranch', branchName: 'ai/TS-42', workingDir: '/w', baseBranch: 'main' });
    assert.deepEqual(rec.gitOps[1], { fn: 'getPRDiff', baseBranch: 'main', headBranch: 'ai/TS-42', workingDir: '/w' });
    assert.deepEqual(rec.gitOps[3], { fn: 'writeInputFile', path: 'input/TS-42/review_policy.md',
        content: reviewPolicyContextContent(), label: 'review_policy.md (resolved review policy — gh-1351)' });
});

test('missing head branch: checkout skipped, diff head null, branch unknown in comment', function() {
    var rec = prRecorder();
    var loaded = prLoad({
        record: rec,
        config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'dev' } },
        prDetails: { number: 42, html_url: 'https://example.com/pull/42', head: null, base: null, changed_files: 1 }
    });

    var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });

    assert.equal(result.success, true);
    assert.equal(result.branchName, null);
    assert.deepEqual(rec.gitOps[0], { fn: 'getPRDiff', baseBranch: 'dev', headBranch: null, workingDir: undefined });
    assert.ok(rec.gitOps.every(function(c) { return c.fn !== 'checkoutPRBranch'; }));
    assert.equal(rec.ghCalls[3].fn, 'detectFailedChecks');
    assert.equal(rec.ghCalls[3].headSha, null);
    var branchNotice = rec.comments.filter(function(c) { return c.tool === 'jira_post_comment'; })[0];
    var comment = branchNotice.args.comment;
    assert.contains(comment, '*Branch*: {code}unknown{code}');
});

test('tracker comment failure is non-fatal: review continues', function() {
    var loaded = prLoad({
        config: { repository: { owner: 'acme', repo: 'widget' } },
        trackerThrows: true
    });

    var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: {} });

    assert.equal(result.success, true);
});

test('parent-context enrichment failure is non-fatal', function() {
    var rec = prRecorder();
    var loaded = prLoad({
        record: rec,
        config: { repository: { owner: 'acme', repo: 'widget' } },
        parentError: new Error('confluence down')
    });

    var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: {} });

    assert.equal(result.success, true);
    assert.equal(rec.parentCalls.length, 1);
});

});

suite('preparePRForReview — extracted helpers', function() {

test('parsePrAnchor: pr-N key wins, then jobParams.prNumber, then jobParams.pr', function() {
    var m = prLoad({}).module;
    assert.equal(m.parsePrAnchor('pr-42', {}), 42);
    assert.equal(m.parsePrAnchor('TS-42', { prNumber: '7' }), 7);
    assert.equal(m.parsePrAnchor('TS-42', { pr: '8' }), 8);
    assert.equal(m.parsePrAnchor('pr-9', { prNumber: '7' }), 9);
    assert.equal(m.parsePrAnchor('TS-42', {}), null);
    assert.equal(m.parsePrAnchor('', {}), null);
    // Case-sensitive: an uppercase key is a real ticket, not a PR anchor.
    assert.equal(m.parsePrAnchor('PR-42', {}), null);
});

test('parseContext: splits input folder, derives prAnchor/noTicket, keeps params', function() {
    var m = prLoad({}).module;

    var ticketCtx = m.parseContext({ inputFolderPath: 'input/TS-42' });
    assert.equal(ticketCtx.inputFolder, 'input/TS-42');
    assert.equal(ticketCtx.ticketKey, 'TS-42');
    assert.equal(ticketCtx.prAnchor, null);
    assert.equal(ticketCtx.noTicket, false);
    // Without jobParams, jp falls back to params itself.
    assert.equal(ticketCtx.jp.inputFolderPath, 'input/TS-42');

    var prCtx = m.parseContext({ inputFolderPath: 'input/pr-12', jobParams: {} });
    assert.equal(prCtx.ticketKey, 'pr-12');
    assert.equal(prCtx.prAnchor, 12);
    assert.equal(prCtx.noTicket, true);
});

test('describeConfiguredRepository / configuredBaseBranch fallbacks', function() {
    var m = prLoad({}).module;
    assert.equal(m.describeConfiguredRepository({ repository: { owner: 'o', repo: 'r' } }), 'o/r');
    assert.equal(m.describeConfiguredRepository({ repository: { owner: 'o' } }), '(fallback to git remote)');
    assert.equal(m.describeConfiguredRepository({}), '(fallback to git remote)');
    assert.equal(m.configuredBaseBranch({ git: { baseBranch: 'dev' } }), 'dev');
    assert.equal(m.configuredBaseBranch({ git: {} }), '(not set)');
    assert.equal(m.configuredBaseBranch({}), '(not set)');
});

test('refLabel / extractHeadBranch / extractBaseBranch fallbacks', function() {
    var m = prLoad({}).module;
    assert.equal(m.refLabel({ ref: 'x' }), 'x');
    assert.equal(m.refLabel({}), '(missing)');
    assert.equal(m.refLabel(null), '(missing)');
    assert.equal(m.extractHeadBranch({ head: { ref: 'b' } }), 'b');
    assert.equal(m.extractHeadBranch({}), null);
    assert.equal(m.extractBaseBranch({ base: { ref: 'dev' } }, { git: { baseBranch: 'main' } }), 'dev');
    assert.equal(m.extractBaseBranch({}, { git: { baseBranch: 'main' } }), 'main');
});

test('buildSetupFailedComment / buildNoPrComment / buildDetailsFailureComment', function() {
    var m = prLoad({}).module;
    assert.equal(m.buildSetupFailedComment('TS-1', 'no repo'),
        'h3. ⚠️ PR Review Setup Failed\n\nno repo\n\n_Review cancelled — no PR to review._');
    var noPr = m.buildNoPrComment('TS-2');
    assert.contains(noPr, 'Could not find an open Pull Request associated with *TS-2*.');
    assert.contains(noPr, 'Please ensure:');
    assert.equal(m.buildDetailsFailureComment('TS-3', 42),
        'h3. ⚠️ PR Review Setup Failed\n\nCould not fetch details for PR #42.\n\n_Review cancelled._');
});

test('buildReviewStartedComment: clean and failing-check variants', function() {
    var m = prLoad({}).module;
    var prDetails = { number: 42, html_url: 'https://example.com/pull/42', changed_files: 3 };

    var clean = m.buildReviewStartedComment('TS-42', prDetails, 'ai/TS-42', []);
    assert.contains(clean, 'h3. 🔍 Automated PR Review Started');
    assert.notContains(clean, 'CI checks failing');

    var failing = m.buildReviewStartedComment('TS-42', prDetails, 'ai/TS-42',
        [{ name: 'lint' }, { name: 'unit' }]);
    assert.contains(failing, '*CI checks failing* — 2 check(s) did not pass');
    assert.contains(failing, '* {code}lint{code}');
    assert.contains(failing, '* {code}unit{code}');
});

test('postFailureComment: null comment posts nothing, tracker errors are swallowed', function() {
    var m = prLoad({}).module;
    var posted = [];
    m.postFailureComment({ noTicket: false, ticketKey: 'TS-1', tracker: { postComment: function(k, c) { posted.push([k, c]); } } }, null);
    assert.equal(posted.length, 0);

    m.postFailureComment({ noTicket: false, ticketKey: 'TS-1', tracker: { postComment: function(k, c) { posted.push([k, c]); } } }, 'text');
    assert.deepEqual(posted, [['TS-1', 'text']]);

    // Must not throw when the tracker itself fails.
    m.postFailureComment({ noTicket: false, ticketKey: 'TS-1', tracker: { postComment: function() { throw new Error('down'); } } }, 'text');
});

test('postSetupErrorComment: noTicket skips, tracker errors are swallowed', function() {
    var m = prLoad({}).module;
    var posted = [];
    m.postSetupErrorComment({ noTicket: true }, { inputFolderPath: 'input/pr-1' }, new Error('x'));
    assert.equal(posted.length, 0);

    m.postSetupErrorComment({ noTicket: false }, { inputFolderPath: 'input/TS-1' }, new Error('x'));
    assert.equal(posted.length, 0); // no tracker provided — swallowed, not thrown

    m.postSetupErrorComment(
        { noTicket: false, tracker: { postComment: function(k, c) { posted.push([k, c]); } } },
        { inputFolderPath: 'input/TS-1' }, new Error('x'));
    assert.equal(posted.length, 1);
    assert.equal(posted[0][0], 'TS-1');
    assert.equal(posted[0][1], 'h3. ❌ PR Review Setup Error\n\n{code}Error: x{code}');
});

test('buildSuccessResult shape', function() {
    var m = prLoad({}).module;
    assert.deepEqual(
        m.buildSuccessResult({ number: 7, html_url: 'u' }, 'br', { owner: 'o', repo: 'r' }),
        { success: true, prNumber: 7, prUrl: 'u', branchName: 'br', owner: 'o', repo: 'r' });
});

});

suite('preparePRForReview — gh-1351 reviewPolicy: hard validation + run-context stamp', function() {

    function gh1351PolicyLoad(opts) {
        return prLoad(Object.assign({
            config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' } },
            scm: { getPrComments: function() { return []; } }
        }, opts || {}));
    }

    test('malformed projectConfig.reviewPolicy fails the leg at setup with the validation message', function() {
        var rec = prRecorder();
        var loaded = gh1351PolicyLoad({
            record: rec,
            config: {
                repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' },
                reviewPolicy: { severities: { BOGUS: { round: 'rework', fix: 'mandatory' } } }
            }
        });
        var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });
        assert.equal(result, false, 'the leg fails before any PR context is assembled');
        var setupError = rec.comments.filter(function(c) {
            return String(c.args && c.args.comment).indexOf('PR Review Setup Error') !== -1;
        });
        assert.equal(setupError.length, 1, 'the setup error comment is posted');
        assert.contains(setupError[0].args.comment, 'BOGUS', 'the unknown tier is named');
        assert.equal(rec.gitOps.filter(function(g) { return g.fn === 'writePRContext'; }).length, 0,
            'no side effect runs — validation happens before context assembly');
    });

    test('a valid project policy is stamped into the run context as review_policy.md', function() {
        var rec = prRecorder();
        var loaded = gh1351PolicyLoad({
            record: rec,
            config: {
                repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' },
                reviewPolicy: { preset: 'relaxed' }
            }
        });
        var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });
        assert.ok(result.success, 'a valid policy never fails the leg');
        var writes = rec.gitOps.filter(function(g) { return g.fn === 'writeInputFile' && g.path === 'input/TS-42/review_policy.md'; });
        assert.equal(writes.length, 1, 'exactly one review_policy.md write');
        assert.contains(writes[0].content, 'relaxed');
        assert.contains(writes[0].content, '| Severity | Round | Fix | Gates approval |');
    });

    test('missing config stamps the built-in default silently', function() {
        var rec = prRecorder();
        var loaded = gh1351PolicyLoad({ record: rec });
        var result = loaded.module.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });
        assert.ok(result.success);
        var writes = rec.gitOps.filter(function(g) { return g.fn === 'writeInputFile' && g.path === 'input/TS-42/review_policy.md'; });
        assert.equal(writes.length, 1, 'the default policy is still stamped — every run context carries it');
        assert.contains(writes[0].content, 'default');
    });

});

suite('preparePRForReview — dryRun guard across all flag locations and error/skip paths (gh-1413)', function() {

    function dryRunLoad(opts) {
        return prLoad(Object.assign({
            config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' } },
            scm: { getPrComments: function() { return []; } }
        }, opts || {}));
    }

    test('honours params.dryRun, jobParams.dryRun, customParams.dryRun, and jobParams.customParams.dryRun: writes input context without checkout or tracker comments', function() {
        var shapes = [
            { inputFolderPath: 'input/TS-42', dryRun: true, jobParams: { customParams: { trackerProvider: 'jira' } } },
            { inputFolderPath: 'input/TS-42', jobParams: { dryRun: true, customParams: { trackerProvider: 'jira' } } },
            { inputFolderPath: 'input/TS-42', customParams: { dryRun: true, trackerProvider: 'jira' } },
            { inputFolderPath: 'input/TS-42', jobParams: { customParams: { dryRun: 'true', trackerProvider: 'jira' } } }
        ];
        shapes.forEach(function(params, idx) {
            var rec = prRecorder();
            var loaded = dryRunLoad({ record: rec });
            var result = loaded.module.action(params);
            assert.ok(result && result.success, 'shape #' + idx + ' succeeds');
            assert.equal(rec.comments.length, 0, 'shape #' + idx + ' posts zero tracker comments');
            assert.equal(rec.gitOps.filter(function(g) { return g.fn === 'checkoutPRBranch'; }).length, 0,
                'shape #' + idx + ' skips checkoutPRBranch');
            assert.equal(rec.gitOps.filter(function(g) { return g.fn === 'writePRContext'; }).length, 1,
                'shape #' + idx + ' still writes PR context');
        });
    });

    test('dryRun suppresses failure and error comments on missing PR and malformed reviewPolicy', function() {
        var recNoPr = prRecorder();
        var noPr = dryRunLoad({ record: recNoPr, findPRResult: null });
        assert.equal(noPr.module.action({
            inputFolderPath: 'input/TS-42',
            jobParams: { customParams: { dryRun: true, trackerProvider: 'jira' } }
        }), false);
        assert.equal(recNoPr.comments.length, 0, 'missing PR in dryRun posts no failure comment');

        var recBadPolicy = prRecorder();
        var badPolicy = dryRunLoad({
            record: recBadPolicy,
            config: {
                repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' },
                reviewPolicy: { severities: { BOGUS: { round: 'rework', fix: 'mandatory' } } }
            }
        });
        assert.equal(badPolicy.module.action({
            inputFolderPath: 'input/TS-42',
            jobParams: { customParams: { dryRun: true, trackerProvider: 'jira' } }
        }), false);
        assert.equal(recBadPolicy.comments.length, 0, 'policy validation failure in dryRun posts no setup error comment');
    });
});

// ═══════════════ gh-1471: the reviewer-pool round, IN-JOB ═══════════════

suite('preparePRForReview — gh-1471 reviewer-pool in-job round', function() {

    var ROUND_HEAD = 'bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222';

    function dispatcherSkillFiles(opts) {
        opts = opts || {};
        var map = {
            'instructions/review/security.json': JSON.stringify({
                name: 'security', lens: 'instructions/pr_review/security/lens.md',
                roleLine: 'Specialized Code Reviewer — security',
                mayRaise: ['BLOCKING', 'IMPORTANT', 'SUGGESTION', 'NIT'],
                filterWeight: 'normal', isFiltered: true, rounds: ['first', 'hunks'],
                triggerPaths: [], options: {}, model: null, isEnabled: true
            })
        };
        if (!opts.noBase) {
            // 'base' is the posting reviewer — the in-job runner never
            // dispatches it as a specialist.
            map['instructions/review/base.json'] = JSON.stringify({
                name: 'base', lens: 'instructions/pr_review/generalist/lens.md',
                roleLine: 'Senior Code Reviewer',
                mayRaise: ['BLOCKING', 'IMPORTANT', 'SUGGESTION', 'NIT'],
                filterWeight: 'normal', isFiltered: true, rounds: ['all'],
                triggerPaths: [], options: {}, model: null, isEnabled: true
            });
        }
        return map;
    }

    function dispatcherCtx(opts) {
        opts = opts || {};
        return {
            dryRun: opts.dryRun === true,
            params: opts.params || { ticket: { key: 'PROJ-1' }, inputFolderPath: 'input/PROJ-1' },
            jp: opts.jp || { machineAuthor: 'ai-teammate' },
            config: Object.assign({
                repository: { owner: 'acme', repo: 'widget' },
                machineAuthor: 'ai-teammate',
                workingDir: '/work'
            }, opts.config || {}),
            inputFolder: 'input/PROJ-1',
            ticketKey: 'PROJ-1',
            scm: {}
        };
    }

    function dispatcherPrDetails(opts) {
        return {
            number: 42,
            head: { ref: 'ai/PROJ-1', sha: (opts && opts.head) || ROUND_HEAD },
            base: { ref: 'main' }
        };
    }

    function dispatcherLoad(opts) {
        opts = opts || {};
        var rec = opts.record || prRecorder();
        rec.cliCalls = rec.cliCalls || [];
        var fileMap = Object.assign({}, opts.poolFileMap !== undefined ? opts.poolFileMap : dispatcherSkillFiles(opts));
        // The specialist candidates files (the child sessions' outputs): the
        // security file carries a valid same-head record unless the test
        // suppresses it.
        if (!opts.noCandidates) {
            fileMap['outputs/pr_review_candidates-security.json'] = JSON.stringify({
                reviewer: 'security', head: ROUND_HEAD,
                candidates: [{ severity: 'IMPORTANT', path: 'src/crypto.js', line: 3,
                    body: 'Hard-coded IV.', claim: 'Hard-coded IV.' }],
                count: 1, truncated: false, at: '2026-11-13T07:00:00Z'
            });
        }
        var loaded = prLoad({
            record: rec,
            config: opts.config,
            scm: opts.scm,
            poolFileMap: fileMap,
            poolListings: { 'instructions/review': Object.keys(fileMap).map(function(p) {
                return p.substring('instructions/review/'.length); }) },
            gitOps: {
                writeInputFile: function(path, content, label) {
                    rec.gitOps.push({ fn: 'writeInputFile', path: path, label: label });
                    return path;
                }
            },
            globals: {
                cli_execute_command: function(args) {
                    rec.cliCalls.push(args && args.command);
                    if (opts.cliThrowsFor && opts.cliThrowsFor(rec.cliCalls.length)) {
                        throw new Error('timeout -k 60 900 …');
                    }
                    return 'cli ok';
                }
            }
        });
        return { loaded: loaded, record: rec };
    }

    test('the in-job round executes the specialists (base never dispatches itself)', function() {
        var run = dispatcherLoad({});
        var outcome = run.loaded.module.reviewerPoolRoundSetup(dispatcherCtx(), dispatcherPrDetails(), []);

        assert.ok(outcome, 'the posting leg ran a round');
        assert.deepEqual(outcome.round.completed, ['security']);
        assert.deepEqual(outcome.round.unavailable, [], 'security completed on the round head');

        // ONE bounded child invocation, for the security lens only: the
        // posting reviewer never dispatches itself as a specialist.
        assert.equal(run.record.cliCalls.length, 1, 'one specialist session ran');
        var command = run.record.cliCalls[0];
        assert.ok(command.indexOf('bash agents/scripts/run-specialist-pool.sh 1800 900') !== -1, 'the invocation is wall-clock bounded via the gate-safe pool launcher');
        assert.ok(command.indexOf('agents/scripts/run-agent.sh') !== -1, 'the session runs through the wrapper (the agents/-mounted pack path)');
        assert.ok(command.indexOf('input/PROJ-1/pool_specialist-security.md') !== -1,
            'the prompt rides a prompt file in the input folder');

        // The prompt file was materialized through the ticket input folder.
        var promptWrite = run.record.gitOps.filter(function(g) {
            return g.fn === 'writeInputFile' && g.path.indexOf('pool_specialist-security.md') !== -1;
        })[0];
        assert.ok(promptWrite, 'the specialist prompt file was written');
    });

    test('the in-job round threads jp.cliCommands[0] as runAgentScript when running from an unpacked pack', function() {
        var run = dispatcherLoad({});
        var ctx = dispatcherCtx({ jp: { machineAuthor: 'ai-teammate', cliCommands: ['/cache/packs/pr_review/scripts/run-agent.sh'] } });
        var outcome = run.loaded.module.reviewerPoolRoundSetup(ctx, dispatcherPrDetails(), []);
        assert.ok(outcome);
        assert.equal(outcome.roundCtx.runAgentScript, '/cache/packs/pr_review/scripts/run-agent.sh');
        assert.ok(run.record.cliCalls[0].indexOf('bash /cache/packs/pr_review/scripts/run-specialist-pool.sh 1800 900 /cache/packs/pr_review/scripts/run-agent.sh input/PROJ-1/pool_specialist-security.md') !== -1,
            'rewritten pack cliCommands[0] is used for both the launcher and specialist wrapper');
    });

    test('poolResolveIoOf derives packPrefix from jp.cliCommands[0] in GraalJS (no __dirname) and falls back to __dirname', function() {
        var graalSetup = loadModule('js/common/reviewPoolLegSetup.js', makeRequire({
            './branchSetup.js': loadModule('js/common/branchSetup.js'),
            './reviewPool.js': prReviewPoolReal(),
            './reviewPoolInJob.js': prReviewPoolInJobReal()
        }), {});
        var graalIo = graalSetup.poolResolveIoOf({
            file_read: function(args) {
                if (args.path === '/cache/packs/pr_review-2.0.0/instructions/review/security.json') return '{"name":"security"}';
                throw new Error('not in workspace');
            },
            file_list: function(args) {
                if (args.path === '/cache/packs/pr_review-2.0.0/instructions/review') return ['security.json'];
                throw new Error('not in workspace');
            }
        }, { cliCommands: ['/cache/packs/pr_review-2.0.0/scripts/run-agent.sh'] });
        assert.equal(graalIo.readFile('instructions/review/security.json'), '{"name":"security"}');
        assert.deepEqual(graalIo.listFiles('instructions/review'), ['security.json']);
        var packSetup = loadModule('js/common/reviewPoolLegSetup.js', makeRequire({
            './branchSetup.js': loadModule('js/common/branchSetup.js'),
            './reviewPool.js': prReviewPoolReal(),
            './reviewPoolInJob.js': prReviewPoolInJobReal()
        }), { __dirname: '/cache/packs/pr_review-1.0.0/js/common' });
        var io = packSetup.poolResolveIoOf({
            file_read: function(args) {
                if (args.path === '/cache/packs/pr_review-1.0.0/instructions/review/security.json') return '{"name":"security"}';
                throw new Error('not in workspace');
            },
            file_list: function(args) {
                if (args.path === '/cache/packs/pr_review-1.0.0/instructions/review') return ['security.json'];
                throw new Error('not in workspace');
            }
        });
        assert.equal(io.readFile('instructions/review/security.json'), '{"name":"security"}');
        assert.deepEqual(io.listFiles('instructions/review'), ['security.json']);
        var emptyFallthrough = packSetup.poolResolveIoOf({
            file_read: function(args) {
                return args.path.indexOf('/cache/packs/') === 0 ? 'from-pack' : null;
            },
            file_list: function(args) {
                return args.path.indexOf('/cache/packs/') === 0 ? { entries: ['a.json'] } : [];
            }
        });
        assert.equal(emptyFallthrough.readFile('instructions/review/a.json'), 'from-pack');
        assert.deepEqual(emptyFallthrough.listFiles('instructions/review'), ['a.json']);
        var bothFail = packSetup.poolResolveIoOf({
            file_read: function() { throw new Error('boom'); },
            file_list: function() { throw new Error('boom'); }
        });
        assert.equal(bothFail.readFile('x'), null);
        assert.equal(bothFail.listFiles('x'), null);
    });

    test('poolResolveIoOf + entryNameOf resolve the dart dmtools ABSOLUTE file_list wire shape (gh-1406 polygon finding)', function() {
        // Live finding: the dart dmtools bridge lists ABSOLUTE entry paths
        // (dm.ai#635 parity). Before the reviewPool entryNameOf normalization
        // this shape silently loaded NOTHING (dir + '/' + '/abs/…' → null reads
        // → an empty pool → the in-job round skipped while the leg stayed green).
        var setup = loadModule('js/common/reviewPoolLegSetup.js', makeRequire({
            './branchSetup.js': loadModule('js/common/branchSetup.js'),
            './reviewPool.js': prReviewPoolReal(),
            './reviewPoolInJob.js': prReviewPoolInJobReal()
        }), {});
        var pool = prReviewPoolReal();
        var io = setup.poolResolveIoOf({
            file_read: function(args) {
                if (args.path === '/cache/packs/pr_review-2.0.0/instructions/review/security.json') {
                    return '{"name":"security","lens":"instructions/pr_review/security/lens.md"}';
                }
                throw new Error('not in workspace');
            },
            file_list: function(args) {
                if (args.path === '/cache/packs/pr_review-2.0.0/instructions/review') {
                    return { entries: ['/cache/packs/pr_review-2.0.0/instructions/review/security.json'] };
                }
                throw new Error('not in workspace');
            }
        }, { cliCommands: ['/cache/packs/pr_review-2.0.0/scripts/run-agent.sh'] });
        var entries = io.listFiles('instructions/review');
        assert.deepEqual(entries, ['/cache/packs/pr_review-2.0.0/instructions/review/security.json'],
            'listFiles passes the live wire entries through');
        // The consumer of the io (reviewPool) normalizes them via entryNameOf:
        var resolved = pool.resolvePool(io, {}, {});
        assert.deepEqual(resolved.factoryNames, ['security'],
            'absolute-path entries resolve through entryNameOf to the bare file name');
    });

    test('a specialist timeout degrades to unavailable (fail-open, non-fatal)', function() {
        var run = dispatcherLoad({ cliThrowsFor: function() { return true; } });
        var outcome = run.loaded.module.reviewerPoolRoundSetup(dispatcherCtx(), dispatcherPrDetails(), []);

        assert.ok(outcome, 'the setup still returns a round');
        assert.deepEqual(outcome.round.completed, []);
        assert.deepEqual(outcome.round.unavailable, ['security']);
    });

    test('a stale candidates file is unavailable (stale work never feeds a newer head)', function() {
        var run = dispatcherLoad({
            poolFileMap: Object.assign(dispatcherSkillFiles(), {
                'outputs/pr_review_candidates-security.json': JSON.stringify({
                    reviewer: 'security', head: 'aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111',
                    candidates: [], count: 0, truncated: false, at: '2026-11-13T07:00:00Z'
                })
            }),
            noCandidates: true
        });
        var outcome = run.loaded.module.reviewerPoolRoundSetup(dispatcherCtx(), dispatcherPrDetails(), []);

        assert.deepEqual(outcome.round.completed, []);
        assert.deepEqual(outcome.round.unavailable, ['security']);
    });

    test('an empty pool leaves the leg unchanged (the gh-1406 baseline)', function() {
        var run = dispatcherLoad({ poolFileMap: {}, noCandidates: true });
        var outcome = run.loaded.module.reviewerPoolRoundSetup(dispatcherCtx(), dispatcherPrDetails(), []);
        assert.equal(outcome, null, 'no pool → no round');
        assert.equal(run.record.cliCalls.length, 0, 'nothing dispatched without a pool');
    });

    test('dry runs skip the round entirely', function() {
        var run = dispatcherLoad({});
        var outcome = run.loaded.module.reviewerPoolRoundSetup(dispatcherCtx({ dryRun: true }), dispatcherPrDetails(), []);
        assert.equal(outcome, null);
        assert.equal(run.record.cliCalls.length, 0);
    });

    test('a pool CONFIG error fails the leg loudly (gh-1507 AC6 — fail-fast, never silent skip)', function() {
        var run = dispatcherLoad({});
        var ctx = dispatcherCtx();
        ctx.config.reviewPolicy = { reviewers: { legal: { isEnabled: true } } }; // 'legal' is not defined
        var threw = null;
        try {
            run.loaded.module.reviewerPoolRoundSetup(ctx, dispatcherPrDetails(), []);
        } catch (e) {
            threw = e;
        }
        assert.ok(threw, 'the unknown-reviewer config error must propagate — the leg fails at start');
        assert.ok(String(threw.message).indexOf('legal') !== -1,
            'the error names the unknown reviewer: ' + (threw && threw.message));
        assert.equal(run.record.cliCalls.length, 0, 'nothing dispatched on a misconfigured pool');
    });

    test('an unknown required-gate name fails the leg loudly too (a misspelled gate silently gates nothing)', function() {
        var run = dispatcherLoad({});
        var ctx = dispatcherCtx();
        ctx.config.reviewPolicy = { required: ['secuirty'] };
        var threw = null;
        try {
            run.loaded.module.reviewerPoolRoundSetup(ctx, dispatcherPrDetails(), []);
        } catch (e) {
            threw = e;
        }
        assert.ok(threw, 'the unresolved-gate config error must propagate');
        assert.ok(String(threw.message).indexOf('reviewPolicy.required') !== -1,
            'the error names the gate key: ' + (threw && threw.message));
        assert.equal(run.record.cliCalls.length, 0, 'nothing dispatched on a misconfigured gate');
    });
});

// ── gh-1540: the review leg's in-progress carrier (ai_reviewing) ─────────────
// The review phase had no "running" state carrier: arming rules could match
// and dispatch a second review leg while one was in flight (live PR #1536).
// The leg stamps ai_reviewing on the PR (+ the linked issue — the arm
// convention) at start; the post action removes it at verdict time. The
// stamp is non-fatal and dry-run-safe.

suite('preparePRForReview — gh-1540 review in-progress carrier', function() {

    function carrierLoad(opts) {
        opts = opts || {};
        var rec = opts.record || prRecorder();
        rec.scmLabels = [];
        var loaded = prLoad({
            record: rec,
            prDetails: opts.prDetails,
            config: { repository: { owner: 'acme', repo: 'widget' }, git: { baseBranch: 'main' } },
            scm: {
                addLabel: function(prId, label) {
                    rec.scmLabels.push({ prId: prId, label: label });
                    if (opts.scmLabelError) throw opts.scmLabelError;
                },
                removeLabel: function(prId, label) { rec.scmLabels.push({ prId: prId, label: label, removed: true }); }
            }
        });
        return { loaded: loaded.module, rec: rec };
    }

    test('ticket-anchored leg stamps ai_reviewing on the PR and the ticket', function() {
        var run = carrierLoad();
        var result = run.loaded.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });

        assert.equal(result.success, true, 'the leg proceeds after the stamp');
        assert.deepEqual(run.rec.scmLabels, [{ prId: 42, label: 'ai_reviewing' }],
            'the PR carries the in-progress carrier');
        var ticketLabels = run.rec.comments.filter(function(c) { return c.tool === 'jira_add_label'; });
        assert.deepEqual(ticketLabels.map(function(c) { return c.args.key; }), ['TS-42'],
            'the linked issue (the ticket) carries it too — the arm convention');
        assert.deepEqual(ticketLabels.map(function(c) { return c.args.label; }), ['ai_reviewing']);
    });

    test('PR-anchored leg resolves the linked issue from the branch (ai/gh-77)', function() {
        var run = carrierLoad({ prDetails: {
            number: 33, html_url: 'https://example.com/pull/33',
            head: { ref: 'ai/gh-77', sha: 'abc123def' }, base: { ref: 'main' }, changed_files: 3
        } });
        var result = run.loaded.action({ inputFolderPath: 'input/pr-33',
            jobParams: { customParams: { trackerProvider: 'jira' } } });

        assert.equal(result.success, true);
        assert.deepEqual(run.rec.scmLabels, [
            { prId: 33, label: 'ai_reviewing' },
            { prId: 77, label: 'ai_reviewing' }
        ], 'the PR and the branch-linked issue both carry the carrier');
        var ticketLabels = run.rec.comments.filter(function(c) { return c.tool === 'jira_add_label'; });
        assert.equal(ticketLabels.length, 0, 'PR-anchored runs have no ticket — the tracker side stays silent');
    });

    test('a PR without a gh-N branch stamps the PR only', function() {
        var run = carrierLoad();
        var result = run.loaded.action({ inputFolderPath: 'input/pr-33',
            jobParams: { customParams: { trackerProvider: 'jira' } } });

        assert.equal(result.success, true);
        assert.deepEqual(run.rec.scmLabels.map(function(l) { return l.prId; }), [33],
            'no resolvable linked issue — no second stamp');
    });

    test('a throwing label write is non-fatal', function() {
        var run = carrierLoad({ scmLabelError: new Error('label api down') });
        var result = run.loaded.action({ inputFolderPath: 'input/TS-42', jobParams: { customParams: { trackerProvider: 'jira' } } });

        assert.equal(result.success, true, 'a lost carrier degrades to the pre-gh-1540 behavior');
        assert.equal(run.rec.comments.filter(function(c) { return c.tool === 'jira_add_label'; }).length, 1,
            'the tracker-side stamp still lands');
    });

    test('dry run stamps nothing', function() {
        var run = carrierLoad();
        run.loaded.action({ inputFolderPath: 'input/TS-42',
            jobParams: { customParams: { trackerProvider: 'jira' }, dryRun: true } });

        assert.equal(run.rec.scmLabels.length, 0, 'no scm label writes in dry run');
        assert.equal(run.rec.comments.filter(function(c) { return c.tool === 'jira_add_label'; }).length, 0,
            'no tracker label writes in dry run');
    });
});
