/**
 * Unit tests for js/developTicketAndCreatePR.js failure recovery.
 */

// gh-1137: named pass-through stub for the toolchain-summary annotation. A
// per-callsite inline function(t){return t;} would sit uncovered inside the
// loader functions and lift their CRAP over the ratchet; the named helper is
// a separate coverage unit of complexity 1 (CRAP 2, far below the bar).
var stubToolchainLine = function (t) { return t; };

// gh-1301: shared outputFiles stub for loaders whose tests never take the
// ask-mode path. hasOutputFile mirrors readOutputFile's boolean contract so
// the needs-input pre-flight seams see "no needs-input.md" without growing
// per-callsite object literals (same CRAP rationale as stubToolchainLine).
function outputFilesStubFor(readOverride) {
    return {
        readOutputFile: readOverride || function () { return null; },
        hasOutputFile: function () { return false; }
    };
}

// Real tracker layer loaded WITH the same tool mocks as the script under test
// (loadModule mocks only shadow globals inside the module they are passed to).
function trackersWith(mocks) {
    return loadModule(
        'js/common/trackers.js',
        makeRequire({
            '../config.js': configModule,
            './ticketKeyShapes.js': loadModule('js/common/ticketKeyShapes.js')
        }),
        mocks || {}
    );
}

// gh-1250: the shared trackerSlot module loaded against the same trackers
// layer as the script under test (mirrors the production require chain:
// developTicketAndCreatePR.js -> common/trackerSlot.js -> common/trackers.js).
function trackerSlotWith(mocks) {
    return loadModule(
        'js/common/trackerSlot.js',
        makeRequire({ './trackers.js': trackersWith(mocks) }),
        mocks || {}
    );
}

// Declared once at module scope — every loader below references it in its
// makeRequire() map, so it must exist before any of them run.
var commentMarkupModule = loadModule('js/common/commentMarkup.js',
    makeRequire({ './ticketKeyShapes.js': loadModule('js/common/ticketKeyShapes.js') }));
var gitStagingModule = loadModule('js/common/gitStaging.js');
// gh-1087: real quota circuit-breaker (pure module — no requires of its own).
var quotaBreakerModule = loadModule('js/common/quotaCircuitBreaker.js');

// gh-1503: the adaptive decision module — one real instance shared by every
// developTicketAndCreatePR loader map in this file (the adaptive module requires
// only the developmentMode knob; its file IO comes through globals).
var developmentModeShared = loadModule('js/common/developmentMode.js');
var developmentModeAdaptiveShared = loadModule('js/common/developmentModeAdaptive.js',
    makeRequire({ './developmentMode.js': developmentModeShared }));
// gh-1511: the close-out module — one real instance shared by every
// developTicketAndCreatePR loader map in this file (real removePlanSnapshot,
// git mocked per test).
var developmentModePlanShared = loadModule('js/common/developmentModePlan.js',
    makeRequire({ './developmentMode.js': developmentModeShared }));


// gh-1190: shared feedbackLoop stub builder — a named helper so the override
// merge adds no cyclomatic complexity to the loaders themselves (the CRAP
// ratchet never lets an existing function's score grow).
function feedbackLoopStubWith(overrides) {
    return Object.assign({
        runQualityGates: function () { return { success: true }; },
        runPolicyGates: function () { return { success: true }; },
        runPostPublishGates: function () { return { success: true }; },
        resumeAgent: function () { return { attempted: false }; },
        resumeOnceForMissingResponse: function () { return { attempted: false }; }
    }, overrides || {});
}

function loadDevelopTicketAndCreatePR(mocks, feedbackLoopOverrides) {
    return (function (_m) { return loadModule('js/developTicketAndCreatePR.js', makeRequire(Object.assign({}, {
            './common/toolchainSummary.js': { withToolchainLine: stubToolchainLine },
            './common/jiraHelpers.js': { extractTicketKey: function (key) { return key; } },
            './common/pullRequest.js': { cleanCommandOutput: function (output) { return (output || '').trim(); } },
            './common/submodules.js': {},
            './common/feedbackLoop.js': feedbackLoopStubWith(feedbackLoopOverrides),
            './common/autoStart.js': { triggerSmIfIdle: function () { } },
            './common/outputFiles.js': outputFilesStubFor(),
            './common/needsInput.js': loadModule('js/common/needsInput.js'),
            // gh-1435: the dev leg now requires the developmentMode resolver — real module,
            // same loadModule pattern as needsInput above.
            './common/developmentMode.js': loadModule('js/common/developmentMode.js'),
            './common/developmentModeAdaptive.js': developmentModeAdaptiveShared,
            './common/developmentModePlan.js': developmentModePlanShared,
            './cacheToReleases.js': {},
            './common/gitStaging.js': gitStagingModule,
            './common/quotaCircuitBreaker.js': quotaBreakerModule,
            './configLoader.js': configLoaderModule,
            './config.js': configModule,
            './common/tokenUsageComment.js': _m.tokenUsageCommentStub || { postTokenUsageComments: function () { }, postTokenUsageSafely: function () { }, customParamsOf: function (p) { return (p && p.customParams) || {}; } }
            ,
            './common/commentMarkup.js': commentMarkupModule,
            './common/interLegGitDelta.js': _m.interLegGitDeltaStub || {
                recordFinalizedHead: function () { return { recorded: true }; }
            },
        }, { './common/trackers.js': trackersWith(_m), './common/trackerSlot.js': trackerSlotWith(_m) })), _m); })(Object.assign({
            cli_execute_command: function () { return ''; },
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_remove_label: function () { }
        }, mocks || {}));
}

// Loads developTicketAndCreatePR.js with the REAL common/pullRequest.js and
// common/submodules.js helpers (instead of the bare stubs above) so tests can
// drive performGitOperations() all the way to its "No changes were made" path,
// which the bare stubs can't reach (they lack readStagedDiffStat/buildOriginFetchCommand).
function loadDevelopTicketAndCreatePRWithRealGitHelpers(mocks, feedbackLoopOverrides) {
    var realPrHelper = loadModule('js/common/pullRequest.js', makeRequire({
        './common/commentMarkup.js': commentMarkupModule,
        './mergeState.js': loadModule('js/common/mergeState.js'),
    }), {});
    return (function (_m) { return loadModule('js/developTicketAndCreatePR.js', makeRequire(Object.assign({}, {
            './common/toolchainSummary.js': { withToolchainLine: stubToolchainLine },
            './common/jiraHelpers.js': { extractTicketKey: function (key) { return key; } },
            './common/pullRequest.js': realPrHelper,
            './common/submodules.js': { pushManagedSubmodules: function () { } },
            './common/feedbackLoop.js': feedbackLoopStubWith(feedbackLoopOverrides),
            './common/autoStart.js': { triggerSmIfIdle: function () { } },
            './common/outputFiles.js': outputFilesStubFor(),
            './common/needsInput.js': loadModule('js/common/needsInput.js'),
            // gh-1435: the dev leg now requires the developmentMode resolver — real module,
            // same loadModule pattern as needsInput above.
            './common/developmentMode.js': loadModule('js/common/developmentMode.js'),
            './common/developmentModeAdaptive.js': developmentModeAdaptiveShared,
            './common/developmentModePlan.js': developmentModePlanShared,
            './cacheToReleases.js': {},
            './common/gitStaging.js': gitStagingModule,
            './common/quotaCircuitBreaker.js': quotaBreakerModule,
            './configLoader.js': configLoaderModule,
            './config.js': configModule,
            './common/tokenUsageComment.js': { postTokenUsageComments: function () { } }
            ,
            './common/commentMarkup.js': commentMarkupModule,
        }, { './common/trackers.js': trackersWith(_m), './common/trackerSlot.js': trackerSlotWith(_m) })), _m); })(Object.assign({
            cli_execute_command: function () { return ''; },
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_remove_label: function () { }
        }, mocks || {}));
}

// Common git-command mock shared by the two tests below: simulates a ticket
// branch with no staged/committed/pushed changes at all — i.e. the CLI agent
// never actually ran (which is exactly what happens when the AI CLI binary is
// missing from the runner, exit code 127).
function noChangesGitCommandMock(ticketKey, branchName) {
    return function (args) {
        var command = args.command;
        if (command.indexOf('gh pr list --head ' + branchName) === 0) return '';
        if (command === 'git branch --show-current') return branchName;
        if (command === 'git diff --cached --stat') return '';
        if (command.indexOf('git rev-list --count') === 0) return '0';
        return '';
    };
}

suite('developTicketAndCreatePR > failure recovery', function () {

    test('resets ticket and removes retry-blocking labels when git configuration fails', function () {
        var movedTo = [];
        var removedLabels = [];
        var comments = [];
        var commands = [];
        var mod = loadDevelopTicketAndCreatePR({
            cli_execute_command: function (args) {
                commands.push(args.command);
                if (args.command.indexOf('gh pr list --head ai/TS-1') === 0) return '';
                if (args.command === 'git config user.name "AI Teammate"') throw new Error('git config failed');
                return '';
            },
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); },
            jira_remove_label: function (args) { removedLabels.push(args.label); }
        });

        var result = mod.action({
            ticket: {
                key: 'TS-1',
                fields: { summary: 'Recover dev failure', description: '', labels: [] }
            },
            metadata: { contextId: 'sm_bug_development' },
            customParams: {
                removeLabel: 'sm_bug_development_triggered',
                removeLabels: ['extra_retry_lock']
            }
        });

        assert.equal(result.success, true);
        assert.equal(result.path, 'development-reset-for-retry');
        assert.deepEqual(movedTo, ['Ready For Development']);
        assert.deepEqual(
            removedLabels,
            ['sm_bug_development_triggered', 'extra_retry_lock', 'sm_bug_development_wip']
        );
        assert.equal(comments.length, 1);
        assert.contains(comments[0].comment, 'Git Configuration');
        assert.ok(commands.length > 0, 'expected git/gh commands to run');
    });

    test('still resets ticket and posts an honest error comment when feedbackLoop.resumeAgent itself throws (e.g. blocked by CLI_ALLOWED_COMMANDS)', function () {
        var movedTo = [];
        var comments = [];
        var mod = loadDevelopTicketAndCreatePR(
            {
                cli_execute_command: function (args) {
                    if (args.command.indexOf('gh pr list --head ai/TS-2') === 0) return '';
                    if (args.command === 'git branch --show-current') {
                        // Simulate an unrelated, unexpected failure reaching the outer catch —
                        // e.g. a transient git/filesystem error mid-workflow.
                        throw new Error('simulated unexpected git failure');
                    }
                    return '';
                },
                jira_post_comment: function (args) { comments.push(args); },
                jira_move_to_status: function (args) { movedTo.push(args.statusName); },
                jira_remove_label: function () { }
            },
            {
                // Simulate the real-world bug: the feedback loop's own self-invocation
                // (mkdir/bash/run-agent.sh --continue) gets blocked by a
                // misconfigured CLI_ALLOWED_COMMANDS whitelist and throws instead of
                // returning { attempted: false }.
                resumeAgent: function () { throw new Error('Security violation: Command not whitelisted: bash'); }
            }
        );

        var result = mod.action({
            ticket: {
                key: 'TS-2',
                fields: { summary: 'Recover from broken feedback-loop retry', description: '', labels: [] }
            },
            metadata: { contextId: 'story_development' },
            customParams: {}
        });

        // The bug this guards against: an uncaught throw from resumeAgent used to skip
        // resetDevelopmentForRetry() entirely, leaving the ticket silently stuck in
        // "In Development" with no comment at all, while the outer job still reported success.
        assert.equal(result.success, true);
        assert.equal(result.path, 'development-reset-for-retry');
        assert.deepEqual(movedTo, ['Ready For Development']);
        assert.equal(comments.length, 1);
        assert.contains(comments[0].comment, 'Development Workflow Error');
    });

    test('fails the job explicitly (throws) instead of resetting for retry when the AI CLI binary is missing from the runner (exit code 127)', function () {
        var movedTo = [];
        var removedLabels = [];
        var comments = [];
        // Mirrors the real dmtools "response" text observed when run-agent.sh can't
        // find the configured provider's CLI binary (e.g. cursor-agent not installed).
        var fatalResponse = 'CLI command executed but did not produce output file:\n' +
            'CLI Command: ./agents/scripts/run-agent.sh "prompt"\n' +
            "Error: Failed to execute CLI command './agents/scripts/run-agent.sh \"prompt\"': " +
            'Command failed (exit code 127): ./agents/scripts/run-agent.sh "prompt"\n' +
            'Output:\nAI Agent Provider: cursor\nError: cursor-agent not found in PATH\n';

        var mod = loadDevelopTicketAndCreatePRWithRealGitHelpers({
            cli_execute_command: noChangesGitCommandMock('TS-3', 'ai/TS-3'),
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); },
            jira_remove_label: function (args) { removedLabels.push(args.label); }
        });

        assert.throws(function () {
            mod.action({
                ticket: { key: 'TS-3', fields: { summary: 'Broken CLI', description: '', labels: [] } },
                metadata: { contextId: 'story_development' },
                customParams: {},
                response: fatalResponse
            });
        }, 'expected action() to throw so the CI job fails explicitly instead of silently continuing');

        assert.equal(movedTo.length, 0, 'ticket must not be silently reset to Ready For Development');
        assert.equal(removedLabels.length, 0, 'retry-blocking labels must not be removed on a fatal environment error');
        assert.equal(comments.length, 1);
        assert.contains(comments[0].comment, 'AI CLI Environment Failure');
    });

    test('gh-742: ordinary interrupted response (no fatal environment signature) still resets the ticket but now FAILS the leg (thrown, marked)', function () {
        // Live dmtools-dart gh-350 (run 37316571468, 2026-10-05): the
        // interrupted-reset path returned { success: true } — a green no-PR
        // leg the wrapper read as "dev done", so agent:review was armed on
        // an issue with no PR and no retry ever fired. The reset must stay
        // (comment + Ready For Development), but the run must go RED.
        var movedTo = [];
        var comments = [];
        var mod = loadDevelopTicketAndCreatePRWithRealGitHelpers({
            cli_execute_command: noChangesGitCommandMock('TS-4', 'ai/TS-4'),
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); }
        });

        var caught = null;
        try {
            mod.action({
                ticket: { key: 'TS-4', fields: { summary: 'Rate limited', description: '', labels: [] } },
                metadata: { contextId: 'story_development' },
                customParams: {},
                response: 'Agent hit a rate limit and stopped mid-analysis.'
            });
        } catch (e) {
            caught = e;
        }

        assert.ok(caught, 'an interrupted leg must fail the run (throw), not return plain success');
        assert.ok(caught && caught.interruptedReset === true,
            'thrown error carries the interruptedReset marker (outer catch rethrows it)');
        assert.deepEqual(movedTo, ['Ready For Development'],
            'ticket is still reset for retry before the leg fails');
        assert.equal(comments.length, 1);
        assert.contains(comments[0].comment, 'Development Interrupted');
    });

    test('gh-1087 UT-2/AC2: 403 weekly-limit quota failure parks the lane — label + comment, NO Ready For Development reset, run fails with the quotaPark marker', function () {
        // Live fa gh-1697 (run 39210285663): z.ai glm-5.3-flash answered
        // 403 "weekly (7-day) usage limit", the provider chain exhausted,
        // and the gh-742 reset re-dispatched the same leg into the same
        // wall on the next tick. The quota class must PARK instead:
        // park label + reason comment, no status reset, dead-letter run.
        var movedTo = [];
        var removedLabels = [];
        var addedLabels = [];
        var comments = [];
        var mod = loadDevelopTicketAndCreatePRWithRealGitHelpers({
            cli_execute_command: noChangesGitCommandMock('TS-6', 'ai/TS-6'),
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); },
            jira_remove_label: function (args) { removedLabels.push(args.label); },
            jira_add_label: function (args) { addedLabels.push(args.label); }
        });

        var caught = null;
        try {
            mod.action({
                ticket: { key: 'TS-6', fields: { summary: 'Quota wall', description: '', labels: [] } },
                metadata: { contextId: 'story_development' },
                customParams: {},
                response: '',
                currentCliErrorMessage: 'z.ai glm-5.3-flash answered 403 "weekly (7-day) usage limit" (9 retries); Provider chain exhausted: 2 of 2'
            });
        } catch (e) {
            caught = e;
        }

        assert.ok(caught, 'a parked leg must fail the run (throw), not return plain success');
        assert.ok(caught && caught.quotaPark === true,
            'thrown error carries the quotaPark marker (outer catch rethrows it)');
        assert.deepEqual(movedTo, [],
            'quota park must NOT reset the ticket to Ready For Development (AC2)');
        assert.deepEqual(addedLabels, ['provider_quota'],
            'park label added to the ticket (AC2)');
        assert.equal(comments.length, 1);
        assert.contains(comments[0].comment, 'Provider Quota Exhausted');
        assert.contains(comments[0].comment, 'z.ai');
        assert.contains(comments[0].comment, 'weekly (7-day)');
        assert.contains(comments[0].comment, 'provider_quota');
        assert.ok(removedLabels.indexOf('story_development_wip') !== -1,
            'WIP label still cleaned up so a later un-park can re-dispatch');
    });

    test('gh-1087 AC4/REG-1: transient 429 interruption still takes the classic gh-742 reset (classifier must not park)', function () {
        var movedTo = [];
        var addedLabels = [];
        var comments = [];
        var mod = loadDevelopTicketAndCreatePRWithRealGitHelpers({
            cli_execute_command: noChangesGitCommandMock('TS-7', 'ai/TS-7'),
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); },
            jira_add_label: function (args) { addedLabels.push(args.label); }
        });

        var caught = null;
        try {
            mod.action({
                ticket: { key: 'TS-7', fields: { summary: 'Rate blip', description: '', labels: [] } },
                metadata: { contextId: 'story_development' },
                customParams: {},
                response: '',
                currentCliErrorMessage: 'HTTP 429: rate limit exceeded, retry in 30s'
            });
        } catch (e) {
            caught = e;
        }

        assert.ok(caught && caught.interruptedReset === true,
            'transient interruption keeps the gh-742 interruptedReset contract');
        assert.deepEqual(movedTo, ['Ready For Development'],
            'transient interruption is still reset for retry');
        assert.deepEqual(addedLabels, [],
            'no park label on a transient failure');
        assert.equal(comments.length, 1);
        assert.contains(comments[0].comment, 'Development Interrupted');
    });

    test('fails the job explicitly (throws) when currentCliHasFatalError is set, even though the response text matches no known fatal-error signature (e.g. a provider HTTP 5xx)', function () {
        var movedTo = [];
        var removedLabels = [];
        var comments = [];

        var mod = loadDevelopTicketAndCreatePRWithRealGitHelpers({
            cli_execute_command: noChangesGitCommandMock('TS-5', 'ai/TS-5'),
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); },
            jira_remove_label: function (args) { removedLabels.push(args.label); }
        });

        assert.throws(function () {
            mod.action({
                ticket: { key: 'TS-5', fields: { summary: 'Provider outage', description: '', labels: [] } },
                metadata: { contextId: 'story_development' },
                customParams: {},
                // Same ordinary-looking text as the "interrupted" test above — matches NONE of
                // the exit-code-127/PATH/unknown-provider regexes — but Teammate's own
                // authoritative signal says the CLI call actually failed fatally (e.g. a DIAL/
                // provider HTTP 502). Proves the flag alone drives the fatal path, not text-sniffing.
                response: 'Agent hit a rate limit and stopped mid-analysis.',
                currentCliHasFatalError: true,
                currentCliErrorMessage: '502: Failed to connect to upstream server'
            });
        }, 'expected action() to throw so the CI job fails explicitly instead of silently resetting for retry');

        assert.equal(movedTo.length, 0, 'ticket must not be silently reset to Ready For Development');
        assert.equal(removedLabels.length, 0, 'retry-blocking labels must not be removed on a fatal CLI/provider error');
        assert.equal(comments.length, 1);
        assert.contains(comments[0].comment, 'AI CLI Environment Failure');
        assert.contains(comments[0].comment, '502: Failed to connect to upstream server');
    });

});

suite('developTicketAndCreatePR > staging hygiene (factory kit)', function () {
    var realLoadProjectConfig = configLoaderModule.loadProjectConfig;

    test('git add excludes the factory-kit nested repo — a gitlink without a commit must not kill staging (gh-1000)', function () {
        // Live 2026-10-03 (fa gh-1000): the factory workflow materializes a
        // NESTED git repo at $GITHUB_WORKSPACE/factory-kit; the PR
        // post-action's `git add .` tried to stage that gitlink and died
        // with exit 128 ("'factory-kit/' does not have a commit checked
        // out") AFTER a fully green dev leg — no PR, ticket rolled back.
        // The staging pathspec must exclude factory-kit like it excludes
        // copilot-sessions.
        var staging = null;
        var commands = [];
        var base = noChangesGitCommandMock('TS-9', 'ai/TS-9');
        // This repo's test .dmtools/config.js carries no git section; the
        // production one always does. Wrap the real loader to guarantee the
        // git defaults the staging path reads (resolvePRTargetBranch).
        var loaderWithGitDefaults = Object.assign({}, configLoaderModule, {
            loadProjectConfig: function (p) {
                var c = realLoadProjectConfig(p) || {};
                if (!c.git) c.git = { baseBranch: 'main' };
                return c;
            }
        });
        var mod = (function (_m) { return loadModule('js/developTicketAndCreatePR.js', makeRequire(Object.assign({}, {
                './common/toolchainSummary.js': { withToolchainLine: stubToolchainLine },
                './common/jiraHelpers.js': { extractTicketKey: function (key) { return key; } },
                './common/pullRequest.js': { cleanCommandOutput: function (output) { return (output || '').trim(); } },
                './common/submodules.js': { pushManagedSubmodules: function () {} },
                './common/feedbackLoop.js': {
                    runQualityGates: function () { return { success: true }; },
                    runPolicyGates: function () { return { success: true }; },
                    runPostPublishGates: function () { return { success: true }; },
                    resumeAgent: function () { return { attempted: false }; },
                    resumeOnceForMissingResponse: function () { return { attempted: false }; }
                },
                './common/autoStart.js': { triggerSmIfIdle: function () { } },
                './common/outputFiles.js': outputFilesStubFor(),
                './common/needsInput.js': loadModule('js/common/needsInput.js'),
                // gh-1435: the dev leg now requires the developmentMode resolver — real module,
                // same loadModule pattern as needsInput above.
                './common/developmentMode.js': loadModule('js/common/developmentMode.js'),
            './common/developmentModeAdaptive.js': developmentModeAdaptiveShared,
            './common/developmentModePlan.js': developmentModePlanShared,
                './cacheToReleases.js': {},
                './common/gitStaging.js': gitStagingModule,
                './common/quotaCircuitBreaker.js': quotaBreakerModule,
                './configLoader.js': loaderWithGitDefaults,
                './config.js': configModule,
                './common/tokenUsageComment.js': { postTokenUsageComments: function () { } },
                './common/commentMarkup.js': commentMarkupModule
            }, { './common/trackers.js': trackersWith(_m), './common/trackerSlot.js': trackerSlotWith(_m) })), _m); })({
                cli_execute_command: function (args) {
                    commands.push(args.command);
                    if (args.command.indexOf('git check-ignore') === 0) {
                        // gh-683 probe: not-ignored repo → keep exclusions
                        throw new Error('Command execution failed (exit code 1)');
                    }
                    if (args.command.indexOf('git add . --') === 0) {
                        staging = args.command;
                        throw new Error('staging probe reached');
                    }
                    return base(args);
                },
                jira_post_comment: function () {},
                jira_move_to_status: function () {},
                jira_remove_label: function () {}
            });

        // gh-683: the staging failure now fails the whole leg (thrown
        // gitOperationsFailure) instead of returning success-with-comment.
        assert.throws(function () {
            mod.action({
                ticket: { key: 'TS-9', fields: { summary: 'staging hygiene', description: '', labels: [] } },
                metadata: { contextId: 'sm_story_development' },
                customParams: {}
            });
        }, 'a Git-Operations failure must fail the leg, not return success');

        assert.ok(staging, 'staging command executed — commands seen: ' + JSON.stringify(commands));
        assert.ok(staging.indexOf(':!factory-kit') !== -1,
            'staging excludes factory-kit gitlink — found: ' + staging);
        assert.ok(staging.indexOf(':!.dmtools/copilot-sessions') !== -1,
            'copilot-sessions exclusion preserved');
    });

    test('gh-683: a repo that IGNORES the runtime paths stages without naming them — git add guard cannot fire', function () {
        // Live fa run 37153405587 (fa gh-1206, 2026-10-03): the dev leg's
        // `git add . -- ":!.dmtools/credential-helper.log" ...` died with
        // exit 1 — "The following paths are ignored by one of your
        // .gitignore files ... hint: Use -f if you really want to add
        // them" — AFTER a fully green development run: no PR, ticket
        // rolled back, leg marked SUCCESS. git add runs its
        // ignored-pathspec guard on `:!` EXCLUSION pathspecs too. In a
        // repo whose .gitignore covers the artifacts, the check-ignore
        // probe drops every runtime exclusion (gitignore alone keeps
        // `git add .` away); only factory-kit (never ignored) remains.
        var staging = null;
        var base = noChangesGitCommandMock('TS-11', 'ai/TS-11');
        var realLoadProjectConfig = configLoaderModule.loadProjectConfig;
        var loaderWithGitDefaults = Object.assign({}, configLoaderModule, {
            loadProjectConfig: function (p) {
                var c = realLoadProjectConfig(p) || {};
                if (!c.git) c.git = { baseBranch: 'main' };
                return c;
            }
        });
        var mod = (function (_m) { return loadModule('js/developTicketAndCreatePR.js', makeRequire(Object.assign({}, {
                './common/toolchainSummary.js': { withToolchainLine: stubToolchainLine },
                './common/jiraHelpers.js': { extractTicketKey: function (key) { return key; } },
                './common/pullRequest.js': { cleanCommandOutput: function (output) { return (output || '').trim(); } },
                './common/submodules.js': { pushManagedSubmodules: function () {} },
                './common/feedbackLoop.js': {
                    runQualityGates: function () { return { success: true }; },
                    runPolicyGates: function () { return { success: true }; },
                    runPostPublishGates: function () { return { success: true }; },
                    resumeAgent: function () { return { attempted: false }; },
                    resumeOnceForMissingResponse: function () { return { attempted: false }; }
                },
                './common/autoStart.js': { triggerSmIfIdle: function () { } },
                './common/outputFiles.js': outputFilesStubFor(),
                './common/needsInput.js': loadModule('js/common/needsInput.js'),
                // gh-1435: the dev leg now requires the developmentMode resolver — real module,
                // same loadModule pattern as needsInput above.
                './common/developmentMode.js': loadModule('js/common/developmentMode.js'),
            './common/developmentModeAdaptive.js': developmentModeAdaptiveShared,
            './common/developmentModePlan.js': developmentModePlanShared,
                './cacheToReleases.js': {},
                './common/gitStaging.js': gitStagingModule,
                './common/quotaCircuitBreaker.js': quotaBreakerModule,
                './configLoader.js': loaderWithGitDefaults,
                './config.js': configModule,
                './common/tokenUsageComment.js': { postTokenUsageComments: function () { } },
                './common/commentMarkup.js': commentMarkupModule
            }, { './common/trackers.js': trackersWith(_m), './common/trackerSlot.js': trackerSlotWith(_m) })), _m); })({
                cli_execute_command: function (args) {
                    if (args.command.indexOf('git add . --') === 0) {
                        staging = args.command;
                        throw new Error('staging probe reached');
                    }
                    if (args.command.indexOf('git check-ignore') === 0 &&
                        args.command.indexOf('factory-kit') !== -1) {
                        // the nested machine-infra repo is NOT gitignored
                        throw new Error('Command execution failed (exit code 1)');
                    }
                    return base(args); // check-ignore returns '' → ignored → exclusion dropped
                },
                jira_post_comment: function () {},
                jira_move_to_status: function () {},
                jira_remove_label: function () {}
            });

        assert.throws(function () {
            mod.action({
                ticket: { key: 'TS-11', fields: { summary: 'staging hygiene', description: '', labels: [] } },
                metadata: { contextId: 'sm_story_development' },
                customParams: {}
            });
        }, 'staging probe short-circuits into the Git-Operations failure leg-throw');

        assert.ok(staging, 'staging command executed');
        assert.ok(staging.indexOf(':!factory-kit') !== -1,
            'factory-kit exclusion stays (a nested repo is never gitignored)');
        assert.ok(staging.indexOf(':!.dmtools/') === -1,
            'no runtime path named in the pathspec — found: ' + staging);
        assert.ok(staging.indexOf(':!.dmtools-session-output.log') === -1,
            'no runtime path named in the pathspec — found: ' + staging);
    });

    test('git add never stages machine-local .dmtools runtime logs (gh-628)', function () {
        // Live 2026-10-03 (ai/gh-628): .dmtools/credential-helper.log — the
        // credential helper's serving trace — was swept into three commits
        // on the ticket branch by broad `git add` staging. The runtime logs
        // live next to COMMITTED files (config.js, runners/), so the
        // post-action's staging pathspec must exclude them explicitly, the
        // same way it excludes copilot-sessions; the rm cleanup untracks
        // already-poisoned branches.
        var staging = null;
        var cleanup = null;
        var base = noChangesGitCommandMock('TS-9', 'ai/TS-9');
        var realLoadProjectConfig = configLoaderModule.loadProjectConfig;
        // Same loader wrapper as the factory-kit test: guarantee the git
        // defaults the staging path (resolvePRTargetBranch) reads.
        var loaderWithGitDefaults = Object.assign({}, configLoaderModule, {
            loadProjectConfig: function (p) {
                var c = realLoadProjectConfig(p) || {};
                if (!c.git) c.git = { baseBranch: 'main' };
                return c;
            }
        });
        var mod = (function (_m) { return loadModule('js/developTicketAndCreatePR.js', makeRequire(Object.assign({}, {
                './common/toolchainSummary.js': { withToolchainLine: stubToolchainLine },
                './common/jiraHelpers.js': { extractTicketKey: function (key) { return key; } },
                './common/pullRequest.js': { cleanCommandOutput: function (output) { return (output || '').trim(); } },
                './common/submodules.js': { pushManagedSubmodules: function () {} },
                './common/feedbackLoop.js': {
                    runQualityGates: function () { return { success: true }; },
                    runPolicyGates: function () { return { success: true }; },
                    runPostPublishGates: function () { return { success: true }; },
                    resumeAgent: function () { return { attempted: false }; },
                    resumeOnceForMissingResponse: function () { return { attempted: false }; }
                },
                './common/autoStart.js': { triggerSmIfIdle: function () { } },
                './common/outputFiles.js': outputFilesStubFor(),
                './common/needsInput.js': loadModule('js/common/needsInput.js'),
                // gh-1435: the dev leg now requires the developmentMode resolver — real module,
                // same loadModule pattern as needsInput above.
                './common/developmentMode.js': loadModule('js/common/developmentMode.js'),
            './common/developmentModeAdaptive.js': developmentModeAdaptiveShared,
            './common/developmentModePlan.js': developmentModePlanShared,
                './cacheToReleases.js': {},
                './common/gitStaging.js': gitStagingModule,
                './common/quotaCircuitBreaker.js': quotaBreakerModule,
                './configLoader.js': loaderWithGitDefaults,
                './config.js': configModule,
                './common/tokenUsageComment.js': { postTokenUsageComments: function () { } },
                './common/commentMarkup.js': commentMarkupModule
            }, { './common/trackers.js': trackersWith(_m), './common/trackerSlot.js': trackerSlotWith(_m) })), _m); })({
                cli_execute_command: function (args) {
                    if (args.command.indexOf('git ls-files -- ') === 0) {
                        cleanup = args.command;
                        return '';
                    }
                    if (args.command.indexOf('git check-ignore') === 0) {
                        // gh-683 probe: not-ignored repo → keep exclusions
                        throw new Error('Command execution failed (exit code 1)');
                    }
                    if (args.command.indexOf('git add . --') === 0) {
                        staging = args.command;
                        throw new Error('staging probe reached');
                    }
                    return base(args);
                },
                jira_post_comment: function () {},
                jira_move_to_status: function () {},
                jira_remove_label: function () {}
            });

        // gh-683: the staging failure now fails the whole leg (thrown
        // gitOperationsFailure) instead of returning success-with-comment.
        assert.throws(function () {
            mod.action({
                ticket: { key: 'TS-9', fields: { summary: 'staging hygiene', description: '', labels: [] } },
                metadata: { contextId: 'sm_story_development' },
                customParams: {}
            });
        }, 'a Git-Operations failure must fail the leg, not return success');

        assert.ok(staging, 'staging command executed');
        assert.contains(staging, ':!.dmtools/credential-helper.log',
            'credential-serving trace never staged');
        assert.contains(staging, ':!.dmtools/fa-sessions', 'session store never staged');
        assert.contains(staging, ':!.dmtools-session-output.log',
            'timer CLI-stdout snapshot never staged');
        assert.ok(cleanup, 'untrack-cleanup command executed');
        assert.contains(cleanup, '.dmtools/credential-helper.log',
            'already-tracked credential-helper.log is untracked');
        assert.contains(cleanup, '.dmtools/fa-sessions',
            'session store untracked too — untrack list must not drift from staging exclusions (gh-628)');
    });

    test('Git-Operations failure fails the leg (thrown, marked) after resetting the ticket — gh-683 dead dev letter', function () {
        // Live fa run 37153405587 (fa gh-1206..1210, 2026-10-03): the dev
        // leg did all the work, the staging add died on git's
        // ignored-pathspec guard, and the leg posted the error comment,
        // moved the ticket back to Ready For Development and returned
        // { success: true } — the SM cannot distinguish a dead dev letter
        // from a green one, so the ticket silently looped with no PR. The
        // leg must now THROW a marked error after the reset (same
        // propagation mechanism as the fatal CLI environment failure), so
        // the workflow run is RED and retryable.
        var movedTo = [];
        var comments = [];
        var caught = null;
        var mod = loadDevelopTicketAndCreatePR({
            cli_execute_command: function (args) {
                if (args.command.indexOf('gh pr list --head ai/TS-12') === 0) return '';
                if (args.command === 'git branch --show-current') return 'ai/TS-12';
                if (args.command.indexOf('git check-ignore') === 0) {
                    throw new Error('Command execution failed (exit code 1)');
                }
                if (args.command.indexOf('git add . --') === 0) {
                    // The exact live failure shape: git add's ignored-pathspec guard
                    throw new Error('Tool execution failed: Command execution failed (exit code 1): ' +
                        'The following paths are ignored by one of your .gitignore files:\n' +
                        '.dmtools/credential-helper.log\n.dmtools/fa-sessions\n' +
                        'hint: Use -f if you really want to add them.');
                }
                return '';
            },
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); },
            jira_remove_label: function () { }
        });

        try {
            mod.action({
                ticket: {
                    key: 'TS-12',
                    fields: { summary: 'dead dev letter visibility', description: '', labels: [] }
                },
                metadata: { contextId: 'sm_story_development' },
                customParams: {}
            });
        } catch (e) {
            caught = e;
        }

        assert.ok(caught, 'the Git-Operations failure must throw (fail the run), not return success');
        assert.ok(caught.gitOperationsFailure === true,
            'thrown error carries the gitOperationsFailure marker (outer catch rethrows it)');
        assert.contains(String(caught.message), 'Git Operations',
            'the stage name rides the thrown error');
        assert.deepEqual(movedTo, ['Ready For Development'],
            'ticket is still reset for retry before the leg fails');
        assert.equal(comments.length, 1, 'the stage error comment is still posted');
        assert.contains(comments[0].comment, 'Git Operations');
    });

});

// Loader for the landing-guard suite: real git helpers (so the flow reaches
// the "No changes were made" path), overridable outputFiles (response.md
// content) and feedbackLoop.resumeAgent (capture + scripted attempts).
function loadForLandingGuard(mocks, opts) {
    opts = opts || {};
    var realPrHelper = loadModule('js/common/pullRequest.js', makeRequire({
        './common/commentMarkup.js': commentMarkupModule,
        './mergeState.js': loadModule('js/common/mergeState.js'),
    }), {
        // file_write/file_delete: PR-body temp file is written through dmtools
        // globals — absent in the node harness unless stubbed here.
        file_write: function () { },
        file_delete: function () { }
    });
    var resumeCalls = [];
    var mod = (function (_m) { return loadModule('js/developTicketAndCreatePR.js', makeRequire(Object.assign({}, {
            './common/toolchainSummary.js': { withToolchainLine: stubToolchainLine },
            './common/jiraHelpers.js': { extractTicketKey: function (key) { return key; } },
            './common/pullRequest.js': realPrHelper,
            './common/submodules.js': { pushManagedSubmodules: function () { } },
            './common/feedbackLoop.js': {
                runQualityGates: function () { return { success: true }; },
                runPolicyGates: function () { return { success: true }; },
                runPostPublishGates: function () { return { success: true }; },
                resumeOnceForMissingResponse: function () { return { attempted: false }; },
                resumeAgent: function (options) {
                    resumeCalls.push(options);
                    return opts.resumeImpl ? opts.resumeImpl(options, resumeCalls.length)
                        : { attempted: false, reason: 'attempts-exhausted' };
                }
            },
            './common/autoStart.js': { triggerSmIfIdle: function () { } },
            './common/outputFiles.js': {
                readOutputFile: function () { return opts.responseMd === undefined ? null : opts.responseMd; },
                // gh-1301: ask-mode seam — needsInputMd flips outputs/needs-input.md.
                hasOutputFile: function () { return !!opts.needsInputMd; }
            },
            './common/needsInput.js': loadModule('js/common/needsInput.js'),
            // gh-1435: the dev leg now requires the developmentMode resolver — real module,
            // same loadModule pattern as needsInput above.
            './common/developmentMode.js': loadModule('js/common/developmentMode.js'),
            './common/developmentModeAdaptive.js': developmentModeAdaptiveShared,
            './common/developmentModePlan.js': developmentModePlanShared,
            './cacheToReleases.js': {},
            './common/gitStaging.js': gitStagingModule,
            './common/quotaCircuitBreaker.js': quotaBreakerModule,
            './configLoader.js': configLoaderModule,
            './config.js': configModule,
            './common/tokenUsageComment.js': { postTokenUsageComments: function () { } },
            './common/commentMarkup.js': commentMarkupModule
        }, { './common/trackers.js': trackersWith(_m), './common/trackerSlot.js': trackerSlotWith(_m) })), _m); })(Object.assign({
            cli_execute_command: noChangesGitCommandMock('TS-20', 'ai/TS-20'),
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_remove_label: function () { }
        }, mocks || {}));
    return { mod: mod, resumeCalls: resumeCalls };
}

var CLAIMS_CHANGES_RESPONSE = '### What changed\n' +
    '- Part A — `js-apps` skill promoted: source of truth moved to `prompts/skills/js-apps/SKILL.md`.\n' +
    '- Part B — render errors flow back to the authoring agent via `JsAppErrorChannel`.\n\n' +
    '### How to verify\n```bash\ndart test test/skills\n```\n';

suite('developTicketAndCreatePR > post-session landing guard (gh-1164)', function () {

    test('empty tree + response claiming changes → resumeAgent called with the landing-guard promptOverride', function () {
        // Live fa gh-1164 (run 37220167230): the previous leg's work never
        // landed (timer autosave died on the staging guard every tick), and
        // the resumed leg read session memory, mistook main's release tip
        // for its own work commit, declared done and hit "No changes to
        // commit" — review armed with no PR. response.md claimed changes;
        // the branch carried none. The guard must resume the agent with an
        // override explaining its changes never landed BEFORE the
        // "No Code Changes Needed" comment path.
        var comments = [];
        var loaded = loadForLandingGuard({
            jira_post_comment: function (args) { comments.push(args); }
        }, {
            responseMd: CLAIMS_CHANGES_RESPONSE,
            resumeImpl: function (options, callCount) {
                // First resume attempt "succeeds" — action() re-runs; on the
                // second pass the attempts are exhausted → comment fallback.
                return callCount === 1 ? { attempted: true, attempts: 1 }
                    : { attempted: false, reason: 'attempts-exhausted' };
            }
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-20', fields: { summary: 'lost work', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {},
            response: CLAIMS_CHANGES_RESPONSE
        });

        assert.ok(loaded.resumeCalls.length >= 1, 'resumeAgent must be consulted');
        var resume = loaded.resumeCalls[0];
        assert.equal(resume.stage, 'development_landing_guard');
        assert.ok(resume.promptOverride, 'a promptOverride must be passed (not the default failure prompt)');
        assert.contains(resume.promptOverride, 'did not land in the git tree',
            'the override names the root cause');
        assert.contains(resume.promptOverride, 'Do not push',
            'the override keeps the no-push contract');
        assert.equal(result.path, 'no-changes-needed',
            'after the resume cycle exhausts, the honest comment path still runs');
        assert.ok(comments.some(function (c) { return c.comment.indexOf('No Code Changes Needed') !== -1; }),
            'the no-changes comment is the documented fallback');
    });

    test('resume exhausted → falls back to the no-changes comment path', function () {
        var comments = [];
        var movedTo = [];
        var loaded = loadForLandingGuard({
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); }
        }, {
            responseMd: CLAIMS_CHANGES_RESPONSE
            // resumeImpl omitted → { attempted: false, reason: 'attempts-exhausted' }
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-20', fields: { summary: 'lost work', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {},
            response: CLAIMS_CHANGES_RESPONSE
        });

        assert.equal(loaded.resumeCalls.length, 1, 'exactly one resume consult');
        assert.equal(result.success, true);
        assert.equal(result.path, 'no-changes-needed');
        assert.ok(comments.some(function (c) { return c.comment.indexOf('No Code Changes Needed') !== -1; }),
            'exhausted resume keeps the existing comment path');
        assert.deepEqual(movedTo, ['In Review']);
    });

    test('empty tree + honest no-changes response → NO resume, comment path directly', function () {
        var comments = [];
        var addedLabels = [];
        var removedLabels = [];
        var loaded = loadForLandingGuard({
            jira_post_comment: function (args) { comments.push(args); },
            jira_add_label: function (args) { addedLabels.push(args.label); },
            jira_remove_label: function (args) { removedLabels.push(args.label); }
        }, {
            responseMd: 'The fix is already present in the target branch — no code changes are required.'
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-20', fields: { summary: 'already fixed', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: { removeLabel: 'agent:dev' },
            response: 'The fix is already present in the target branch.'
        });

        assert.equal(loaded.resumeCalls.length, 0,
            'an honest "no changes needed" analysis must never trigger the landing guard');
        assert.equal(result.path, 'no-changes-needed');
        assert.equal(comments.length, 1);
        assert.contains(comments[0].comment, 'No Code Changes Needed');
        assert.ok(addedLabels.indexOf('ai_developed') !== -1,
            'no-changes-needed must stamp ai_developed so dev-on-assignment and token-burn P1 treat the leg as landed (fa#2852)');
        assert.ok(removedLabels.indexOf('story_development_wip') !== -1 && removedLabels.indexOf('agent:dev') !== -1,
            'no-changes-needed must strip WIP and configured removeLabel (agent:dev)');
    });

    test('branch carrying work (dirty tree) + claims-changes response → NO resume', function () {
        var loaded = loadForLandingGuard({
            cli_execute_command: function (args) {
                var command = args.command;
                if (command.indexOf('gh pr list --head ai/TS-20') === 0) return '';
                if (command === 'git branch --show-current') return 'ai/TS-20';
                if (command === 'git diff --cached --stat') return '';
                if (command.indexOf('git rev-list --count') === 0) return '0';
                if (command === 'git status --porcelain') return ' M src/real_work.js\n';
                return '';
            }
        }, {
            responseMd: CLAIMS_CHANGES_RESPONSE
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-20', fields: { summary: 'work present', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {},
            response: CLAIMS_CHANGES_RESPONSE
        });

        assert.equal(loaded.resumeCalls.length, 0,
            'a branch that actually carries work must not trigger the guard');
        assert.equal(result.path, 'no-changes-needed');
    });

    test('runtime-artifact / outputs status noise alone does not count as carried work', function () {
        var loaded = loadForLandingGuard({
            cli_execute_command: function (args) {
                var command = args.command;
                if (command.indexOf('gh pr list --head ai/TS-20') === 0) return '';
                if (command === 'git branch --show-current') return 'ai/TS-20';
                if (command === 'git diff --cached --stat') return '';
                if (command.indexOf('git rev-list --count') === 0) return '0';
                if (command === 'git status --porcelain') {
                    return '?? .dmtools/fa-sessions/\n?? factory-kit/\n?? outputs/response.md\n';
                }
                return '';
            }
        }, {
            responseMd: CLAIMS_CHANGES_RESPONSE
        });

        loaded.mod.action({
            ticket: { key: 'TS-20', fields: { summary: 'noise only', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {},
            response: CLAIMS_CHANGES_RESPONSE
        });

        assert.equal(loaded.resumeCalls.length, 1,
            'machine-local noise + the response.md claim itself must not satisfy the guard');
        assert.equal(loaded.resumeCalls[0].stage, 'development_landing_guard');
    });

});

// ── gh-729: PR-creation tail visibility ─────────────────────────────────────
// Live fa gh-1197 (run 37234028759, 2026-10-04): the dev leg's log showed the
// staging check-ignore probes and then NOTHING for 23s — no git add, no
// commit, no push, no gh pr create, no error — and the leg still reported
// success and armed review with no PR. The tail must log every step and a
// missing PR must never read as plain success.
function loadForPrTail(mocks, opts) {
    opts = opts || {};
    var realPrHelper = loadModule('js/common/pullRequest.js', makeRequire({
        './common/commentMarkup.js': commentMarkupModule,
        './mergeState.js': loadModule('js/common/mergeState.js'),
    }), opts.prHelperGlobals || {
        // file_write/file_delete: PR-body temp file is written through dmtools
        // globals — absent in the node harness unless stubbed here.
        file_write: function () { },
        file_delete: function () { }
    });
    var logs = [];
    var errors = [];
    var mod = (function (_m) { return loadModule('js/developTicketAndCreatePR.js', makeRequire(Object.assign({}, {
            './common/toolchainSummary.js': { withToolchainLine: stubToolchainLine },
            './common/jiraHelpers.js': { extractTicketKey: function (key) { return key; } },
            './common/pullRequest.js': realPrHelper,
            './common/submodules.js': { pushManagedSubmodules: function () { } },
            './common/feedbackLoop.js': {
                runQualityGates: function () { return { success: true }; },
                runPolicyGates: function () { return { success: true }; },
                runPostPublishGates: function () { return { success: true }; },
                resumeAgent: function () { return { attempted: false, reason: 'attempts-exhausted' }; },
                resumeOnceForMissingResponse: function () { return { attempted: false, reason: 'attempts-exhausted' }; }
            },
            './common/autoStart.js': { triggerSmIfIdle: function () { } },
            './common/outputFiles.js': {
                readOutputFile: function () { return opts.responseMd === undefined ? null : opts.responseMd; },
                // gh-1301: ask-mode seam — needsInputMd flips outputs/needs-input.md.
                hasOutputFile: function () { return !!opts.needsInputMd; }
            },
            './common/needsInput.js': loadModule('js/common/needsInput.js'),
            // gh-1435: the dev leg now requires the developmentMode resolver — real module,
            // same loadModule pattern as needsInput above.
            './common/developmentMode.js': loadModule('js/common/developmentMode.js'),
            './common/developmentModeAdaptive.js': developmentModeAdaptiveShared,
            './common/developmentModePlan.js': developmentModePlanShared,
            './cacheToReleases.js': {},
            './common/gitStaging.js': gitStagingModule,
            './common/quotaCircuitBreaker.js': quotaBreakerModule,
            './configLoader.js': configLoaderModule,
            './config.js': configModule,
            './common/tokenUsageComment.js': { postTokenUsageComments: function () { } },
            './common/commentMarkup.js': commentMarkupModule
        }, { './common/trackers.js': trackersWith(_m), './common/trackerSlot.js': trackerSlotWith(_m) })), _m); })(Object.assign({
            cli_execute_command: opts.gitMock || function () { return ''; },
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_remove_label: function () { },
            file_write: function () { },
            file_delete: function () { },
            console: {
                log: function (msg) { logs.push(String(msg)); },
                warn: function (msg) { logs.push('WARN: ' + String(msg)); },
                error: function (msg) { errors.push(String(msg)); }
            }
        }, mocks || {}));
    return { mod: mod, logs: logs, errors: errors };
}

// Simulates the live gh-1197 branch state at post-action: the CLI agent
// already committed its work (branch 2 commits ahead of origin/main) and the
// working tree is clean — post-action must push and create the PR.
//
// gh-1200 CRAP refactor: the canned responses live in an ordered rule table
// (committedWorkGitRules — same order as the pre-refactor if chain, so
// match semantics are bit-identical), and the dispatcher is two tiny named
// helpers. Same commands → same outputs/throws, in the same order.
function committedWorkGitRules(branchName, prUrl, opts) {
    return [
        { prefix: 'gh pr list --head ' + branchName, run: function () { return ''; } },
        { exact: 'git branch --show-current', run: function () { return branchName; } },
        { prefix: 'git ls-files -- ', run: function () { return ''; } },
        {
            prefix: 'git check-ignore', // not ignored → keep exclusions
            run: function () { throw new Error('Command execution failed (exit code 1)'); }
        },
        { prefix: 'git add . --', run: function () { return ''; } },
        { exact: 'git diff --cached --stat', run: function () { return ''; } },
        { prefix: 'git rev-list --count', run: function () { return '2'; } },
        { prefix: 'git fetch', run: function () { return ''; } },
        { prefix: 'git rev-parse origin/', run: function () { return 'basesha123'; } },
        { prefix: 'git merge-base', run: function () { return 'basesha123'; } },
        { prefix: 'git push', run: function () { return ''; } },
        { exact: 'git ls-remote --heads origin main', run: function () { return 'sha9\trefs/heads/main'; } },
        { exact: 'git ls-remote --heads origin ' + branchName, run: function () { return 'abc123\trefs/heads/' + branchName; } },
        {
            prefix: 'gh pr create',
            run: function () {
                if (opts.prCreateFails) throw new Error('HTTP 502: GraphQL: Bad Gateway');
                return prUrl;
            }
        }
    ];
}

function committedWorkGitRuleHit(rule, command) {
    if (rule.exact !== undefined) return command === rule.exact;
    return command.indexOf(rule.prefix) === 0;
}

function committedWorkGitRespond(rules, command) {
    for (var i = 0; i < rules.length; i++) {
        if (committedWorkGitRuleHit(rules[i], command)) return rules[i].run(command);
    }
    return '';
}

function committedWorkGitMock(branchName, prUrl, opts) {
    opts = opts || {};
    var rules = committedWorkGitRules(branchName, prUrl, opts);
    return function (args) {
        return committedWorkGitRespond(rules, args.command);
    };
}

// ── committedWorkGitMock characterization (gh-1200 CRAP refactor) ────────────
// Pins the canned git response table rule-by-rule, in evaluation order, so the
// table-driven extraction cannot silently reorder or drop a mapping. Every
// rule fires exactly once here (also keeps each extracted rule covered).

suite('developTicketAndCreatePR > committedWorkGitMock canned responses (characterization)', function () {

    var BR = 'ai/TS-30';
    var PR = 'https://github.com/acme/widgets/pull/1263';

    function outFor(command, opts) {
        return committedWorkGitMock(BR, PR, opts)({ command: command });
    }

    function throwsFor(command, opts) {
        var caught = null;
        try { outFor(command, opts); } catch (e) { caught = e; }
        return caught;
    }

    test('prefix rules map to their canned outputs in declaration order', function () {
        assert.equal(outFor('gh pr list --head ' + BR + ' --state open'), '', 'gh pr list --head <branch>');
        assert.equal(outFor('git ls-files -- .dmtools/credential-helper.log'), '', 'git ls-files --');
        var ignored = throwsFor('git check-ignore -q .dmtools/run-output.txt');
        assert.ok(ignored && ignored.message.indexOf('Command execution failed (exit code 1)') === 0,
            'git check-ignore throws the exit-1 (not ignored) error');
        assert.equal(outFor('git add . -- :!.dmtools/run-output.txt'), '', 'git add . --');
        assert.equal(outFor('git rev-list --count origin/main..HEAD'), '2', 'git rev-list --count');
        assert.equal(outFor('git fetch origin main'), '', 'git fetch');
        assert.equal(outFor('git rev-parse origin/main'), 'basesha123', 'git rev-parse origin/');
        assert.equal(outFor('git merge-base origin/main HEAD'), 'basesha123', 'git merge-base');
        assert.equal(outFor('git push -u origin ' + BR), '', 'git push');
        assert.equal(outFor('gh pr create --title t'), PR, 'gh pr create returns the PR url');
    });

    test('exact rules map to their canned outputs', function () {
        assert.equal(outFor('git branch --show-current'), BR, 'branch --show-current → branch name');
        assert.equal(outFor('git diff --cached --stat'), '', 'diff --cached --stat → empty');
        assert.equal(outFor('git ls-remote --heads origin main'), 'sha9\trefs/heads/main', 'ls-remote main');
        assert.equal(outFor('git ls-remote --heads origin ' + BR), 'abc123\trefs/heads/' + BR, 'ls-remote branch');
    });

    test('unmatched commands fall through to empty output', function () {
        assert.equal(outFor('git status --porcelain'), '', 'unknown command → empty string');
    });

    test('opts.prCreateFails flips gh pr create into a 502 throw', function () {
        var caught = throwsFor('gh pr create --title t', { prCreateFails: true });
        assert.ok(caught, 'pr create throws when prCreateFails');
        assert.contains(String(caught && caught.message), 'HTTP 502: GraphQL: Bad Gateway');
        assert.equal(outFor('git push -u origin ' + BR, { prCreateFails: true }), '',
            'other rules are unaffected by prCreateFails');
    });

    test('rule order matters: the exact ls-remote main rule wins over the branch rule spelling', function () {
        // Both exact rules share the 'git ls-remote --heads origin ' prefix —
        // the pin guards the declaration order (main first, then <branch>).
        assert.equal(outFor('git ls-remote --heads origin main'), 'sha9\trefs/heads/main');
    });
});

suite('developTicketAndCreatePR > PR-creation tail (gh-729)', function () {

    test('branch with committed work + clean tree at post-action → push + PR created', function () {
        var prUrl = 'https://github.com/acme/widgets/pull/1263';
        var commands = [];
        var gitMock = committedWorkGitMock('ai/TS-30', prUrl);
        var loaded = loadForPrTail({
            cli_execute_command: function (args) { commands.push(args.command); return gitMock(args); },
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_remove_label: function () { }
        }, { responseMd: '### What changed\n- Fixed the parser (`js/parser.js`).\n' });

        var result = loaded.mod.action({
            ticket: { key: 'TS-30', fields: { summary: 'committed work, clean tree', description: '', labels: [] } },
            metadata: { contextId: 'sm_bug_development' },
            customParams: {},
            response: '### What changed\n- Fixed the parser (`js/parser.js`).\n'
        });

        assert.equal(result.success, true);
        assert.equal(result.prUrl, prUrl,
            'a branch carrying work must end with a PR, not a bare success');
        assert.ok(commands.some(function (c) { return c.indexOf('git push') === 0; }),
            'the agent-committed work must be pushed — commands seen: ' + JSON.stringify(commands));
        assert.ok(commands.some(function (c) { return c.indexOf('gh pr create') === 0; }),
            'a PR must actually be created');
        // gh-729 tail visibility: every step between staging and PR-create logs.
        var allOutput = loaded.logs.join('\n');
        assert.contains(allOutput, 'Staging working tree',
            'tail step log: staging');
        assert.contains(allOutput, 'agent already committed',
            'tail step log: clean tree + commits ahead → push-only path named');
        assert.contains(allOutput, 'completed successfully',
            'tail step log: final outcome logged');
    });

    test('gh pr create failure → reset for retry AND the leg fails loudly (thrown, marked) — no silent green no-PR leg', function () {
        var movedTo = [];
        var comments = [];
        var gitMock = committedWorkGitMock('ai/TS-31', '', { prCreateFails: true });
        var loaded = loadForPrTail({
            cli_execute_command: gitMock,
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); },
            jira_remove_label: function () { }
        }, { responseMd: '### What changed\n- Fixed the parser (`js/parser.js`).\n' });

        var caught = null;
        try {
            loaded.mod.action({
                ticket: { key: 'TS-31', fields: { summary: 'PR API outage', description: '', labels: [] } },
                metadata: { contextId: 'sm_bug_development' },
                customParams: {},
                response: '### What changed\n- Fixed the parser (`js/parser.js`).\n'
            });
        } catch (e) {
            caught = e;
        }

        assert.ok(caught, 'a missing-PR outcome must NOT return plain success — it must throw');
        assert.ok(caught && caught.prCreationFailure === true,
            'thrown error carries the prCreationFailure marker (outer catch rethrows it)');
        assert.contains(String(caught && caught.message), 'Pull Request Creation',
            'the stage name rides the thrown error');
        assert.deepEqual(movedTo, ['Ready For Development'],
            'ticket is still reset for retry before the leg fails');
        assert.equal(comments.length, 1, 'the stage error comment is still posted');
        assert.contains(comments[0].comment, 'Pull Request Creation');
        assert.contains(comments[0].comment, '502',
            'the underlying gh error reaches the Jira comment');
        assert.ok(loaded.errors.some(function (e) { return e.indexOf('Pull Request creation failed') !== -1; }),
            'the failure reason is error-logged, not swallowed — the live gh-1197 log had no error line at all');
    });

    test('gh-742: work committed and pushed but response.md missing → interrupted-reset comment, ticket reset AND the leg fails loudly (thrown, marked)', function () {
        // Live dmtools-dart gh-350 (run 37316571468, 2026-10-05) — the exact
        // log tail: "agent verdict: parity already implemented" → commit →
        // "outputs/response.md missing after commit — CLI agent was
        // interrupted mid-way. Resetting for retry." → {"success":true}.
        // The leg went green with no PR and the wrapper armed agent:review
        // on the issue; no retry ever fired. The interrupted comment +
        // Ready For Development reset must stay, but the run must go RED so
        // a no-PR leg can never read as "dev done".
        var movedTo = [];
        var removedLabels = [];
        var comments = [];
        var loaded = loadForPrTail({
            cli_execute_command: committedWorkGitMock('ai/TS-32', ''),
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); },
            jira_remove_label: function (args) { removedLabels.push(args.label); }
        }, { responseMd: null });

        var caught = null;
        try {
            loaded.mod.action({
                ticket: { key: 'TS-32', fields: { summary: 'interrupted mid-way', description: '', labels: [] } },
                metadata: { contextId: 'sm_story_development' },
                customParams: {},
                response: 'Agent hit a rate limit while writing the summary.'
            });
        } catch (e) {
            caught = e;
        }

        assert.ok(caught, 'an interrupted no-PR leg must NOT return plain success — it must throw');
        assert.ok(caught && caught.interruptedReset === true,
            'thrown error carries the interruptedReset marker (outer catch rethrows it)');
        assert.deepEqual(movedTo, ['Ready For Development'],
            'ticket is still reset for retry before the leg fails');
        assert.equal(comments.length, 1, 'the interrupted comment is still posted');
        assert.contains(comments[0].comment, 'Development Interrupted');
        assert.contains(comments[0].comment, 'ai/TS-32',
            'the comment names the branch carrying the partial work');
        assert.deepEqual(removedLabels, ['sm_story_development_wip'],
            'the WIP label is still cleared so the retry is not label-locked');
    });

    test('gh-737: dev leg PR body contains the canonical Closes #N line by construction', function () {
        // Live fa 2026-10-05: the merge bot (awf factory-merge-trigger) links
        // approved issues to PRs ONLY via 'Closes #N' in the PR body (or branch
        // 'N-*'). Factory PRs built from the response.md template carried no
        // Closes line → the bot merged nothing (merged=0 skipped=4). The dev
        // leg must emit 'Closes #737' for a gh-737 ticket even when the agent
        // response forgot it.
        var writes = [];
        var prUrl = 'https://github.com/acme/widgets/pull/737';
        var loaded = loadForPrTail({
            cli_execute_command: committedWorkGitMock('ai/gh-737', prUrl),
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_remove_label: function () { }
        }, {
            responseMd: '### What changed\n- Parser fix.\n',
            prHelperGlobals: {
                file_write: function (path, content) { writes.push({ path: path, content: content }); },
                file_delete: function () { }
            }
        });

        var result = loaded.mod.action({
            ticket: { key: 'gh-737', fields: { summary: 'emit Closes line', description: '', labels: [] } },
            metadata: { contextId: 'sm_story_development' },
            customParams: {},
            response: '### What changed\n- Parser fix.\n'
        });

        assert.equal(result.success, true);
        assert.equal(result.prUrl, prUrl);
        var bodyWrite = writes.filter(function (w) { return w.path.indexOf('pr_body_tmp') !== -1; })[0];
        assert.ok(bodyWrite, 'PR body must be written to the temp body file — writes seen: ' + JSON.stringify(writes.map(function (w) { return w.path; })));
        assert.contains(bodyWrite.content, 'Closes #737',
            'the merge bot requires Closes #N in the PR body — the dev leg must emit it by construction');
    });

});

// ── gh-1511: publish-time plan-snapshot close-out ────────────────────────────
// The plan protocol commits .dmtools/plan-snapshot.md to the dev branch so
// plan state survives interruption; by publish time it is scaffolding. After
// the publish pipeline (gates green, work pushed) and before PR creation the
// leg strips it again — the PR diff must never carry the plan file. Here the
// strip runs through action() with the REAL developmentModePlan module (only
// the git calls are mocked), so the close-out subject and command sequence
// stay pinned end to end.

suite('developTicketAndCreatePR > publish-time plan snapshot close-out (gh-1511)', function () {

    var PR_URL = 'https://github.com/acme/widgets/pull/1511';
    var SNAPSHOT = '.dmtools/plan-snapshot.md';

    function trackedSnapshotGitMock(branchName, commands) {
        var base = committedWorkGitMock(branchName, PR_URL);
        return function (args) {
            commands.push(args.command);
            if (args.command === 'git ls-files -- ' + SNAPSHOT) return SNAPSHOT;
            if (args.command === 'git rm -f -- ' + SNAPSHOT) return "removed '" + SNAPSHOT + "'";
            if (args.command.indexOf('git commit -m "' + branchName.split('/').pop() + ': plan done"') === 0) {
                return '[ai/x 1a2b3c] plan done';
            }
            return base(args);
        };
    }

    test('tracked snapshot → close-out commit <KEY>: plan done + push, then the PR', function () {
        var commands = [];
        var gitMock = trackedSnapshotGitMock('ai/TS-40', commands);
        var loaded = loadForPrTail({
            cli_execute_command: gitMock,
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_remove_label: function () { }
        }, { responseMd: '### What changed\n- Fixed the parser (`js/parser.js`).\n' });

        var result = loaded.mod.action({
            ticket: { key: 'TS-40', fields: { summary: 'plan leg with a committed snapshot', description: '', labels: [] } },
            metadata: { contextId: 'sm_story_development' },
            customParams: {},
            response: '### What changed\n- Fixed the parser (`js/parser.js`).\n'
        });

        assert.equal(result.success, true, 'the close-out must not disturb the green leg');
        assert.equal(result.prUrl, PR_URL, 'the PR is still created after the close-out');
        assert.ok(commands.indexOf('git rm -f -- ' + SNAPSHOT) !== -1,
            'the snapshot is removed from the branch — commands: ' + JSON.stringify(commands.filter(function (c) { return c.indexOf(SNAPSHOT) !== -1; })));
        assert.ok(commands.some(function (c) { return c.indexOf('git commit -m "TS-40: plan done"') === 0; }),
            'the close-out commit carries the protocol subject (pathspec-limited to the snapshot)');
        var pushCount = commands.filter(function (c) { return c === 'git push -u origin ai/TS-40'; }).length;
        assert.ok(pushCount >= 2,
            'the close-out commit must be pushed (pipeline push + close-out push), got ' + pushCount);
        assert.contains(loaded.logs.join('\n'), 'Removed the plan snapshot from the branch before PR creation',
            'the close-out is visible in the leg log');
    });

    test('git probe failure → non-fatal warn, the PR proceeds as before', function () {
        var commands = [];
        var base = committedWorkGitMock('ai/TS-41', PR_URL);
        var gitMock = function (args) {
            commands.push(args.command);
            if (args.command === 'git ls-files -- ' + SNAPSHOT) throw new Error('git exploded');
            return base(args);
        };
        var loaded = loadForPrTail({
            cli_execute_command: gitMock,
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_remove_label: function () { }
        }, { responseMd: '### What changed\n- Fixed the parser (`js/parser.js`).\n' });

        var result = loaded.mod.action({
            ticket: { key: 'TS-41', fields: { summary: 'close-out hygiene failure', description: '', labels: [] } },
            metadata: { contextId: 'sm_story_development' },
            customParams: {},
            response: '### What changed\n- Fixed the parser (`js/parser.js`).\n'
        });

        assert.equal(result.success, true, 'a failed close-out must never turn a green leg red');
        assert.equal(result.prUrl, PR_URL, 'the PR still exists');
        assert.contains(loaded.logs.join('\n'), 'Plan snapshot close-out skipped (non-fatal)',
            'the failure is warned, not swallowed silently');
        assert.equal(commands.filter(function (c) { return c.indexOf('git rm') === 0; }).length, 0,
            'no removal is attempted after a failed probe');
    });

    test('untracked snapshot (default legs) → exactly one probe, zero close-out commands', function () {
        var commands = [];
        var gitMock = committedWorkGitMock('ai/TS-42', PR_URL);
        var loaded = loadForPrTail({
            cli_execute_command: function (args) { commands.push(args.command); return gitMock(args); },
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_remove_label: function () { }
        }, { responseMd: '### What changed\n- Fixed the parser (`js/parser.js`).\n' });

        var result = loaded.mod.action({
            ticket: { key: 'TS-42', fields: { summary: 'direct-mode leg', description: '', labels: [] } },
            metadata: { contextId: 'sm_story_development' },
            customParams: {},
            response: '### What changed\n- Fixed the parser (`js/parser.js`).\n'
        });

        assert.equal(result.success, true);
        var snapshotProbes = commands.filter(function (c) { return c === 'git ls-files -- ' + SNAPSHOT; }).length;
        assert.equal(snapshotProbes, 1, 'exactly one close-out probe after the publish pipeline');
        assert.equal(commands.filter(function (c) { return c.indexOf('git rm') === 0; }).length, 0,
            'nothing is removed when the snapshot is absent');
    });

});


// ── gh-775: resume-before-cold-reset ─────────────
// Live fa gh-1341 (run 37521704313, 2026-10-06): a dev leg finished all its
// edits, the background verification job hung, and the post-action cold-reset
// a STILL-RESUMABLE session (interrupted comment + Ready For Development +
// wip removal + red run) — the deliverable was one "write outputs/response.md"
// step away. The post-action must make exactly ONE bounded resume attempt
// (wrapper re-invoked via `bash -c "timeout -k 60 <N> bash agents/scripts/
// run-agent.sh --continue <prompt>"`) BEFORE any tracker side effect, and only
// fall back to the EXISTING cold-reset sequence when the attempt fails, times
// out, or is not applicable. These tests use the REAL common/feedbackLoop.js
// so the attempt marker, the prompt file and the wrapper command are observed
// end-to-end through the mocked dmtools globals.
function loadForMissingResponseResume(opts) {
    opts = opts || {};
    var files = {};        // shared file map (attempt marker, prompt, response.md)
    var commands = [];     // captured cli_execute_command commands, in order
    var events = [];       // ordering log across commands + tracker side effects
    var comments = [];
    var movedTo = [];
    var removedLabels = [];

    var sharedFileRead = function (args) {
        var path = args && (args.path || args);
        if (files[path] !== undefined) return files[path];
        throw new Error('ENOENT: ' + path);
    };
    var sharedFileWrite = function (args) {
        files[args && args.path] = args && args.content;
    };
    var gitMock = opts.gitMock || function () { return ''; };
    var cliMock = function (args) {
        commands.push(args.command);
        events.push('command:' + args.command);
        if (args.command.indexOf('run-agent.sh') !== -1 && opts.wrapperImpl) {
            return opts.wrapperImpl(args.command);
        }
        return gitMock(args);
    };

    var realFeedbackLoop = loadModule('js/common/feedbackLoop.js', makeRequire({}), {
        file_read: sharedFileRead,
        file_write: sharedFileWrite,
        cli_execute_command: cliMock
    });
    var realOutputFiles = loadModule('js/common/outputFiles.js', null, {
        file_read: sharedFileRead
    });
    var realPrHelper = loadModule('js/common/pullRequest.js', makeRequire({
        './common/commentMarkup.js': commentMarkupModule,
        './mergeState.js': loadModule('js/common/mergeState.js')
    }), {
        // file_write/file_delete: PR-body temp file is written through dmtools
        // globals — absent in the node harness unless stubbed here.
        file_write: function () { },
        file_delete: function () { }
    });
    var mod = (function (_m) { return loadModule('js/developTicketAndCreatePR.js', makeRequire(Object.assign({}, {
            './common/toolchainSummary.js': { withToolchainLine: stubToolchainLine },
            './common/jiraHelpers.js': { extractTicketKey: function (key) { return key; } },
            './common/pullRequest.js': realPrHelper,
            './common/submodules.js': { pushManagedSubmodules: function () { } },
            './common/feedbackLoop.js': realFeedbackLoop,
            './common/autoStart.js': { triggerSmIfIdle: function () { } },
            './common/outputFiles.js': realOutputFiles,
            './common/needsInput.js': loadModule('js/common/needsInput.js'),
            // gh-1435: the dev leg now requires the developmentMode resolver — real module,
            // same loadModule pattern as needsInput above.
            './common/developmentMode.js': loadModule('js/common/developmentMode.js'),
            './common/developmentModeAdaptive.js': developmentModeAdaptiveShared,
            './common/developmentModePlan.js': developmentModePlanShared,
            './cacheToReleases.js': {},
            './common/gitStaging.js': gitStagingModule,
            './common/quotaCircuitBreaker.js': quotaBreakerModule,
            './configLoader.js': configLoaderModule,
            './config.js': configModule,
            './common/tokenUsageComment.js': { postTokenUsageComments: function () { } },
            './common/commentMarkup.js': commentMarkupModule
        }, { './common/trackers.js': trackersWith(_m), './common/trackerSlot.js': trackerSlotWith(_m) })), _m); })({
            cli_execute_command: cliMock,
            file_read: sharedFileRead,
            file_write: sharedFileWrite,
            file_delete: function () { },
            jira_post_comment: function (args) {
                comments.push(args);
                events.push('comment:' + String(args.comment || '').substring(0, 40));
            },
            jira_move_to_status: function (args) {
                movedTo.push(args.statusName);
                events.push('move:' + args.statusName);
            },
            jira_remove_label: function (args) {
                removedLabels.push(args.label);
                events.push('label:' + args.label);
            }
        });
    return {
        mod: mod, files: files, commands: commands, events: events,
        comments: comments, movedTo: movedTo, removedLabels: removedLabels
    };
}

function wrapperCommandCount(commands) {
    var n = 0;
    for (var i = 0; i < commands.length; i++) {
        if (commands[i].indexOf('run-agent.sh --continue') !== -1) n++;
    }
    return n;
}

function firstIndexOfEvent(events, pattern) {
    for (var i = 0; i < events.length; i++) {
        if (pattern.test(events[i])) return i;
    }
    return -1;
}

var MISSING_RESPONSE_FEEDBACK = { feedbackLoop: { enabled: true } };

suite('developTicketAndCreatePR > resume-before-cold-reset (gh-775)', function () {

    test('AC2+AC3: committed work + missing response.md + resumable → exactly ONE bounded wrapper invocation, then normal continuation (no cold reset)', function () {
        var prUrl = 'https://github.com/acme/widgets/pull/775';
        var state = { files: null };
        var loaded = loadForMissingResponseResume({
            gitMock: committedWorkGitMock('ai/TS-40', prUrl),
            wrapperImpl: function () {
                // the resumed fa session finishes and writes the deliverable
                state.files['outputs/response.md'] = '### What changed\n- Fixed the parser (`js/parser.js`).\n';
                return '';
            }
        });
        state.files = loaded.files;

        var result = loaded.mod.action({
            ticket: { key: 'TS-40', fields: { summary: 'hung verification, work done', description: '', labels: [] } },
            metadata: { contextId: 'sm_story_development' },
            customParams: MISSING_RESPONSE_FEEDBACK,
            response: 'Agent hit a rate limit while writing the summary.'
        });

        // AC2: exactly ONE wrapper invocation, bounded, through the whitelisted token.
        assert.equal(wrapperCommandCount(loaded.commands), 1,
            'the wrapper must be re-invoked exactly once — commands: ' + JSON.stringify(loaded.commands));
        var wrapper = loaded.commands.filter(function (c) { return c.indexOf('run-agent.sh --continue') !== -1; })[0];
        assert.equal(wrapper,
            'bash -c "timeout -k 60 2400 bash agents/scripts/run-agent.sh --continue outputs/feedback/TS-40_missing_response.md"',
            'the resume is hard-capped (default 2400s) and enters cli_execute_command through `bash`');
        assert.contains(loaded.files['outputs/feedback/TS-40_missing_response.md'], 'bash_job stop',
            'the follow-up prompt tells the agent to dispose of the hung job');
        assert.contains(loaded.files['outputs/feedback/TS-40_missing_response.md'], 'outputs/response.md',
            'the follow-up prompt names the missing deliverable');
        assert.equal(loaded.files['outputs/feedback/TS-40_missing_response.attempt'], '1',
            'the one attempt is tracked in its own marker file');
        // AC2 ordering invariant: zero tracker side effects before the outcome resolves.
        var wrapperIdx = firstIndexOfEvent(loaded.events, /command:.*run-agent\.sh/);
        var trackerIdx = firstIndexOfEvent(loaded.events, /^(comment|move|label):/);
        assert.ok(wrapperIdx !== -1 && trackerIdx !== -1 && wrapperIdx < trackerIdx,
            'no tracker side effect may fire before the resume outcome resolves — events: ' + JSON.stringify(loaded.events));
        // AC3: normal continuation — PR created, no cold reset anywhere.
        assert.equal(result.success, true);
        assert.equal(result.prUrl, prUrl, 'the landed deliverable must continue into PR creation');
        assert.deepEqual(loaded.movedTo, ['In Review'],
            'the ticket moves to In Review — never to Ready For Development');
        for (var c = 0; c < loaded.comments.length; c++) {
            assert.notContains(loaded.comments[c].comment, 'Development Interrupted');
        }
    });

    test('AC4: resume fails/times out (exit 124) → the existing cold-reset sequence runs verbatim', function () {
        var loaded = loadForMissingResponseResume({
            gitMock: committedWorkGitMock('ai/TS-41', ''),
            wrapperImpl: function () {
                throw new Error('Command failed (exit code 124): timeout -k 60 2400 bash agents/scripts/run-agent.sh --continue ...');
            }
        });

        var caught = null;
        try {
            loaded.mod.action({
                ticket: { key: 'TS-41', fields: { summary: 'resume timed out', description: '', labels: [] } },
                metadata: { contextId: 'sm_story_development' },
                customParams: MISSING_RESPONSE_FEEDBACK,
                response: 'Agent hit a rate limit while writing the summary.'
            });
        } catch (e) {
            caught = e;
        }

        assert.ok(caught, 'an un-recovered missing deliverable must still fail the run (gh-742 contract intact)');
        assert.ok(caught && caught.interruptedReset === true, 'thrown error carries the interruptedReset marker');
        assert.equal(wrapperCommandCount(loaded.commands), 1, 'exactly one bounded attempt was made');
        assert.deepEqual(loaded.movedTo, ['Ready For Development'],
            'the existing reset still moves the ticket to Ready For Development');
        assert.deepEqual(loaded.removedLabels, ['sm_story_development_wip'],
            'the existing reset still clears the WIP label');
        assert.equal(loaded.comments.length, 1);
        assert.contains(loaded.comments[0].comment, 'Development Interrupted');
        assert.contains(loaded.comments[0].comment, 'ai/TS-41',
            'the comment names the branch carrying the partial work — reset text unchanged');
        assert.contains(loaded.comments[0].comment, 'resume from the existing branch');
    });

    test('AC5: feedback loop not enabled → cold reset directly, NO wrapper invocation', function () {
        var loaded = loadForMissingResponseResume({
            gitMock: committedWorkGitMock('ai/TS-42', '')
        });

        var caught = null;
        try {
            loaded.mod.action({
                ticket: { key: 'TS-42', fields: { summary: 'not resumable', description: '', labels: [] } },
                metadata: { contextId: 'sm_story_development' },
                customParams: {},
                response: 'Agent hit a rate limit while writing the summary.'
            });
        } catch (e) {
            caught = e;
        }

        assert.ok(caught && caught.interruptedReset === true);
        assert.equal(wrapperCommandCount(loaded.commands), 0,
            'no wrapper invocation without the feedback-loop opt-in');
        assert.deepEqual(loaded.movedTo, ['Ready For Development']);
    });

    test('AC6: fatal CLI/environment error → throwFatalCliEnvironmentError, resume never preempts it', function () {
        var loaded = loadForMissingResponseResume({
            gitMock: committedWorkGitMock('ai/TS-43', '')
        });

        assert.throws(function () {
            loaded.mod.action({
                ticket: { key: 'TS-43', fields: { summary: 'missing binary', description: '', labels: [] } },
                metadata: { contextId: 'sm_story_development' },
                customParams: MISSING_RESPONSE_FEEDBACK,
                currentCliHasFatalError: true,
                currentCliErrorMessage: 'cursor-agent not found in PATH'
            });
        }, 'the fatal CLI/environment class must fail the job explicitly');

        assert.equal(wrapperCommandCount(loaded.commands), 0,
            'the resume never fires for the fatal class');
        assert.deepEqual(loaded.movedTo, [], 'no status move on a fatal environment error');
        assert.equal(loaded.comments.length, 1);
        assert.contains(loaded.comments[0].comment, 'AI CLI Environment Failure');
    });

    test('AC2/AC3 (no-changes site): resume lands an honest response → No Code Changes Needed path, no reset', function () {
        var state = { files: null };
        var loaded = loadForMissingResponseResume({
            gitMock: noChangesGitCommandMock('TS-44', 'ai/TS-44'),
            wrapperImpl: function () {
                state.files['outputs/response.md'] = 'The fix is already present in the target branch — no code changes are required.';
                return '';
            }
        });
        state.files = loaded.files;

        var result = loaded.mod.action({
            ticket: { key: 'TS-44', fields: { summary: 'hung analysis, no changes', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: MISSING_RESPONSE_FEEDBACK,
            response: ''
        });

        assert.equal(wrapperCommandCount(loaded.commands), 1);
        assert.equal(result.success, true);
        assert.equal(result.path, 'no-changes-needed');
        assert.deepEqual(loaded.movedTo, ['In Review']);
        assert.ok(loaded.comments.some(function (c) { return c.comment.indexOf('No Code Changes Needed') !== -1; }));
        for (var c = 0; c < loaded.comments.length; c++) {
            assert.notContains(loaded.comments[c].comment, 'Development Interrupted');
        }
    });

    test('AC4 (no-changes site): resume fails → verbatim interrupted reset', function () {
        var loaded = loadForMissingResponseResume({
            gitMock: noChangesGitCommandMock('TS-45', 'ai/TS-45'),
            wrapperImpl: function () {
                throw new Error('Command failed (exit code 124): timed out');
            }
        });

        var caught = null;
        try {
            loaded.mod.action({
                ticket: { key: 'TS-45', fields: { summary: 'hung analysis', description: '', labels: [] } },
                metadata: { contextId: 'story_development' },
                customParams: MISSING_RESPONSE_FEEDBACK,
                response: ''
            });
        } catch (e) {
            caught = e;
        }

        assert.ok(caught && caught.interruptedReset === true);
        assert.equal(wrapperCommandCount(loaded.commands), 1);
        assert.deepEqual(loaded.movedTo, ['Ready For Development']);
        assert.equal(loaded.comments.length, 1);
        assert.contains(loaded.comments[0].comment, 'Development Interrupted');
    });

    test('missingResponse.timeoutSeconds override tightens the hard cap', function () {
        var loaded = loadForMissingResponseResume({
            gitMock: committedWorkGitMock('ai/TS-46', '')
        });

        try {
            loaded.mod.action({
                ticket: { key: 'TS-46', fields: { summary: 'short budget', description: '', labels: [] } },
                metadata: { contextId: 'sm_story_development' },
                customParams: { feedbackLoop: { enabled: true, missingResponse: { timeoutSeconds: 600 } } },
                response: 'Agent hit a rate limit while writing the summary.'
            });
        } catch (e) { /* the cold-reset throw is the expected fallback here */ }

        var wrapper = loaded.commands.filter(function (c) { return c.indexOf('run-agent.sh --continue') !== -1; })[0];
        assert.ok(wrapper, 'wrapper was invoked');
        assert.contains(wrapper, 'timeout -k 60 600', 'the configured cap rides the wrapper command');
    });

});

// ── gh-1121: provider-chain outage → resume the persisted session once ──────
// Live run 39315836954 (gh-1112, 2026-10-19): the whole provider chain failed
// with transient errors (zai/glm-5.3-flash 500 ×3, kimi-for-coding 429 ×12),
// the leg discarded 97k prompt tokens of real work and cold-reset with a
// "likely hit a rate limit" comment. The classified outage (provider_transient)
// must get ONE resume of the persisted fa session even when the generic
// feedbackLoop flag is off, after a configurable backoff — and the reset
// fallback must name the real cause instead of guessing a rate limit.
var GH1121_OUTAGE_LOG = [
    'zai/glm-5.3-flash returned 500 {"code":"1234","message":"Internal network failure"} (attempt 1/6)',
    'zai/glm-5.3-flash returned 500 {"code":"1234","message":"Internal network failure"} (attempt 2/6)',
    'kimi-for-coding hit 429 Rate limit reached (attempt 3/6)',
    'Provider chain exhausted: 2 of 2 chain model(s) failed after 6 attempt(s) over 330s'
].join('\n');

suite('developTicketAndCreatePR > provider-chain outage resume (gh-1121)', function () {

    test('UT-2 (AC3): outage + resume disabled globally → the outage resume is STILL attempted exactly once (after the backoff)', function () {
        var prUrl = 'https://github.com/acme/widgets/pull/1121';
        var state = { files: null };
        var loaded = loadForMissingResponseResume({
            gitMock: committedWorkGitMock('ai/TS-1121', prUrl),
            wrapperImpl: function () {
                state.files['outputs/response.md'] = '### What changed\n- Resumed after the provider outage.\n';
                return '';
            }
        });
        state.files = loaded.files;

        var result = loaded.mod.action({
            ticket: { key: 'TS-1121', fields: { summary: 'provider chain outage', description: '', labels: [] } },
            metadata: { contextId: 'sm_story_development' },
            customParams: {}, // no feedbackLoop config — the outage resume must not depend on it
            currentCliErrorMessage: GH1121_OUTAGE_LOG,
            response: ''
        });

        assert.equal(wrapperCommandCount(loaded.commands), 1,
            'exactly one wrapper invocation even with the feedback loop disabled');
        assert.equal(loaded.files['outputs/feedback/TS-1121_missing_response.attempt'], '1',
            'the one outage resume rides the missing_response attempt marker (I2)');
        // AC6: the default 90s backoff precedes the wrapper invocation.
        var sleepIdx = firstIndexOfEvent(loaded.events, /command:bash -c "sleep 90"/);
        var wrapperIdx = firstIndexOfEvent(loaded.events, /command:.*run-agent\.sh/);
        assert.ok(sleepIdx !== -1, 'the default 90s backoff sleep is issued: ' + JSON.stringify(loaded.commands));
        assert.ok(sleepIdx < wrapperIdx, 'the backoff precedes the resume wrapper');
        assert.contains(loaded.files['outputs/feedback/TS-1121_missing_response.md'], 'provider outage',
            'the outage resume prompt names the transient outage');
    });

    test('UT-3 (AC4): the outage resume lands response.md → normal PR path, no cold reset', function () {
        var prUrl = 'https://github.com/acme/widgets/pull/1122';
        var state = { files: null };
        var loaded = loadForMissingResponseResume({
            gitMock: committedWorkGitMock('ai/TS-1122', prUrl),
            wrapperImpl: function () {
                state.files['outputs/response.md'] = '### What changed\n- Landed after the outage resume.\n';
                return '';
            }
        });
        state.files = loaded.files;

        var result = loaded.mod.action({
            ticket: { key: 'TS-1122', fields: { summary: 'outage resume lands', description: '', labels: [] } },
            metadata: { contextId: 'sm_story_development' },
            customParams: {},
            currentCliErrorMessage: GH1121_OUTAGE_LOG,
            response: ''
        });

        assert.equal(result.success, true);
        assert.equal(result.prUrl, prUrl, 'the landed deliverable continues into PR creation');
        assert.deepEqual(loaded.movedTo, ['In Review'], 'never Ready For Development on a landed resume');
        for (var c = 0; c < loaded.comments.length; c++) {
            assert.notContains(loaded.comments[c].comment, 'Provider outage',
                'no outage-reset comment when the resume landed');
        }
    });

    test('UT-4 (AC5): the outage resume fails → reset, and the comment names the providers + codes (no rate-limit blame)', function () {
        var loaded = loadForMissingResponseResume({
            gitMock: committedWorkGitMock('ai/TS-1123', ''),
            wrapperImpl: function () {
                throw new Error('Command failed (exit code 124): timeout -k 60 2400 bash agents/scripts/run-agent.sh --continue ...');
            }
        });

        var caught = null;
        try {
            loaded.mod.action({
                ticket: { key: 'TS-1123', fields: { summary: 'outage resume failed', description: '', labels: [] } },
                metadata: { contextId: 'sm_story_development' },
                customParams: {},
                currentCliErrorMessage: GH1121_OUTAGE_LOG,
                response: ''
            });
        } catch (e) {
            caught = e;
        }

        assert.ok(caught && caught.interruptedReset === true,
            'the gh-742 dead-letter contract holds when the resume also fails');
        assert.equal(wrapperCommandCount(loaded.commands), 1, 'exactly one resume attempt (I2)');
        assert.deepEqual(loaded.movedTo, ['Ready For Development']);
        assert.equal(loaded.comments.length, 1);
        var comment = loaded.comments[0].comment;
        assert.contains(comment, 'Provider outage (zai/glm-5.3-flash, kimi-for-coding, 500, 429) — reset for retry',
            'the comment names the model list and the codes');
        assert.notContains(comment.toLowerCase(), 'rate limit',
            'the comment must not blame a rate limit when the cause was a 500');
    });

    test('UT-4b: no-changes site → the honest outage comment too', function () {
        var loaded = loadForMissingResponseResume({
            gitMock: noChangesGitCommandMock('TS-1124', 'ai/TS-1124'),
            wrapperImpl: function () {
                throw new Error('Command failed (exit code 124): timed out');
            }
        });

        var caught = null;
        try {
            loaded.mod.action({
                ticket: { key: 'TS-1124', fields: { summary: 'outage, no changes', description: '', labels: [] } },
                metadata: { contextId: 'story_development' },
                customParams: {},
                currentCliErrorMessage: GH1121_OUTAGE_LOG,
                response: ''
            });
        } catch (e) {
            caught = e;
        }

        assert.ok(caught && caught.interruptedReset === true);
        var comment = loaded.comments[0].comment;
        assert.contains(comment, 'Provider outage (zai/glm-5.3-flash, kimi-for-coding, 500, 429) — reset for retry');
        assert.notContains(comment.toLowerCase(), 'rate limit');
    });

    test('UT-5 (AC6): providerTransientBackoffSec is honored before the resume', function () {
        var state = { files: null };
        var loaded = loadForMissingResponseResume({
            gitMock: committedWorkGitMock('ai/TS-1125', ''),
            wrapperImpl: function () {
                state.files['outputs/response.md'] = '### What changed\n- Landed.\n';
                return '';
            }
        });
        state.files = loaded.files;

        loaded.mod.action({
            ticket: { key: 'TS-1125', fields: { summary: 'configured backoff', description: '', labels: [] } },
            metadata: { contextId: 'sm_story_development' },
            customParams: { providerTransientBackoffSec: 7 },
            currentCliErrorMessage: GH1121_OUTAGE_LOG,
            response: ''
        });

        var sleepIdx = firstIndexOfEvent(loaded.events, /command:bash -c "sleep 7"/);
        var wrapperIdx = firstIndexOfEvent(loaded.events, /command:.*run-agent\.sh/);
        assert.ok(sleepIdx !== -1, 'the configured 7s backoff is issued: ' + JSON.stringify(loaded.commands));
        assert.ok(sleepIdx < wrapperIdx, 'the configured backoff precedes the wrapper');
    });

    test('REG-1 (I1): a 403/quota chain fixture parks the lane — NO outage resume, NO reset', function () {
        var loaded = loadForMissingResponseResume({
            gitMock: committedWorkGitMock('ai/TS-1126', '')
        });

        var caught = null;
        try {
            loaded.mod.action({
                ticket: { key: 'TS-1126', fields: { summary: 'quota wall', description: '', labels: [] } },
                metadata: { contextId: 'sm_story_development' },
                customParams: {},
                currentCliErrorMessage: 'z.ai glm-5.3-flash answered 403 "weekly (7-day) usage limit"; attempt 429 rate limited; Provider chain exhausted: 2 of 2',
                response: ''
            });
        } catch (e) {
            caught = e;
        }

        assert.ok(caught && caught.quotaPark === true,
            'quota evidence keeps priority — the leg parks (gh-1087), it never resumes');
        assert.equal(wrapperCommandCount(loaded.commands), 0, 'no resume against a quota wall');
        assert.deepEqual(loaded.movedTo, [], 'the park never resets the ticket');
    });

});

suite('prompts/bash_tools.md > B7 hung-job disposal rule (gh-775 AC1)', function () {
    var bashTools = file_read({ path: 'prompts/bash_tools.md' });

    test('BGJOBS chain ends with the B7 hung-job disposal node', function () {
        assert.ok(bashTools, 'prompts/bash_tools.md is readable');
        assert.contains(bashTools, 'B1 --> B2 --> B3 --> B4 --> B5 --> B6 --> B7',
            'the disposal node extends the BGJOBS chain');
        assert.contains(bashTools, 'B7[');
    });

    test('B7 carries the disposal semantics: stop the hung job, note it, finish the deliverable', function () {
        var b7 = bashTools.substring(bashTools.indexOf('B7['));
        b7 = b7.substring(0, b7.indexOf('"]') + 2);
        assert.contains(b7, 'B6 covers a job still making progress',
            'B7 cross-references B6 so in-flight (preserve) vs no-progress (hung) cannot be read as contradictory');
        assert.contains(b7, 'bash_job stop', 'names the disposal command');
        assert.contains(b7, 'outputs/response.md', 'the deliverable must still be written');
        assert.contains(b7, 'MOVE ON', 'the agent must not hold the deliverable hostage');
        assert.contains(b7, 'validation CI', 'PR CI is the stated safety net');
    });

    test('mermaid graph stays syntactically valid (balanced fences, flowchart header)', function () {
        var fences = bashTools.match(/```/g) || [];
        assert.equal(fences.length, 2, 'exactly one fenced mermaid block');
        assert.contains(bashTools, '```mermaid\nflowchart TD');
    });

});

suite('developTicketAndCreatePR > ado tracker provider', function () {
    test('failure reset goes through ado_* tools and never a jira_* tool', function () {
        var calls = [];
        var mod = loadDevelopTicketAndCreatePR({
            cli_execute_command: function (args) {
                if (args.command.indexOf('gh pr list --head ai/55') === 0) return '';
                if (args.command === 'git config user.name "AI Teammate"') throw new Error('git config failed');
                return '';
            },
            ado_add_work_item_comment: function (a) { calls.push(['comment', a]); },
            ado_move_to_state: function (a) { calls.push(['move', a]); },
            ado_remove_work_item_label: function (a) { calls.push(['rm', a]); },
            jira_post_comment: function() { throw new Error('jira_* must not be called on ado'); },
            jira_move_to_status: function() { throw new Error('jira_* must not be called on ado'); },
            jira_remove_label: function() { throw new Error('jira_* must not be called on ado'); },
            jira_add_label: function() { throw new Error('jira_* must not be called on ado'); },
            jira_assign_ticket_to: function() { throw new Error('jira_* must not be called on ado'); },
        });
        var result = mod.action({
            ticket: { key: '55', fields: { summary: 'x', description: '', labels: [] } },
            metadata: { contextId: 'sm_bug_development' },
            customParams: { trackerProvider: 'ado', removeLabel: 'sm_bug_development_triggered' }
        });
        assert.equal(result.path, 'development-reset-for-retry');
        assert.ok(calls.some(function (c) { return c[0] === 'comment' && c[1].id === '55'; }));
        assert.ok(calls.some(function (c) { return c[0] === 'move' && c[1].id === '55' && c[1].state === 'Ready For Development'; }));
        assert.equal(calls.filter(function (c) { return c[0] === 'rm'; }).length, 2);
    });
});

// ── gh-912: branch-name collision detection decides on ref lines ─────────────
// generateUniqueBranchName probes the remote with a glob ls-remote and used to
// branch on capture non-emptiness — a `warning: redirecting to …` line
// (central-mode insteadOf origin, git ≥ 2.54) read as "name taken" and forced
// a bogus _1 suffix onto the first run of every ticket.

suite('developTicketAndCreatePR.generateUniqueBranchName — warning-only ls-remote capture (gh-912)', function() {

    var WARNING = 'warning: redirecting to https://git.example.com/\n';

    function nameProbeMock(capture) {
        return {
            cli_execute_command: function(args) {
                var command = args && args.command;
                if (command === 'git branch --list "*feature/PROJ-1*"') return '';
                if (command === 'git ls-remote --heads origin "feature/PROJ-1*"') return capture;
                return '';
            }
        };
    }

    test('warning-only capture → base name is free, no _1 suffix', function() {
        var mod = loadDevelopTicketAndCreatePRWithRealGitHelpers(nameProbeMock(WARNING));

        var name = mod.generateUniqueBranchName('feature', 'PROJ-1');

        assert.equal(name, 'feature/PROJ-1',
            'stderr noise must never be read as an existing branch — got suffix: ' + name);
    });

    test('a real matching ref line still forces the _1 suffix (warning + ref, both orders)', function() {
        var refLine = '9a7e2aec9a7e2aec9a7e2aec9a7e2aec9a7e2aec\trefs/heads/feature/PROJ-1';
        [WARNING + refLine, refLine + '\n' + WARNING.replace('\n', '')].forEach(function(capture) {
            var mod = loadDevelopTicketAndCreatePRWithRealGitHelpers(nameProbeMock(capture));

            var name = mod.generateUniqueBranchName('feature', 'PROJ-1');

            assert.equal(name, 'feature/PROJ-1_1',
                'a real existing branch must still trigger the collision suffix, got: ' + name);
        });
    });

});

// ── gh-930: outcome characterization for the whole leg ───────────────────────
// Pins the observable outcomes of every action() path (result shape, tracker
// side effects, non-fatal vs fatal) BEFORE the function is decomposed into
// helpers. These tests must pass unchanged before and after the refactor.
var realPrHelperShared = null;
function realPrHelperForOutcomes() {
    if (!realPrHelperShared) {
        // file_write/file_delete: the PR body temp file is written through
        // dmtools globals — absent in the node harness unless stubbed here.
        realPrHelperShared = loadModule('js/common/pullRequest.js', makeRequire({
            './common/commentMarkup.js': commentMarkupModule,
            './mergeState.js': loadModule('js/common/mergeState.js')
        }), {
            file_write: function () { },
            file_delete: function () { }
        });
    }
    return realPrHelperShared;
}

// Loader with overridable gates, scm, response.md and telemetry stubs.
function loadForOutcomePinning(mocks, opts) {
    opts = opts || {};
    var autoStartCalls = { review: [], smIdle: 0 };
    var telemetry = { cache: 0, tokenUsage: [] };
    var loaderConfigLoader = opts.scm
        ? Object.assign({}, configLoaderModule, { createScm: function () { return opts.scm; } })
        : configLoaderModule;
    var mod = (function (_m) { return loadModule('js/developTicketAndCreatePR.js', makeRequire(Object.assign({}, {
            './common/toolchainSummary.js': { withToolchainLine: stubToolchainLine },
            './common/jiraHelpers.js': { extractTicketKey: function (key) { return key; } },
            './common/pullRequest.js': realPrHelperForOutcomes(),
            './common/submodules.js': { pushManagedSubmodules: function () { } },
            './common/feedbackLoop.js': Object.assign({
                runQualityGates: function () { return { success: true }; },
                runPolicyGates: function () { return { success: true }; },
                runPostPublishGates: function () { return { success: true }; },
                resumeAgent: function () { return { attempted: false, reason: 'attempts-exhausted' }; },
                resumeOnceForMissingResponse: function () { return { attempted: false, reason: 'disabled' }; }
            }, opts.feedbackLoop || {}),
            './common/autoStart.js': {
                triggerSmIfIdle: function () { autoStartCalls.smIdle++; },
                triggerConfiguredWorkflowForTicket: function (o) {
                    if (opts.reviewThrows) throw new Error('workflow trigger API down');
                    autoStartCalls.review.push(o); return true;
                }
            },
            './common/outputFiles.js': {
                readOutputFile: function () { return opts.responseMd === undefined ? null : opts.responseMd; },
                // gh-1301: ask-mode seam — needsInputMd flips outputs/needs-input.md.
                hasOutputFile: function () { return !!opts.needsInputMd; }
            },
            './common/needsInput.js': loadModule('js/common/needsInput.js'),
            // gh-1435: the dev leg now requires the developmentMode resolver — real module,
            // same loadModule pattern as needsInput above.
            './common/developmentMode.js': loadModule('js/common/developmentMode.js'),
            './common/developmentModeAdaptive.js': developmentModeAdaptiveShared,
            './common/developmentModePlan.js': developmentModePlanShared,
            './cacheToReleases.js': {
                action: function () { telemetry.cache++; }
            },
            './common/gitStaging.js': gitStagingModule,
            './common/quotaCircuitBreaker.js': quotaBreakerModule,
            './configLoader.js': loaderConfigLoader,
            './config.js': configModule,
            './common/tokenUsageComment.js': {
                postTokenUsageComments: function (k, o) {
                    if (opts.tokenUsageThrows) throw new Error('token usage provider down');
                    telemetry.tokenUsage.push({ ticketKey: k, options: o });
                },
                customParamsOf: function () { return {}; }
            },
            './common/commentMarkup.js': commentMarkupModule
        }, { './common/trackers.js': trackersWith(_m), './common/trackerSlot.js': trackerSlotWith(_m) })), _m); })(Object.assign({
            cli_execute_command: function () { return ''; },
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_remove_label: function () { },
            jira_add_label: function () { },
            jira_assign_ticket_to: function () { },
            file_write: function () { },
            file_delete: function () { }
        }, mocks || {}));
    return { mod: mod, autoStartCalls: autoStartCalls, telemetry: telemetry };
}

suite('developTicketAndCreatePR > leg outcome characterization (gh-930)', function () {

    test('an already-open PR for the branch is reused — comment + In Review, no git work', function () {
        var comments = [];
        var movedTo = [];
        var commands = [];
        var fakeScm = {
            listPrs: function (state) {
                commands.push('scm.listPrs:' + state);
                return [{
                    number: 41,
                    html_url: 'https://github.com/acme/widgets/pull/41',
                    head: { ref: 'ai/TS-50' }
                }];
            }
        };
        var loaded = loadForOutcomePinning({
            cli_execute_command: function (args) { commands.push(args.command); return ''; },
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); }
        }, { scm: fakeScm });

        var result = loaded.mod.action({
            ticket: { key: 'TS-50', fields: { summary: 'reuse open PR', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {}
        });

        assert.equal(result.success, true);
        assert.equal(result.path, 'pr_already_open');
        assert.equal(result.ticketKey, 'TS-50');
        assert.deepEqual(movedTo, ['In Review']);
        assert.equal(comments.length, 1);
        assert.contains(comments[0].comment, 'PR Already Open');
        assert.contains(comments[0].comment, 'https://github.com/acme/widgets/pull/41');
        assert.ok(!commands.some(function (c) { return c.indexOf('git ') === 0; }),
            'no git work may run when a PR already exists — commands: ' + JSON.stringify(commands));
    });

    test('a stale pr_approved label is removed from the ticket before the leg proceeds', function () {
        var removedLabels = [];
        var comments = [];
        var movedTo = [];
        var caught = null;
        var loaded = loadForOutcomePinning({
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); },
            jira_remove_label: function (args) { removedLabels.push(args.label); }
        }, {});

        try {
            loaded.mod.action({
                ticket: { key: 'TS-51', fields: { summary: 'rework cycle', description: '', labels: ['pr_approved'] } },
                metadata: { contextId: 'story_development' },
                customParams: {}
            });
        } catch (e) { caught = e; }

        assert.deepEqual(removedLabels, ['pr_approved', 'story_development_wip'],
            'pr_approved goes first (stale-review cleanup), the wip label only on the reset path');
        assert.ok(caught && caught.interruptedReset === true,
            'with no work and no response.md the leg throws the interrupted-reset marker (gh-742 contract)');
        assert.deepEqual(movedTo, ['Ready For Development']);
        assert.equal(comments.length, 1);
        assert.contains(comments[0].comment, 'Development Interrupted');
    });

    test('a failed quality gate resets the ticket for retry (comment, no throw)', function () {
        var comments = [];
        var movedTo = [];
        var loaded = loadForOutcomePinning({
            cli_execute_command: committedWorkGitMock('ai/TS-52', ''),
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); }
        }, {
            responseMd: '### What changed\n- Parser fix (`js/parser.js`).\n',
            feedbackLoop: {
                runQualityGates: function () { return { success: false, failedGate: 'unit-tests', error: '3 failing' }; }
            }
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-52', fields: { summary: 'gate fail', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {},
            response: 'ok'
        });

        assert.equal(result.success, true);
        assert.equal(result.path, 'development-reset-for-retry');
        assert.contains(result.error, 'Quality gate failed before development publish');
        assert.contains(result.error, 'unit-tests');
        assert.deepEqual(movedTo, ['Ready For Development']);
        assert.equal(comments.length, 1);
        assert.contains(comments[0].comment, 'Quality Gate');
    });

    test('a failed policy gate resets the ticket for retry (comment, no throw)', function () {
        var comments = [];
        var movedTo = [];
        var loaded = loadForOutcomePinning({
            cli_execute_command: committedWorkGitMock('ai/TS-53', ''),
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); }
        }, {
            responseMd: '### What changed\n- Parser fix (`js/parser.js`).\n',
            feedbackLoop: {
                runPolicyGates: function () { return { success: false, failedGate: 'secrets', error: 'key found' }; }
            }
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-53', fields: { summary: 'policy fail', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {},
            response: 'ok'
        });

        assert.equal(result.path, 'development-reset-for-retry');
        assert.contains(result.error, 'Policy gate failed before development publish');
        assert.contains(result.error, 'secrets');
        assert.deepEqual(movedTo, ['Ready For Development']);
        assert.equal(comments.length, 1);
        assert.contains(comments[0].comment, 'Policy Gate');
    });

    test('a failed post-publish gate without a resume attempt resets the ticket for retry', function () {
        var comments = [];
        var movedTo = [];
        var loaded = loadForOutcomePinning({
            cli_execute_command: committedWorkGitMock('ai/TS-54', ''),
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); }
        }, {
            responseMd: '### What changed\n- Parser fix (`js/parser.js`).\n',
            feedbackLoop: {
                runPostPublishGates: function () {
                    return { success: false, failedGate: 'crap', error: 'regression', resumeAttempted: false };
                }
            }
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-54', fields: { summary: 'post-publish fail', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {},
            response: 'ok'
        });

        assert.equal(result.path, 'development-reset-for-retry');
        assert.contains(result.error, 'Post-publish quality gate failed');
        assert.contains(result.error, 'crap');
        assert.deepEqual(movedTo, ['Ready For Development']);
        assert.equal(comments.length, 1);
        assert.contains(comments[0].comment, 'Post-Publish Quality Gate');
    });

    test('a post-publish gate failure that already resumed re-runs the leg instead of resetting', function () {
        var postPublishCalls = 0;
        var prUrl = 'https://github.com/acme/widgets/pull/54';
        var loaded = loadForOutcomePinning({
            cli_execute_command: committedWorkGitMock('ai/TS-55', prUrl)
        }, {
            responseMd: '### What changed\n- Parser fix (`js/parser.js`).\n',
            feedbackLoop: {
                runPostPublishGates: function () {
                    postPublishCalls++;
                    return postPublishCalls === 1
                        ? { success: false, failedGate: 'quality', error: 'first pass fails', resumeAttempted: true }
                        : { success: true };
                }
            }
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-55', fields: { summary: 'post-publish resume', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {},
            response: 'ok'
        });

        assert.equal(postPublishCalls, 2, 'the leg re-ran once after the resume attempt');
        assert.equal(result.success, true);
        assert.equal(result.prUrl, prUrl);
    });

    test('autoStartReview configured → review workflow triggered, SM not kicked', function () {
        var loaded = loadForOutcomePinning({
            cli_execute_command: committedWorkGitMock('ai/TS-56', 'https://github.com/acme/widgets/pull/56')
        }, {
            responseMd: '### What changed\n- Parser fix (`js/parser.js`).\n'
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-56', fields: { summary: 'auto review', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: { autoStartReview: true, autoStartReviewConfigFile: 'agents/pr_review.json' },
            response: 'ok'
        });

        assert.equal(result.success, true);
        assert.equal(loaded.autoStartCalls.review.length, 1, 'the review workflow is triggered');
        assert.equal(loaded.autoStartCalls.review[0].ticketKey, 'TS-56');
        assert.equal(loaded.autoStartCalls.review[0].label, 'pr_review');
        assert.equal(loaded.autoStartCalls.review[0].configFile, 'agents/pr_review.json');
        assert.equal(loaded.autoStartCalls.smIdle, 0, 'the SM kicker is skipped while review was started');
    });

    test('a failing autoStartReview trigger is non-fatal — the leg stays green and the SM kicker runs', function () {
        var loaded = loadForOutcomePinning({
            cli_execute_command: committedWorkGitMock('ai/TS-61', 'https://github.com/acme/widgets/pull/61')
        }, {
            responseMd: '### What changed\n- Parser fix (`js/parser.js`).\n',
            reviewThrows: true
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-61', fields: { summary: 'trigger fails', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: { autoStartReview: true, autoStartReviewConfigFile: 'agents/pr_review.json' },
            response: 'ok'
        });

        assert.equal(result.success, true);
        assert.equal(result.prUrl, 'https://github.com/acme/widgets/pull/61');
        assert.equal(loaded.autoStartCalls.review.length, 0);
        assert.equal(loaded.autoStartCalls.smIdle, 1);
    });

    test('no autoStartReview config → the SM kicker runs instead', function () {
        var loaded = loadForOutcomePinning({
            cli_execute_command: committedWorkGitMock('ai/TS-58', 'https://github.com/acme/widgets/pull/58')
        }, {
            responseMd: '### What changed\n- Parser fix (`js/parser.js`).\n'
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-58', fields: { summary: 'no auto review', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {},
            response: 'ok'
        });

        assert.equal(result.success, true);
        assert.equal(loaded.autoStartCalls.review.length, 0);
        assert.equal(loaded.autoStartCalls.smIdle, 1);
    });

    test('autoStartReview without a config file is not started — SM kicker runs instead', function () {
        var loaded = loadForOutcomePinning({
            cli_execute_command: committedWorkGitMock('ai/TS-62', 'https://github.com/acme/widgets/pull/62')
        }, {
            responseMd: '### What changed\n- Parser fix (`js/parser.js`).\n'
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-62', fields: { summary: 'no review config', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: { autoStartReview: true },
            response: 'ok'
        });

        assert.equal(result.success, true);
        assert.equal(result.prUrl, 'https://github.com/acme/widgets/pull/62');
        assert.equal(loaded.autoStartCalls.review.length, 0,
            'no config file — the review workflow must not be triggered');
        assert.equal(loaded.autoStartCalls.smIdle, 1);
    });

    test('autoStartReview with a failing stale-pr_approved cleanup is skipped — SM kicker runs', function () {
        var loaded = loadForOutcomePinning({
            cli_execute_command: committedWorkGitMock('ai/TS-59', 'https://github.com/acme/widgets/pull/59'),
            jira_remove_label: function () { throw new Error('tracker down'); }
        }, {
            responseMd: '### What changed\n- Parser fix (`js/parser.js`).\n'
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-59', fields: { summary: 'cleanup failed', description: '', labels: ['pr_approved'] } },
            metadata: { contextId: 'story_development' },
            customParams: { autoStartReview: true, autoStartReviewConfigFile: 'agents/pr_review.json' },
            response: 'ok'
        });

        assert.equal(result.success, true);
        assert.equal(result.prUrl, 'https://github.com/acme/widgets/pull/59', 'the leg runs to PR creation');
        assert.equal(loaded.autoStartCalls.review.length, 0,
            'review must not be auto-started while pr_approved survived the cleanup');
        assert.equal(loaded.autoStartCalls.smIdle, 1);
    });

    test('success tail assigns the initiator, labels, strips wip and posts telemetry (telemetry failures non-fatal)', function () {
        var assigned = [];
        var addedLabels = [];
        var removedLabels = [];
        var loaded = loadForOutcomePinning({
            cli_execute_command: committedWorkGitMock('ai/TS-57', 'https://github.com/acme/widgets/pull/57'),
            jira_assign_ticket_to: function (a) { assigned.push(a); },
            jira_add_label: function (a) { addedLabels.push(a.label); },
            jira_remove_label: function (a) { removedLabels.push(a.label); }
        }, {
            responseMd: '### What changed\n- Parser fix (`js/parser.js`).\n',
            tokenUsageThrows: true
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-57', fields: { summary: 'success tail', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {},
            initiator: 'initiator-1',
            response: 'ok'
        });

        assert.equal(result.success, true);
        assert.equal(result.branchName, 'ai/TS-57');
        assert.equal(result.prUrl, 'https://github.com/acme/widgets/pull/57');
        assert.contains(result.message, 'developed, committed, and PR created');
        assert.deepEqual(assigned, [{ key: 'TS-57', accountId: 'initiator-1' }]);
        assert.ok(addedLabels.indexOf('ai_developed') !== -1, 'ai_developed label added');
        assert.ok(removedLabels.indexOf('story_development_wip') !== -1, 'wip label removed');
        assert.equal(loaded.telemetry.cache, 1, 'cacheToReleases ran exactly once');
        assert.equal(loaded.telemetry.tokenUsage.length, 0, 'a throwing token-usage provider is non-fatal');
    });

    test('a resume leg that reaches PR creation strips the stale ai_questions_asked label (gh-1301)', function () {
        var removedLabels = [];
        var loaded = loadForOutcomePinning({
            cli_execute_command: committedWorkGitMock('ai/TS-1305', 'https://github.com/acme/widgets/pull/1305'),
            jira_remove_label: function (a) { removedLabels.push(a.label); }
        }, {
            responseMd: '### What changed\n- Parser fix (`js/parser.js`).\n'
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-1305', fields: { summary: 'resume after ask round-trip', description: '', labels: ['ai_questions_asked'] } },
            metadata: { contextId: 'story_development' },
            customParams: {},
            response: 'ok'
        });

        assert.equal(result.success, true);
        assert.ok(removedLabels.indexOf('ai_questions_asked') !== -1,
            'the label from the earlier ask round-trip must not gate the reviewer hand-off forever');
    });

    test('the no-changes outcome also strips a stale ai_questions_asked label (gh-1301)', function () {
        var removedLabels = [];
        var loaded = loadForOutcomePinning({
            cli_execute_command: noChangesGitCommandMock('TS-1306', 'ai/TS-1306'),
            jira_remove_label: function (a) { removedLabels.push(a.label); }
        }, {
            responseMd: '### Analysis\nNo changes were required.\n'
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-1306', fields: { summary: 'no changes after ask round-trip', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {},
            response: 'analysis only'
        });

        assert.equal(result.success, true);
        assert.ok(removedLabels.indexOf('ai_questions_asked') !== -1,
            'the no-changes terminal proceeds past ask-mode — the stale label goes with it');
    });

    test('token usage provider records the comment with the initiator context', function () {
        var loaded = loadForOutcomePinning({
            cli_execute_command: committedWorkGitMock('ai/TS-60', 'https://github.com/acme/widgets/pull/60'),
            jira_assign_ticket_to: function () { }
        }, {
            responseMd: '### What changed\n- Parser fix (`js/parser.js`).\n'
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-60', fields: { summary: 'token usage', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {},
            initiator: 'initiator-2',
            response: 'ok'
        });

        assert.equal(result.success, true);
        assert.equal(loaded.telemetry.tokenUsage.length, 1);
        assert.equal(loaded.telemetry.tokenUsage[0].ticketKey, 'TS-60');
        assert.equal(loaded.telemetry.tokenUsage[0].options.initiator, 'initiator-2');
    });

    // Push-rejection mock: initial push rejected; the first N force pushes
    // (performGitOperations retries internally once) rejected too, later ones succeed.
    function pushRejectedGitMock(branchName, prUrl, opts) {
        opts = opts || {};
        var forceRejections = opts.forceRejections === undefined ? 1 : opts.forceRejections;
        var forceCount = 0;
        var inner = committedWorkGitMock(branchName, prUrl, opts);
        return function (args) {
            var command = args.command;
            if (command === 'git push -u origin ' + branchName) {
                return 'error: failed to push some refs — rejected (non-fast-forward)';
            }
            if (command === 'git push -u origin ' + branchName + ' --force') {
                forceCount++;
                if (forceCount <= forceRejections) {
                    return 'remote rejected: GH013: push declined';
                }
                return '';
            }
            return inner(args);
        };
    }

    test('a rejected push is retried with force after the agent fix — the leg continues to PR', function () {
        var prUrl = 'https://github.com/acme/widgets/pull/71';
        var commands = [];
        var written = [];
        var git = pushRejectedGitMock('ai/TS-70', prUrl);
        var loaded = loadForOutcomePinning({
            cli_execute_command: function (args) {
                commands.push(args.command);
                return git(args);
            },
            file_write: function (args) { written.push(args.path); }
        }, {
            responseMd: '### What changed\n- Parser fix (`js/parser.js`).\n'
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-70', fields: { summary: 'push rejected then fixed', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {},
            response: 'ok'
        });

        assert.equal(result.success, true);
        assert.equal(result.prUrl, prUrl,
            'the leg must reach PR creation after the force-push fix — result: ' + JSON.stringify(result) +
            '; forces: ' + JSON.stringify(commands.filter(function (c) { return c.indexOf('git push') === 0; })));
        assert.ok(commands.some(function (c) { return c.indexOf('git push -u origin ai/TS-70 --force') === 0; }),
            'the force-push retry must run — commands: ' + JSON.stringify(commands));
        assert.ok(written.indexOf('input/TS-70/push_error.md') !== -1,
            'the agent-facing push_error.md must be written before the retry — written: ' + JSON.stringify(written));
    });

    test('a push that stays rejected after the retry resets the ticket for retry', function () {
        var comments = [];
        var movedTo = [];
        var loaded = loadForOutcomePinning({
            cli_execute_command: pushRejectedGitMock('ai/TS-72', '', { forceRejections: 99 }),
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); }
        }, {
            responseMd: '### What changed\n- Parser fix (`js/parser.js`).\n'
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-72', fields: { summary: 'push stays rejected', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {},
            response: 'ok'
        });

        assert.equal(result.success, true);
        assert.equal(result.path, 'development-reset-for-retry');
        assert.contains(result.error, 'Git push failed even after retry:');
        assert.contains(result.error, 'Push still rejected after agent fix');
        assert.deepEqual(movedTo, ['Ready For Development']);
        assert.equal(comments.length, 1);
        assert.contains(comments[0].comment, 'Git Push (after retry)');
    });

    test('a gate-fix push that stays rejected resets the ticket through the gate-fix recovery seam', function () {
        // The INITIAL publish push lands; the gate-fix push (after green
        // gates) stays rejected — recoverGitOutcome(GATE_FIX_GIT_STAGES) must
        // surface the reset result through stageOutcomeOf instead of throwing.
        var comments = [];
        var movedTo = [];
        var branchName = 'ai/TS-74';
        var plainPushes = 0;
        var inner = committedWorkGitMock(branchName, '');
        var loaded = loadForOutcomePinning({
            cli_execute_command: function (args) {
                var command = args.command;
                if (command === 'git push -u origin ' + branchName) {
                    plainPushes++;
                    if (plainPushes === 1) return ''; // initial publish push lands
                    return 'error: failed to push some refs — rejected (non-fast-forward)';
                }
                if (command === 'git push -u origin ' + branchName + ' --force') {
                    return 'remote rejected: GH013: push declined';
                }
                return inner(args);
            },
            file_write: function () { },
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); }
        }, {
            responseMd: '### What changed\n- Parser fix (`js/parser.js`).\n'
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-74', fields: { summary: 'gate-fix push rejected', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {},
            response: 'ok'
        });

        assert.equal(result.success, true);
        assert.equal(result.path, 'development-reset-for-retry');
        assert.contains(result.error, 'Gate fix push failed even after retry:');
        assert.deepEqual(movedTo, ['Ready For Development']);
        assert.equal(comments.length, 1);
        assert.contains(comments[0].comment, 'Gate Fix Git Push');
    });

    test('a resumable push failure re-runs the leg once before falling back to the reset', function () {
        var resumeCalls = 0;
        var loaded = loadForOutcomePinning({
            cli_execute_command: pushRejectedGitMock('ai/TS-73', '', { forceRejections: 99 })
        }, {
            responseMd: '### What changed\n- Parser fix (`js/parser.js`).\n',
            feedbackLoop: {
                resumeAgent: function () {
                    resumeCalls++;
                    return { attempted: resumeCalls === 1, reason: resumeCalls === 1 ? 'resumed' : 'attempts-exhausted' };
                }
            }
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-73', fields: { summary: 'push failure resume', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {},
            response: 'ok'
        });

        assert.equal(resumeCalls, 2, 'the wrapper is re-invoked once, then the attempts are exhausted');
        assert.equal(result.path, 'development-reset-for-retry');
    });

});

// ── gh-1003: performGitOperations extraction ─────────────────────────
// The CRAP refactor (gh-1003) splits pure parse/detect helpers out of
// performGitOperations (CC 29, CRAP 144.6). These tests pin the helpers'
// behaviour directly and characterize the previously-uncovered commit/push/
// verify tail through the full action() flow.
suite('developTicketAndCreatePR > performGitOperations helpers (gh-1003)', function () {

    test('sanitizeCommitMessage keeps plain messages and escapes shell metacharacters', function () {
        var mod = loadDevelopTicketAndCreatePR({});
        assert.equal(typeof mod.sanitizeCommitMessage, 'function',
            'gh-1003 extracts the commit-message sanitizer for direct characterization');
        assert.equal(mod.sanitizeCommitMessage('gh-1003 Work on TS-1'), 'gh-1003 Work on TS-1');
        assert.equal(mod.sanitizeCommitMessage('say "hi"'), 'say \\"hi\\"');
        assert.equal(mod.sanitizeCommitMessage('a>b|c;d`e$f\ng'), 'a b c d e f g',
            'shell metacharacters become spaces, whitespace collapses');
        assert.equal(mod.sanitizeCommitMessage('  x\ny\tz  '), 'x y z',
            'newlines/tabs collapse into single spaces and the result is trimmed');
    });

    test('parseAheadCount parses rev-list counts and defaults junk to zero', function () {
        var mod = loadDevelopTicketAndCreatePR({});
        assert.equal(typeof mod.parseAheadCount, 'function',
            'gh-1003 extracts the ahead-count parser for direct characterization');
        assert.equal(mod.parseAheadCount('2'), 2);
        assert.equal(mod.parseAheadCount(' 3\n'), 3);
        assert.equal(mod.parseAheadCount('0'), 0);
        assert.equal(mod.parseAheadCount(''), 0);
        assert.equal(mod.parseAheadCount('abc'), 0);
        assert.equal(mod.parseAheadCount(undefined), 0);
        assert.equal(mod.parseAheadCount(null), 0);
    });

    test('hasStagedChanges treats blank or missing diff-stat as nothing staged', function () {
        var mod = loadDevelopTicketAndCreatePR({});
        assert.equal(typeof mod.hasStagedChanges, 'function',
            'gh-1003 extracts the staged-changes predicate for direct characterization');
        assert.equal(mod.hasStagedChanges(' js/foo.js | 2 +-\n 1 file changed'), true);
        assert.equal(mod.hasStagedChanges(' '), false);
        assert.equal(mod.hasStagedChanges(''), false);
        assert.equal(mod.hasStagedChanges(null), false);
        assert.equal(mod.hasStagedChanges(undefined), false);
    });

    test('detectPushFailure: a thrown push fails, soft-rejection markers fail, clean output passes', function () {
        var mod = loadDevelopTicketAndCreatePR({});
        assert.equal(typeof mod.detectPushFailure, 'function',
            'gh-1003 extracts the push-failure detector for direct characterization');
        var markers = ['remote rejected', 'GH013', 'error: failed to push', 'push declined', 'non-fast-forward', 'rejected'];
        for (var i = 0; i < markers.length; i++) {
            assert.equal(mod.detectPushFailure('remote: ' + markers[i] + ' (more text)', false), true,
                'marker must be detected: ' + markers[i]);
        }
        assert.equal(mod.detectPushFailure('GH013 + non-fast-forward in one output', false), true,
            'multi-marker output still fails (loop case)');
        assert.equal(mod.detectPushFailure('Everything up-to-date', false), false);
        assert.equal(mod.detectPushFailure('Everything up-to-date', true), true,
            'thrown push short-circuits true before the marker scan');
        assert.equal(mod.detectPushFailure(undefined, true), true,
            'thrown push stays true even without output (original || chain short-circuit)');
        assert.throws(function () { mod.detectPushFailure(undefined, false); },
            'undefined output without a thrown exception throws, exactly like the original indexOf chain');
    });

    test('branchMissingOnRemote detects a missing refs/heads entry', function () {
        var mod = loadDevelopTicketAndCreatePR({});
        assert.equal(typeof mod.branchMissingOnRemote, 'function',
            'gh-1003 extracts the remote-branch presence probe for direct characterization');
        assert.equal(mod.branchMissingOnRemote('abc123\trefs/heads/ai/TS-9', 'ai/TS-9'), false);
        assert.equal(mod.branchMissingOnRemote('', 'ai/TS-9'), true);
        assert.equal(mod.branchMissingOnRemote(undefined, 'ai/TS-9'), true);
        assert.equal(mod.branchMissingOnRemote('abc123\trefs/heads/main', 'ai/TS-9'), true);
    });

    // Full-flow git mock for the commit/push/verify tail: staged changes are
    // present (diff --cached --stat non-empty), so performGitOperations takes
    // the commit path instead of the nothing-staged path the other mocks drive.
    // Respond closure factory: throws the precomputed failure when set,
    // otherwise returns the canned value — keeps every respond closure
    // operator-free (gh-1003 CRAP ratchet measures test helpers too).
    function throwOrReturn(err, value) {
        return function () {
            if (err) {
                throw err;
            }
            return value;
        };
    }

    function gh1003CommitPathMock(branchName, prUrl, opts) {
        opts = opts || {};
        // Precompute every variant payload so the respond closures stay
        // operator-free — the CRAP ratchet measures test helpers too and
        // nested-closure complexity aggregates into the factory (gh-1003).
        var statOutput = ' js/foo.js | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)\n';
        var notIgnoredProbe = new Error('Command execution failed (exit code 1)');
        var commitFailure = null;
        var pushFailure = null;
        var pushOutput = '';
        var branchRefLine = 'abc123\trefs/heads/' + branchName;
        if (opts.commitThrows) {
            commitFailure = new Error('cannot run git commit');
        }
        if (opts.pushThrows) {
            // Note: retryAfterPushFailure recognizes only 'remote rejected' /
            // 'GH013' / 'error: failed to push' / 'push declined' — a thrown
            // message containing one of those keeps the retry honest; a bare
            // 'non-fast-forward' would make the force-retry read as success
            // (pre-existing behaviour).
            pushFailure = new Error('remote rejected (non-fast-forward), index packed failed');
        }
        if (opts.pushError) {
            pushOutput = opts.pushError;
        }
        var mergeBaseFailure = null;
        if (opts.mergeBaseThrows) {
            mergeBaseFailure = new Error('no merge base');
        }
        if (opts.branchOnRemote === false) {
            branchRefLine = '';
        }
        var table = [
            { match: 'gh pr list --head ' + branchName, respond: function () { return ''; } },
            { match: 'git branch --show-current', respond: function () { return branchName; } },
            { match: 'git ls-files -- ', respond: function () { return ''; } },
            { match: 'git check-ignore', respond: function () { throw notIgnoredProbe; } },
            { match: 'git add . --', respond: function () { return ''; } },
            { match: 'git diff --cached --stat', respond: function () { return statOutput; } },
            { match: 'git commit', respond: throwOrReturn(commitFailure, '') },
            { match: 'git rev-list --count', respond: function () { return '0'; } },
            { match: 'git fetch', respond: function () { return ''; } },
            { match: 'git rev-parse origin/', respond: function () { return 'basesha123'; } },
            { match: 'git merge-base', respond: throwOrReturn(mergeBaseFailure, 'basesha123') },
            { match: 'git push', respond: throwOrReturn(pushFailure, pushOutput) },
            { match: 'git ls-remote --heads origin main', respond: function () { return 'sha9\trefs/heads/main'; } },
            { match: 'git ls-remote --heads origin ' + branchName, respond: function () { return branchRefLine; } },
            { match: 'gh pr create', respond: function () { return prUrl; } }
        ];
        return dispatchGitMock(table);
    }

    // Shared first-prefix-match dispatcher for table-driven git mocks —
    // hoisted so its loop does not aggregate into the factory's CRAP (gh-1003).
    function dispatchGitMock(table) {
        return function (args) {
            var command = args.command;
            for (var i = 0; i < table.length; i++) {
                if (command.indexOf(table[i].match) === 0) {
                    return table[i].respond();
                }
            }
            return '';
        };
    }

    function runCommitPathAction(opts, prUrl) {
        var movedTo = [];
        var comments = [];
        var loaded = loadForPrTail({
            cli_execute_command: gh1003CommitPathMock('ai/TS-40', prUrl || '', opts),
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); },
            jira_remove_label: function () { }
        }, { responseMd: '### What changed\n- Fixed the parser.\n' });
        var caught = null;
        var result = null;
        try {
            result = loaded.mod.action({
                ticket: { key: 'TS-40', fields: { summary: 'commit path', description: '', labels: [] } },
                metadata: { contextId: 'sm_story_development' },
                customParams: {},
                response: '### What changed\n- Fixed the parser.\n'
            });
        } catch (e) {
            caught = e;
        }
        return { result: result, caught: caught, movedTo: movedTo, comments: comments };
    }

    test('commit path + soft-rejected push (GH013 text, exit 0) → push-failure reset for retry, no PR, no silent green', function () {
        var run = runCommitPathAction({ pushError: 'remote rejected (GH013: push declined, non-fast-forward)' });
        assert.equal(run.caught, null, 'a retryable push failure must not fail the run RED');
        assert.equal(run.result.path, 'development-reset-for-retry',
            'soft-rejected push lands in the retryable reset path');
        assert.deepEqual(run.movedTo, ['Ready For Development']);
        assert.equal(run.comments.length, 1, 'the push-failure stage comment is posted');
        assert.contains(run.comments[0].comment, 'Push');
    });

    test('commit path + thrown push (non-fast-forward exception) → same push-failure reset for retry', function () {
        var run = runCommitPathAction({ pushThrows: true });
        assert.equal(run.caught, null);
        assert.equal(run.result.path, 'development-reset-for-retry');
        assert.deepEqual(run.movedTo, ['Ready For Development']);
    });

    test('commit path + push ok + branch missing on remote → push-failure reset (branch was not found after push)', function () {
        var run = runCommitPathAction({ branchOnRemote: false });
        assert.equal(run.caught, null);
        assert.equal(run.result.path, 'development-reset-for-retry');
        assert.deepEqual(run.movedTo, ['Ready For Development']);
    });

    test('commit path + merge sync failure (no merge base) → leg fails RED with gitOperationsFailure marker', function () {
        // syncBranchWithBase (real prHelper) returns its unrecoverable failure
        // when HEAD has no merge base with origin/main: merge-base keeps
        // failing (even after the deepen fetches) → isMergeSyncFailure.
        var movedTo = [];
        var loaded = loadForPrTail({
            cli_execute_command: gh1003CommitPathMock('ai/TS-41', '', { mergeBaseThrows: true }),
            jira_post_comment: function () { },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); },
            jira_remove_label: function () { }
        }, { responseMd: '### What changed\n- Fixed.\n' });
        var caught = null;
        try {
            loaded.mod.action({
                ticket: { key: 'TS-41', fields: { summary: 'sync failure', description: '', labels: [] } },
                metadata: { contextId: 'sm_story_development' },
                customParams: {},
                response: '### What changed\n- Fixed.\n'
            });
        } catch (e) {
            caught = e;
        }
        assert.ok(caught, 'an unrecoverable merge-sync failure must fail the run RED');
        assert.equal(caught && caught.gitOperationsFailure, true,
            'thrown error carries the gitOperationsFailure marker');
        assert.deepEqual(movedTo, ['Ready For Development'],
            'ticket is still reset for retry before the leg fails');
    });

    test('commit path + git commit throws → generic git-operations failure fails the run RED (marked)', function () {
        var run = runCommitPathAction({ commitThrows: true });
        assert.ok(run.caught, 'an unexpected git failure must fail the run RED');
        assert.equal(run.caught && run.caught.gitOperationsFailure, true,
            'thrown error carries the gitOperationsFailure marker');
        assert.deepEqual(run.movedTo, ['Ready For Development'],
            'ticket is still reset for retry before the leg fails');
    });
});

// ── gh-1190: performPushOnly/action seam split — helper characterization ─────

suite('developTicketAndCreatePR > push-only seam helpers (gh-1190)', function () {

    function loadWithRealPrHelper(mocks) {
        return loadDevelopTicketAndCreatePRWithRealGitHelpers(Object.assign({
            file_write: function () { }
        }, mocks));
    }

    test('isHardPushRejection matches exactly the four hard markers', function () {
        var mod = loadWithRealPrHelper({});
        assert.equal(mod.isHardPushRejection('! [remote rejected] main -> main (protection)'), true);
        assert.equal(mod.isHardPushRejection('gh: GH013: Push protection declined the push'), true);
        assert.equal(mod.isHardPushRejection('error: failed to push some refs'), true);
        assert.equal(mod.isHardPushRejection('push declined due to repository rules'), true);
        assert.equal(mod.isHardPushRejection('Everything up-to-date'), false, 'clean output is not a rejection');
        // Soft signals must NOT read as hard rejections — a --force retry is
        // allowed to resolve them.
        assert.equal(mod.isHardPushRejection('non-fast-forward update rejected by tip'), false,
            'a soft non-fast-forward alone is not a hard rejection');
    });

    test('retryForcePushAfterRejection returns null when the force push lands', function () {
        var calls = [];
        var mod = loadWithRealPrHelper({
            cli_execute_command: function (opts) {
                calls.push(opts.command);
                return '';
            }
        });
        var outcome = mod.retryForcePushAfterRejection('ai/PROJ-1');
        assert.equal(outcome, null, 'a clean force retry continues to the verification');
        assert.deepEqual(calls, ['git push -u origin ai/PROJ-1 --force']);
    });

    test('retryForcePushAfterRejection returns the truncated failure result on a hard rejection', function () {
        var mod = loadWithRealPrHelper({
            cli_execute_command: function () {
                throw new Error('remote rejected (x)');
            }
        });
        var outcome = mod.retryForcePushAfterRejection('ai/PROJ-1');
        assert.equal(outcome.success, false);
        assert.equal(outcome.isPushFailure, true);
        assert.ok(outcome.error.indexOf('Push still rejected after force:') === 0, 'error names the force retry');
        assert.ok(outcome.error.indexOf('remote rejected') !== -1, 'the rejection text is carried');
    });

    test('syncBranchWithBaseUsingRunCmd defaults the base to main and routes through prHelper (gh-1250)', function () {
        var calls = [];
        var mod = loadWithRealPrHelper({
            cli_execute_command: function (opts) {
                calls.push(opts.command);
                if (opts.command === 'git rev-parse origin/main') return 'base-sha';
                if (opts.command === 'git merge-base origin/main HEAD') return 'old-sha';
                if (opts.command === 'git status --porcelain --ignore-submodules=dirty') return '';
                return '';
            }
        });
        var withDefault = mod.syncBranchWithBaseUsingRunCmd('ai/PROJ-1', null);
        assert.equal(withDefault.success, true, 'an up-to-date branch syncs cleanly');
        assert.ok(calls.indexOf('git merge --no-edit origin/main') !== -1,
            'a null base falls back to main');
        calls = [];
        var mod2 = loadWithRealPrHelper({
            cli_execute_command: function (opts) {
                calls.push(opts.command);
                if (opts.command === 'git rev-parse origin/develop') return 'base-sha';
                if (opts.command === 'git merge-base origin/develop HEAD') return 'old-sha';
                if (opts.command === 'git status --porcelain --ignore-submodules=dirty') return '';
                return '';
            }
        });
        var withBase = mod2.syncBranchWithBaseUsingRunCmd('ai/PROJ-1', 'develop');
        assert.equal(withBase.success, true);
        assert.ok(calls.indexOf('git merge --no-edit origin/develop') !== -1,
            'an explicit base branch is passed through');
    });

    test('performPushOnly: merge-sync failure short-circuits with isMergeSyncFailure', function () {
        var calls = [];
        var mod = loadWithRealPrHelper({
            cli_execute_command: function (opts) {
                calls.push(opts.command);
                // MERGE_HEAD present → syncBranchWithBase refuses (gh-761).
                if (opts.command === 'git rev-parse --quiet --verify MERGE_HEAD') return '9a7e2aec';
                return '';
            }
        });
        var result = mod.performPushOnly('ai/PROJ-1', 'main');
        assert.equal(result.success, false);
        assert.equal(result.isMergeSyncFailure, true);
        assert.contains(result.error, 'MERGE_HEAD');
        assert.equal(calls.filter(function (c) { return c.indexOf('git push') === 0; }).length, 0,
            'no push may run after a refused merge sync');
    });

    test('performPushOnly: clean push lands, verifies on remote, returns success', function () {
        var calls = [];
        var mod = loadWithRealPrHelper({
            cli_execute_command: function (opts) {
                calls.push(opts.command);
                if (opts.command === 'git rev-parse origin/main') return 'base-sha';
                if (opts.command === 'git merge-base origin/main HEAD') return 'base-sha';
                if (opts.command === 'git status --porcelain --ignore-submodules=dirty') return '';
                if (opts.command === 'git ls-remote --heads origin ai/PROJ-1') {
                    return '0123456789abcdef0123456789abcdef01234567\trefs/heads/ai/PROJ-1\n';
                }
                return '';
            }
        });
        var result = mod.performPushOnly('ai/PROJ-1', 'main');
        assert.deepEqual(result, { success: true, branchName: 'ai/PROJ-1' });
        assert.ok(calls.indexOf('git push -u origin ai/PROJ-1') !== -1);
        assert.ok(calls.indexOf('git push -u origin ai/PROJ-1 --force') === -1,
            'a clean push must not escalate to force');
    });

    test('performPushOnly: soft rejection (non-fast-forward) recovers via the force retry', function () {
        var mod = loadWithRealPrHelper({
            cli_execute_command: function (opts) {
                var command = opts.command;
                if (command === 'git rev-parse origin/main') return 'base-sha';
                if (command === 'git merge-base origin/main HEAD') return 'old-sha';
                if (command === 'git status --porcelain --ignore-submodules=dirty') return '';
                if (command === 'git push -u origin ai/PROJ-1') { throw new Error('non-fast-forward'); }
                if (command === 'git ls-remote --heads origin ai/PROJ-1') {
                    return '0123456789abcdef0123456789abcdef01234567\trefs/heads/ai/PROJ-1\n';
                }
                return '';
            }
        });
        var result = mod.performPushOnly('ai/PROJ-1', 'main');
        assert.deepEqual(result, { success: true, branchName: 'ai/PROJ-1' }, 'force retry lands the branch');
    });

    test('performPushOnly: hard rejection then force rejection fails with the truncated error', function () {
        var mod = loadWithRealPrHelper({
            cli_execute_command: function (opts) {
                var command = opts.command;
                if (command === 'git rev-parse origin/main') return 'base-sha';
                if (command === 'git merge-base origin/main HEAD') return 'old-sha';
                if (command === 'git status --porcelain --ignore-submodules=dirty') return '';
                if (command === 'git push -u origin ai/PROJ-1') { throw new Error('GH013 push protection'); }
                if (command === 'git push -u origin ai/PROJ-1 --force') { throw new Error('remote rejected again'); }
                return '';
            }
        });
        var result = mod.performPushOnly('ai/PROJ-1', 'main');
        assert.equal(result.success, false);
        assert.equal(result.isPushFailure, true);
        assert.contains(result.error, 'Push still rejected after force');
    });

    test('performPushOnly: push "succeeds" but the branch is absent on remote → push failure', function () {
        var mod = loadWithRealPrHelper({
            cli_execute_command: function (opts) {
                var command = opts.command;
                if (command === 'git rev-parse origin/main') return 'base-sha';
                if (command === 'git merge-base origin/main HEAD') return 'base-sha';
                if (command === 'git status --porcelain --ignore-submodules=dirty') return '';
                return '';
            }
        });
        var result = mod.performPushOnly('ai/PROJ-1', 'main');
        assert.equal(result.success, false);
        assert.equal(result.isPushFailure, true);
        assert.equal(result.error, 'Branch not found on remote after push');
    });

});

suite('developTicketAndCreatePR > action seam clusters (gh-1190)', function () {

    function makeCtx(overrides) {
        return Object.assign({
            ticketKey: 'PROJ-1',
            ticketSummary: 'Do the thing',
            customParams: {},
            statuses: { IN_REVIEW: 'In Review', READY_FOR_DEVELOPMENT: 'Ready For Development' },
            metadata: { contextId: 'story_development' },
            config: {
                git: { authorName: 'AI Teammate', authorEmail: 'ai@example.com', baseBranch: 'main' },
                formats: {
                    commitMessage: { development: '{ticketKey} {ticketSummary}' },
                    prTitle: { development: '{ticketKey} {ticketSummary}' }
                },
                jira: {}
            },
            expectedBranch: 'ai/PROJ-1'
        }, overrides || {});
    }

    test('prepareDevelopmentGitStage returns the Git Configuration gate reset when the author config fails', function () {
        var mod = loadDevelopTicketAndCreatePR({
            cli_execute_command: function () { throw new Error('git config boom'); },
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_remove_label: function () { }
        });
        var terminal = mod.prepareDevelopmentGitStage(makeCtx());
        assert.ok(terminal, 'a failed author config is a terminal gate reset');
        assert.equal(terminal.success, true);
        assert.equal(terminal.path, 'development-reset-for-retry');
        assert.contains(terminal.error, 'Failed to configure git author');
    });

    test('prepareDevelopmentGitStage returns the checkout gate reset when the branch cannot be checked out', function () {
        var mod = loadDevelopTicketAndCreatePR({
            cli_execute_command: function (opts) {
                var command = opts.command;
                if (command.indexOf('git config user.') === 0) return '';
                if (command === 'git branch --show-current') return 'some/other-branch';
                if (command === 'git checkout ai/PROJ-1') { throw new Error('no such branch'); }
                if (command === 'git checkout -b ai/PROJ-1') { throw new Error('cannot create'); }
                return '';
            },
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_remove_label: function () { }
        });
        var terminal = mod.prepareDevelopmentGitStage(makeCtx());
        assert.ok(terminal);
        assert.contains(terminal.error, 'Could not checkout expected branch "ai/PROJ-1"');
    });

    test('prepareDevelopmentGitStage returns null when author config and checkout succeed', function () {
        var mod = loadDevelopTicketAndCreatePR({
            cli_execute_command: function (opts) {
                if (opts.command === 'git branch --show-current') return 'ai/PROJ-1';
                return '';
            },
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_remove_label: function () { }
        });
        assert.equal(mod.prepareDevelopmentGitStage(makeCtx()), null);
    });

    test('stageOutcomeOf returns the stage result unchanged and recurses on resume', function () {
        var mod = loadDevelopTicketAndCreatePR({
            cli_execute_command: function () { return ''; },
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_remove_label: function () { }
        });
        var result = { success: true, path: 'no-changes-needed' };
        assert.equal(mod.stageOutcomeOf({}, { result: result }), result, 'non-resume outcome → the terminal result');
    });

    test('runPublishPipeline returns the Quality Gate reset when runQualityGates fails', function () {
        var mod = loadDevelopTicketAndCreatePRWithRealGitHelpers({
            cli_execute_command: function (opts) {
                if (opts.command === 'git branch --show-current') return 'ai/PROJ-1';
                if (opts.command === 'git rev-parse origin/main') return 'base-sha';
                if (opts.command === 'git merge-base origin/main HEAD') return 'base-sha';
                if (opts.command === 'git status --porcelain --ignore-submodules=dirty') return '';
                if (opts.command === 'git diff --cached --stat') return '1 file changed';
                if (opts.command === 'git ls-remote --heads origin ai/PROJ-1') {
                    return '0123456789abcdef0123456789abcdef01234567\trefs/heads/ai/PROJ-1\n';
                }
                return '';
            },
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_remove_label: function () { }
        }, {
            runQualityGates: function () { return { success: false, failedGate: 'unit-tests', error: '3 failing' }; }
        });
        var ctx = makeCtx({ prTarget: 'main' });
        var terminal = mod.runPublishPipeline({}, ctx, 'ai/PROJ-1', 'PROJ-1 Do the thing');
        assert.ok(terminal, 'a failed quality gate is terminal');
        assert.equal(terminal.path, 'development-reset-for-retry');
        assert.contains(terminal.error, 'Quality gate failed before development publish: unit-tests');
    });

    test('runPublishPipeline returns the Policy Gate reset when runPolicyGates fails', function () {
        var mod = loadDevelopTicketAndCreatePRWithRealGitHelpers({
            cli_execute_command: function (opts) {
                if (opts.command === 'git branch --show-current') return 'ai/PROJ-1';
                if (opts.command === 'git rev-parse origin/main') return 'base-sha';
                if (opts.command === 'git merge-base origin/main HEAD') return 'base-sha';
                if (opts.command === 'git status --porcelain --ignore-submodules=dirty') return '';
                if (opts.command === 'git diff --cached --stat') return '1 file changed';
                if (opts.command === 'git ls-remote --heads origin ai/PROJ-1') {
                    return '0123456789abcdef0123456789abcdef01234567\trefs/heads/ai/PROJ-1\n';
                }
                return '';
            },
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_remove_label: function () { }
        }, {
            runPolicyGates: function () { return { success: false, failedGate: 'secrets', error: 'leak' }; }
        });
        var terminal = mod.runPublishPipeline({}, makeCtx({ prTarget: 'main' }), 'ai/PROJ-1', 'PROJ-1 Do the thing');
        assert.ok(terminal);
        assert.contains(terminal.error, 'Policy gate failed before development publish: secrets');
    });

    test('runPublishPipeline returns null (continue to PR) when every stage passes', function () {
        var pushes = 0;
        var mod = loadDevelopTicketAndCreatePRWithRealGitHelpers({
            // gh-1190 rework: only commands the publish pipeline actually issues
            // (Istanbul showed `git branch --show-current` and the porcelain
            // status never fire on this path — the two uncovered branches they
            // carried pushed this anonymous mock to CRAP 8.1, over the
            // new-function threshold; routing strictly through real commands
            // keeps it fully covered at CRAP 6).
            cli_execute_command: function (opts) {
                var command = opts.command;
                if (command === 'git rev-parse origin/main') return 'base-sha';
                if (command === 'git merge-base origin/main HEAD') return 'base-sha';
                if (command === 'git diff --cached --stat') return '1 file changed';
                if (command === 'git ls-remote --heads origin ai/PROJ-1') {
                    return '0123456789abcdef0123456789abcdef01234567\trefs/heads/ai/PROJ-1\n';
                }
                if (command === 'git push -u origin ai/PROJ-1') { pushes++; }
                return '';
            },
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_remove_label: function () { }
        });
        var terminal = mod.runPublishPipeline({}, makeCtx({ prTarget: 'main' }), 'ai/PROJ-1', 'PROJ-1 Do the thing');
        assert.equal(terminal, null, 'all stages green → continue to PR creation');
        assert.equal(pushes, 2, 'both publish pushes ran (initial + gate-fix)');
    });

    test('concludeActionFailure rethrows marked dead-letter errors unchanged', function () {
        var mod = loadDevelopTicketAndCreatePR({
            cli_execute_command: function () { return ''; },
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_remove_label: function () { }
        });
        var marked = new Error('CLI agent interrupted mid-run');
        marked.interruptedReset = true;
        var threw = null;
        try { mod.concludeActionFailure({}, marked); } catch (e) { threw = e; }
        assert.equal(threw, marked, 'the marked error propagates as-is');
    });

    test('concludeActionFailure returns the reset-for-retry result for a plain error', function () {
        var comments = [];
        var mod = loadDevelopTicketAndCreatePR({
            ticket: { key: 'PROJ-1', fields: { summary: 'Do the thing' } },
            cli_execute_command: function () { return ''; },
            jira_post_comment: function (args) { comments.push(args.comment); },
            jira_move_to_status: function () { },
            jira_remove_label: function () { }
        });
        var result = mod.concludeActionFailure({ ticket: { key: 'PROJ-1', fields: { summary: 'Do the thing' } } }, new Error('boom'));
        assert.equal(result.success, true);
        assert.equal(result.path, 'development-reset-for-retry');
        assert.equal(result.error, 'Error: boom');
        assert.equal(comments.length, 1, 'the error comment is posted before the reset');
    });

});

// ── gh-1229 characterization: branchCarriesWork contract pinned before
//    helper extraction (direct calls; cli_execute_command scripted). ──
suite('developTicketAndCreatePR > branchCarriesWork contract (gh-1229)', function () {
    function modWithGit(handler) {
        return loadForLandingGuard({
            cli_execute_command: function (args) { return handler(args.command) || ''; }
        }, {}).mod;
    }

    function baseHandler() {
        return function (command) {
            if (command.indexOf('git rev-list --count') === 0) return '0';
            return '';
        };
    }

    test('commits ahead of the base branch alone carry work', function () {
        var mod = modWithGit(function (command) {
            if (command.indexOf('git log origin/main..HEAD --oneline') === 0) return 'a1b2c3 my work\n';
            return baseHandler();
        });
        assert.equal(mod.branchCarriesWork('main'), true);
    });

    test('an untracked real work file carries work (loop with several noise lines first)', function () {
        var mod = modWithGit(function (command) {
            if (command === 'git status --porcelain') {
                return '?? .dmtools/fa-sessions/' + '\n' +
                    '?? factory-kit/' + '\n' +
                    '?? outputs/response.md' + '\n' +
                    ' M src/real_work.js' + '\n';
            }
            return baseHandler();
        });
        assert.equal(mod.branchCarriesWork(null), true, 'a null base falls back to origin/main');
    });

    test('runtime-artifact, factory-kit and outputs noise alone do not carry work', function () {
        var mod = modWithGit(function (command) {
            if (command === 'git status --porcelain') {
                return '?? .dmtools/fa-sessions/' + '\n' +
                    '?? factory-kit/' + '\n' +
                    'A  factory-kit/sub' + '\n' +
                    '?? outputs/response.md' + '\n' +
                    '\n';
            }
            return baseHandler();
        });
        assert.equal(mod.branchCarriesWork('main'), false);
    });

    test('a failing git log probe falls through to the status scan instead of crashing', function () {
        var mod = modWithGit(function (command) {
            if (command.indexOf('git log origin/main..HEAD') === 0) throw new Error('git boom');
            if (command === 'git status --porcelain') return ' M src/real_work.js' + '\n';
            return baseHandler();
        });
        assert.equal(mod.branchCarriesWork('main'), true);
    });

    test('a failing status scan keeps the guard conservative: no work', function () {
        var mod = modWithGit(function (command) {
            if (command === 'git status --porcelain') throw new Error('git boom');
            return baseHandler();
        });
        assert.equal(mod.branchCarriesWork('main'), false);
    });

    test('a totally clean tree and empty log carry no work', function () {
        var mod = modWithGit(baseHandler());
        assert.equal(mod.branchCarriesWork('develop'), false);
    });
});

// ── inputs pre-flight (needs-input seams) ───────────────────────────────────
// The ask-mode exits share one bookkeeping cluster (label + green outcome) and
// one file probe; the seams are tested directly and through the two legs that
// read them (publish pipeline + no-changes recovery).

suite('developTicketAndCreatePR > inputs pre-flight (needs-input seams)', function () {

    test('needsInputOutcome: needs-input.md present → green outcome + ai_questions_asked label', function () {
        var labels = [];
        var loaded = loadForOutcomePinning({
            jira_add_label: function (args) { labels.push(args.label); }
        }, { needsInputMd: '## Missing inputs\n- credentials not attached\n' });

        var outcome = loaded.mod.needsInputOutcome({ ticketKey: 'TS-1301' });

        assert.ok(outcome, 'a needs-input leg ends the pipeline with a terminal outcome');
        assert.equal(outcome.success, true);
        assert.equal(outcome.needsInput, true);
        assert.contains(outcome.message, 'TS-1301');
        assert.contains(outcome.message, 'no PR created');
        assert.deepEqual(labels, ['ai_questions_asked'],
            'the reviewer hand-off reads this label — it must be added on the ask-mode exit');
    });

    test('needsInputOutcome: absent → null and no label (pipeline falls through to the gates)', function () {
        var labels = [];
        var loaded = loadForOutcomePinning({
            jira_add_label: function (args) { labels.push(args.label); }
        }, {});

        assert.equal(loaded.mod.needsInputOutcome({ ticketKey: 'TS-1301' }), null,
            'no needs-input.md → the leg is not ask-mode');
        assert.deepEqual(labels, []);
    });

    test('needsInputOutcome: label failure is non-fatal — the green outcome stands', function () {
        var loaded = loadForOutcomePinning({
            jira_add_label: function () { throw new Error('tracker API down'); }
        }, { needsInputMd: '## Missing inputs\n' });

        var outcome = loaded.mod.needsInputOutcome({ ticketKey: 'TS-1301' });
        assert.ok(outcome && outcome.success && outcome.needsInput,
            'a labeling outage must not turn the ask-mode leg into a failure');
    });

    test('askModeOutcome: needs-input.md present → wrapped green result', function () {
        var labels = [];
        var loaded = loadForOutcomePinning({
            jira_add_label: function (args) { labels.push(args.label); }
        }, { needsInputMd: '## Missing inputs\n' });

        var outcome = loaded.mod.askModeOutcome({ ticketKey: 'TS-1301' });
        assert.ok(outcome && outcome.result, 'the recovery seam wraps the outcome as { result }');
        assert.equal(outcome.result.success, true);
        assert.equal(outcome.result.needsInput, true);
        assert.deepEqual(labels, ['ai_questions_asked']);
    });

    test('askModeOutcome: absent → null (interrupted classification proceeds)', function () {
        var loaded = loadForOutcomePinning({}, {});
        assert.equal(loaded.mod.askModeOutcome({ ticketKey: 'TS-1301' }), null);
    });

    test('needsInputOutcome: names the pushed WIP branch when the caller provides it', function () {
        var loaded = loadForOutcomePinning({}, { needsInputMd: '## Missing inputs\n' });

        var outcome = loaded.mod.needsInputOutcome({ ticketKey: 'TS-1301', expectedBranch: 'ai/TS-1301' });
        assert.contains(outcome.message, 'WIP preserved on ai/TS-1301',
            'the outcome is the only pointer to the pushed partial work (review round 1)');
        assert.contains(outcome.message, 'no PR created');
    });

    test('needsInputOutcome: without a branch the message stays branch-free', function () {
        var loaded = loadForOutcomePinning({}, { needsInputMd: '## Missing inputs\n' });

        var outcome = loaded.mod.needsInputOutcome({ ticketKey: 'TS-1301' });
        assert.equal(outcome.message.indexOf('WIP preserved'), -1,
            'no branch known at the seam — no invented branch name');
    });

    test('publish-pipeline path: committed work + needs-input.md → green outcome, gates skipped, no PR', function () {
        var comments = [];
        var movedTo = [];
        var labels = [];
        var gateCalls = [];
        var loaded = loadForOutcomePinning({
            cli_execute_command: committedWorkGitMock('ai/TS-1302', ''),
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); },
            jira_add_label: function (args) { labels.push(args.label); }
        }, {
            responseMd: '### What changed\n- Parser fix (`js/parser.js`).\n',
            needsInputMd: '## Missing inputs\n',
            feedbackLoop: {
                runQualityGates: function () { gateCalls.push('quality'); return { success: true }; },
                runPolicyGates: function () { gateCalls.push('policy'); return { success: true }; },
                runPostPublishGates: function () { gateCalls.push('postPublish'); return { success: true }; }
            }
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-1302', fields: { summary: 'ask-mode with work', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {},
            response: 'ok'
        });

        assert.equal(result.success, true);
        assert.equal(result.needsInput, true, 'the ask-mode outcome wins over PR creation');
        assert.contains(result.message, 'WIP preserved on ai/TS-1302',
            'the pushed branch is named where the partial work lives (review round 1)');
        assert.deepEqual(gateCalls, [], 'no gate may run on an ask-mode leg');
        assert.deepEqual(movedTo, [], 'the ticket stays with the reporter — no status move');
        assert.deepEqual(comments, [], 'the agent already posted the question comment');
        assert.deepEqual(labels, ['ai_questions_asked']);
    });

    test('no-changes path: an ask leg is never reset as interrupted (gh-1301 ordering)', function () {
        var comments = [];
        var movedTo = [];
        var labels = [];
        var loaded = loadForOutcomePinning({
            cli_execute_command: noChangesGitCommandMock('TS-1303', 'ai/TS-1303'),
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); },
            jira_add_label: function (args) { labels.push(args.label); }
        }, { needsInputMd: '## Missing inputs\n' });

        var result = loaded.mod.action({
            ticket: { key: 'TS-1303', fields: { summary: 'ask-mode, no work', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {}
        });

        assert.equal(result.success, true);
        assert.equal(result.needsInput, true, 'the ask-mode check precedes the interrupted classification');
        assert.deepEqual(movedTo, [], 'no Ready For Development reset while awaiting the answer');
        assert.deepEqual(comments, [], 'no Development Interrupted comment on an ask leg');
        assert.deepEqual(labels, ['ai_questions_asked']);
    });

    test('no-changes path: without needs-input.md the interrupted reset still fires (guard stays exact)', function () {
        var caught = null;
        var loaded = loadForOutcomePinning({
            cli_execute_command: noChangesGitCommandMock('TS-1304', 'ai/TS-1304'),
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_add_label: function () { }
        }, {});

        try {
            loaded.mod.action({
                ticket: { key: 'TS-1304', fields: { summary: 'genuinely interrupted', description: '', labels: [] } },
                metadata: { contextId: 'story_development' },
                customParams: {}
            });
        } catch (e) { caught = e; }

        assert.ok(caught && caught.interruptedReset === true,
            'no needs-input.md → the gh-742 interrupted-reset contract is unchanged');
    });

    test('interruptedDevelopmentOutcome (gh-1484): "path": "interrupted" in response.md pushes work, skips gates and PR, returns development-interrupted', function () {
        var comments = [];
        var movedTo = [];
        var addedLabels = [];
        var removedLabels = [];
        var gateCalls = [];
        var loaded = loadForOutcomePinning({
            cli_execute_command: committedWorkGitMock('ai/TS-1484', ''),
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); },
            jira_add_label: function (args) { addedLabels.push(args.label); },
            jira_remove_label: function (args) { removedLabels.push(args.label); }
        }, {
            responseMd: '### Partial progress\n{"path": "interrupted"}\n',
            feedbackLoop: {
                runQualityGates: function () { gateCalls.push('quality'); return { success: true }; },
                runPolicyGates: function () { gateCalls.push('policy'); return { success: true }; },
                runPostPublishGates: function () { gateCalls.push('postPublish'); return { success: true }; }
            }
        });

        var result = loaded.mod.action({
            ticket: { key: 'TS-1484', fields: { summary: 'cooperative partial exit', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {},
            response: 'partial'
        });

        assert.equal(result.success, true);
        assert.equal(result.path, 'development-interrupted');
        assert.equal(result.ticketKey, 'TS-1484');
        assert.equal(result.branchName, 'ai/TS-1484');
        assert.deepEqual(gateCalls, [], 'no gates may run on a cooperative interrupted exit');
        assert.deepEqual(movedTo, [], 'no In Review or Ready For Development status move');
        assert.deepEqual(addedLabels, [], 'no ai_developed label');
        assert.deepEqual(removedLabels, ['story_development_wip'], 'WIP lock label is released');
        assert.deepEqual(comments, []);
    });

    test('interruptedDevelopmentOutcome (gh-1484): no-changes path with "path":"interrupted" in params.response returns development-interrupted without throwing', function () {
        var loaded = loadForOutcomePinning({
            cli_execute_command: noChangesGitCommandMock('TS-1485', 'ai/TS-1485'),
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_add_label: function () { }
        }, {});

        var result = loaded.mod.action({
            ticket: { key: 'TS-1485', fields: { summary: 'cooperative stop before diff', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {},
            response: '{"path":"interrupted"}'
        });

        assert.equal(result.success, true);
        assert.equal(result.path, 'development-interrupted');
        assert.equal(result.ticketKey, 'TS-1485');
    });

    test('interruptedDevelopmentOutcome (gh-1484): mid-document quote of "path": "interrupted" in response.md is NOT treated as cooperative interruption', function () {
        var loaded = loadForOutcomePinning({
            cli_execute_command: committedWorkGitMock('ai/TS-1486', ''),
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_add_label: function () { }
        }, {
            responseMd: '### Summary\nImplemented support for `{"path": "interrupted"}` trailer in dev legs.\nAll tests pass.\n'
        });

        assert.equal(loaded.mod.needsInputOutcome({
            ticketKey: 'TS-1486',
            developmentSummary: 'Done',
            metadata: { contextId: 'story_development' }
        }), null, 'a quote mid-document must not trigger cooperative interruption');
    });

});

// ─ Completion post-check: concerns seam (appendConcernsToCompletionComment /
// mirrorConcernsIntoResponseBody) ─ Direct characterization tests of the two
// post-processors that surface outputs/concerns.md (the seam split keeps the
// changed callers complexity-flat for the CRAP ratchet).

var CONCERNS_SAMPLE = 'Depends on an external scoring service that this repo does not provision.';

// concerns.md detailed read as pure data (no branches in the builder): an
// absent value reads as "no file", any other value rides the detailed
// {content, path} shape. The unreadable-file case passes `concernsReader`
// instead — a throwing reader exercises the read-failure branch.
function concernsFileStub(concerns) {
    return function () {
        return concerns === undefined ? null : { content: concerns, path: 'outputs/concerns.md' };
    };
}

// response.md read as pure data: an absent value reads as "no file".
function responseMdStub(responseMd) {
    return function () { return responseMd === undefined ? null : responseMd; };
}

// outputFiles stub table for the concerns-seam loader — plain data assembly,
// no branches (the CRAP ratchet counts the test loaders too).
function concernsSeamOutputFilesStub(opts) {
    return {
        readOutputFileDetailed: opts.concernsReader || concernsFileStub(opts.concerns),
        readOutputFile: responseMdStub(opts.responseMd)
    };
}

// Loader for the concerns-seam suite: readOutputFileDetailed (concerns.md) and
// readOutputFile (response.md) are injectable via opts, and file_write /
// jira_add_label come through the same global mocks the other loaders use
// (file_write is absent in the node harness unless stubbed here). configLoader
// is stubbed to load nothing so the tracker deterministically resolves to the
// jira provider — the addLabel assertion must not depend on machine-local
// project config or env. The loader itself stays a thin branch-free
// composition: all optionality lives in the stub tables above.
function loadForConcernsSeam(mocks, opts) {
    opts = opts || {};
    return (function (_m) { return loadModule('js/developTicketAndCreatePR.js', makeRequire(Object.assign({}, {
            './common/toolchainSummary.js': { withToolchainLine: stubToolchainLine },
            './common/jiraHelpers.js': { extractTicketKey: function (key) { return key; } },
            './common/pullRequest.js': { cleanCommandOutput: function (output) { return (output || '').trim(); } },
            './common/submodules.js': {},
            './common/feedbackLoop.js': feedbackLoopStubWith(),
            './common/autoStart.js': { triggerSmIfIdle: function () { } },
            './common/outputFiles.js': concernsSeamOutputFilesStub(opts),
            './common/needsInput.js': loadModule('js/common/needsInput.js'),
            // gh-1435: the dev leg now requires the developmentMode resolver — real module,
            // same loadModule pattern as needsInput above.
            './common/developmentMode.js': loadModule('js/common/developmentMode.js'),
            './common/developmentModeAdaptive.js': developmentModeAdaptiveShared,
            './common/developmentModePlan.js': developmentModePlanShared,
            './cacheToReleases.js': {},
            './common/gitStaging.js': gitStagingModule,
            './common/quotaCircuitBreaker.js': quotaBreakerModule,
            './configLoader.js': { loadProjectConfig: function () { return null; } },
            './config.js': configModule,
            './common/tokenUsageComment.js': { postTokenUsageComments: function () { } }
            ,
            './common/commentMarkup.js': commentMarkupModule,
        }, { './common/trackers.js': trackersWith(_m), './common/trackerSlot.js': trackerSlotWith(_m), './common/outputFiles.js': opts.realOutputFiles ? loadModule('js/common/outputFiles.js') : concernsSeamOutputFilesStub(opts) })), _m); })(Object.assign({
            cli_execute_command: function () { return ''; },
            jira_post_comment: function () { },
            jira_move_to_status: function () { },
            jira_remove_label: function () { }
        }, mocks || {}));
}

// ─ gh-1503: dev-plan-escalated label seam (stampDevPlanEscalatedLabel) ─
// The scope-estimate record decides: mode "plan" stamps the informational
// label; absent / malformed / default records are no-ops; a label failure
// is a warn, never a leg failure. Same loader as the concerns seam — the
// record rides readOutputFileDetailed('scope_estimate.json').

function scopeRecordStub(jsonText) {
    return function () {
        return jsonText === undefined ? null : { content: jsonText, path: 'outputs/scope_estimate.json' };
    };
}

suite('developTicketAndCreatePR > gh-1503: dev-plan-escalated label seam', function () {

    test('record mode=plan → dev-plan-escalated stamped', function () {
        var labels = [];
        var mod = loadForConcernsSeam({
            jira_add_label: function (args) { labels.push(args); }
        }, { concernsReader: scopeRecordStub(JSON.stringify({ sp: 5, threshold: 3, mode: 'plan', reason: 'r' })) });
        mod.stampDevPlanEscalatedLabel('TS-21');
        assert.equal(labels.length, 1, 'one addLabel call');
        assert.equal(labels[0].label, 'dev-plan-escalated', 'the informational label');
        assert.equal(labels[0].issueKey || labels[0].key || labels[0].issue, 'TS-21', 'the ticket key rides the call');
    });

    test('record mode=default → no label', function () {
        var labels = [];
        var mod = loadForConcernsSeam({
            jira_add_label: function (args) { labels.push(args); }
        }, { concernsReader: scopeRecordStub(JSON.stringify({ sp: 2, threshold: 3, mode: 'default', reason: 'tiny' })) });
        mod.stampDevPlanEscalatedLabel('TS-21');
        assert.deepEqual(labels, [], 'direct legs are not labeled');
    });

    test('absent record → no label, no throw', function () {
        var labels = [];
        var mod = loadForConcernsSeam({
            jira_add_label: function (args) { labels.push(args); }
        }, { concernsReader: scopeRecordStub(undefined) });
        mod.stampDevPlanEscalatedLabel('TS-21');
        assert.deepEqual(labels, [], 'absent file is a silent no-op');
    });

    test('malformed record → no label, no throw (fail safe)', function () {
        var labels = [];
        var mod = loadForConcernsSeam({
            jira_add_label: function (args) { labels.push(args); }
        }, { concernsReader: scopeRecordStub('{"sp": "five", "mode": }') });
        mod.stampDevPlanEscalatedLabel('TS-21');
        assert.deepEqual(labels, [], 'unparsable record is a silent no-op');
    });

    test('label failure → warn, never a leg failure', function () {
        var mod = loadForConcernsSeam({
            jira_add_label: function () { throw new Error('tracker down'); }
        }, { concernsReader: scopeRecordStub(JSON.stringify({ sp: 5, threshold: 3, mode: 'plan', reason: 'r' })) });
        var warns = [];
        var origWarn = console.warn;
        console.warn = function (m) { warns.push(String(m)); };
        try {
            mod.stampDevPlanEscalatedLabel('TS-21');
        } finally {
            console.warn = origWarn;
        }
        assert.ok(warns.join(' ').indexOf('dev-plan-escalated') !== -1, 'warn names the label');
    });
});

suite('developTicketAndCreatePR > completion post-check: concerns seam', function () {

    test('concerns present → completion comment gains the concerns section and the ai_concerns label', function () {
        var labels = [];
        var mod = loadForConcernsSeam({
            jira_add_label: function (args) { labels.push(args); }
        }, { concerns: CONCERNS_SAMPLE });
        var base = 'h3. Development Completed\n*Branch:* `ai/TS-21`\n';

        var out = mod.appendConcernsToCompletionComment(base, 'TS-21');

        assert.contains(out, 'h3. ⚠️ Concerns — may not work until resolved',
            'the section header renders in the ticket markup flavor (jira → h3.)');
        assert.contains(out, CONCERNS_SAMPLE, 'the concerns text itself rides the comment');
        assert.deepEqual(labels, [{ key: 'TS-21', label: 'ai_concerns' }],
            'the informational ai_concerns label is added');
    });

    test('concerns absent → comment unchanged, no label', function () {
        var labels = [];
        var mod = loadForConcernsSeam({
            jira_add_label: function (args) { labels.push(args); }
        });
        var base = 'h3. Development Completed\n';

        var out = mod.appendConcernsToCompletionComment(base, 'TS-21');

        assert.equal(out, base, 'no concerns.md → the comment is returned byte-identical');
        assert.deepEqual(labels, [], 'no label when there is nothing to flag');
    });

    test('blank concerns file counts as no concerns (comment unchanged, no label)', function () {
        var labels = [];
        var mod = loadForConcernsSeam({
            jira_add_label: function (args) { labels.push(args); }
        }, { concerns: '  \n' });
        var base = 'h3. Development Completed\n';

        assert.equal(mod.appendConcernsToCompletionComment(base, 'TS-21'), base);
        assert.deepEqual(labels, []);
    });

    test('a label failure keeps the concerns section (the comment text is the durable signal)', function () {
        var mod = loadForConcernsSeam({
            jira_add_label: function () { throw new Error('tracker down'); }
        }, { concerns: CONCERNS_SAMPLE });

        var out = mod.appendConcernsToCompletionComment('h3. Development Completed\n', 'TS-21');

        assert.contains(out, '⚠️ Concerns — may not work until resolved');
        assert.contains(out, CONCERNS_SAMPLE);
    });

    test('an unreadable concerns file degrades to no concerns (never throws)', function () {
        var labels = [];
        var mod = loadForConcernsSeam({
            jira_add_label: function (args) { labels.push(args); }
        }, { concernsReader: function () { throw new Error('fs boom'); } });
        var base = 'h3. Development Completed\n';

        var out = mod.appendConcernsToCompletionComment(base, 'TS-21');

        assert.equal(out, base, 'the read failure is a warn, not a leg failure');
        assert.deepEqual(labels, []);
    });

    test('concerns present → response.md (PR body source) is rewritten with the appended section', function () {
        var writes = [];
        var responseMd = '### What changed\n- thing\n';
        var mirrored = responseMd + '\n\n## ⚠️ Concerns — may not work until resolved\n\n' + CONCERNS_SAMPLE + '\n';
        var mod = loadForConcernsSeam({
            file_write: function (args) { writes.push(args); }
        }, { concerns: CONCERNS_SAMPLE, responseMd: responseMd });

        var out = mod.mirrorConcernsIntoResponseBody({ ticketKey: 'TS-22' }, responseMd);

        assert.deepEqual(writes, [{ path: 'outputs/response.md', content: mirrored }],
            'the PR body source file gains the concerns section');
        assert.equal(out, mirrored,
            'the caller keeps using the appended content (in-memory string matches the file)');
    });

    test('dedup guard: response.md already carrying the section is not appended twice', function () {
        var writes = [];
        var responseMd = '### What changed\n- thing\n\n## ⚠️ Concerns — may not work until resolved\n\nold concerns\n';
        var mod = loadForConcernsSeam({
            file_write: function (args) { writes.push(args); }
        }, { concerns: CONCERNS_SAMPLE, responseMd: responseMd });

        var out = mod.mirrorConcernsIntoResponseBody({ ticketKey: 'TS-22' }, responseMd);

        assert.deepEqual(writes, [], 'the dedup guard skips the write');
        assert.equal(out, responseMd, 'the in-memory content is left untouched');
    });

    test('concerns absent → response.md is not written', function () {
        var writes = [];
        var responseMd = '### What changed\n- thing\n';
        var mod = loadForConcernsSeam({
            file_write: function (args) { writes.push(args); }
        }, { responseMd: responseMd });

        var out = mod.mirrorConcernsIntoResponseBody({ ticketKey: 'TS-22' }, responseMd);

        assert.deepEqual(writes, [], 'nothing to mirror → no write');
        assert.equal(out, responseMd);
    });

    test('a failing response.md write keeps the mirror best-effort (content unchanged, no throw)', function () {
        var responseMd = '### What changed\n- thing\n';
        var mod = loadForConcernsSeam({
            file_write: function () { throw new Error('disk full'); }
        }, { concerns: CONCERNS_SAMPLE, responseMd: responseMd });

        var out = mod.mirrorConcernsIntoResponseBody({ ticketKey: 'TS-22' }, responseMd);

        assert.equal(out, responseMd, 'the mirror failure never fails the leg');
    });

    test('response.md unreadable while concerns exist → section still appended to an empty base', function () {
        var writes = [];
        var mirrored = '\n\n## ⚠️ Concerns — may not work until resolved\n\n' + CONCERNS_SAMPLE + '\n';
        var mod = loadForConcernsSeam({
            file_write: function (args) { writes.push(args); }
        }, { concerns: CONCERNS_SAMPLE });

        var out = mod.mirrorConcernsIntoResponseBody({ ticketKey: 'TS-22' }, 'fallback');

        assert.deepEqual(writes, [{ path: 'outputs/response.md', content: mirrored }]);
        assert.equal(out, mirrored);
    });

    test('readConcernsMd: trimmed text on success, null when blank or absent', function () {
        var mod = loadForConcernsSeam({}, { concerns: '  ' + CONCERNS_SAMPLE + '  ' });
        assert.equal(mod.readConcernsMd(), CONCERNS_SAMPLE, 'surrounding whitespace is trimmed');

        var blankMod = loadForConcernsSeam({}, { concerns: '  ' });
        assert.equal(blankMod.readConcernsMd(), null, 'a whitespace-only file reads as no concerns');

        var absentMod = loadForConcernsSeam({}, {});
        assert.equal(absentMod.readConcernsMd(), null, 'a missing file reads as no concerns');
    });

});

suite('developTicketAndCreatePR > WIP auto-save squash (gh-1308)', function () {

    function loadWithRealPrHelper(mocks) {
        return loadDevelopTicketAndCreatePRWithRealGitHelpers(Object.assign({
            file_write: function () { }
        }, mocks));
    }

    test('readDevBaseHead reads dev_base_head.txt first and falls back to git merge-base', function () {
        var mod1 = loadWithRealPrHelper({
            file_read: function (args) {
                if (args.path === 'input/AB-42/dev_base_head.txt') return '  1122334455667788  \n';
                return '';
            }
        });
        assert.equal(mod1.readDevBaseHead(function () { return ''; }, 'AB-42', 'main'), '1122334455667788');

        var mod2 = loadWithRealPrHelper({
            file_read: function () { throw new Error('missing'); }
        });
        var sha = mod2.readDevBaseHead(function (cmd) {
            if (cmd === 'git merge-base origin/main HEAD') return 'aabbccddeeff0011\n';
            return '';
        }, 'AB-42', null);
        assert.equal(sha, 'aabbccddeeff0011');
        assert.equal(mod2.readDevBaseHead(function () { throw new Error('no git'); }, null, 'main'), null);
    });

    test('canSquashDevWipSubjects accepts WIP auto-save (pure or mixed with agent commits), rejects non-WIP or single clean commit (gh-1308 / gh-1398)', function () {
        var mod = loadWithRealPrHelper({});
        assert.equal(mod.canSquashDevWipSubjects([], 'AB#42 Fix login'), false);
        assert.equal(mod.canSquashDevWipSubjects(['AB#42 Fix login'], 'AB#42 Fix login'), false);
        assert.equal(mod.canSquashDevWipSubjects(['Custom agent commit'], 'AB#42 Fix login'), false);
        assert.equal(mod.canSquashDevWipSubjects(['AB#42: WIP auto-save 2026-04-19T14:58:58Z'], 'AB#42 Fix login'), true);
        assert.equal(mod.canSquashDevWipSubjects(['AB#42: WIP auto-save 2026-04-19T14:58:58Z', 'AB#42 Fix login'], 'AB#42 Fix login'), true);
        assert.equal(mod.canSquashDevWipSubjects(['AB#42: WIP auto-save 2026-04-19T14:58:58Z', 'Custom agent commit'], 'AB#42 Fix login'), true);
        assert.deepEqual(mod.readNonMergeSubjects(function (cmd) {
            if (cmd.indexOf('git rev-list --merges') === 0) return 'mergesha\n';
            return '';
        }, 'a..b'), []);
        assert.deepEqual(mod.readNonMergeSubjects(function (cmd) {
            if (cmd.indexOf('git log --format=%s') === 0) return 'c1\nc2\n';
            return '';
        }, 'a..b'), ['c1', 'c2']);
    });

    test('squashDevelopmentWipCommits resets softly to base and creates one clean commit when all commits are WIP', function () {
        var commands = [];
        var mod = loadWithRealPrHelper({
            file_read: function (args) {
                if (args.path === 'input/2010283/dev_base_head.txt') return 'deadbeef12345678';
                return '';
            }
        });
        var squashed = mod.squashDevelopmentWipCommits(function (cmd) {
            commands.push(cmd);
            if (cmd === 'git rev-list --merges deadbeef12345678..HEAD') return '';
            if (cmd === 'git log --format=%s deadbeef12345678..HEAD') {
                return 'AB#2010283: WIP auto-save 2026-04-19T14:58:58Z\nAB#2010283: WIP auto-save 2026-04-19T15:03:56Z\n';
            }
            return '';
        }, '2010283', 'main', 'AB#2010283 Implement feature');
        assert.equal(squashed, true);
        assert.ok(commands.indexOf('git reset --soft deadbeef12345678') !== -1);
        assert.ok(commands.indexOf('git commit -m "AB#2010283 Implement feature"') !== -1);
    });

    test('squashDevelopmentWipCommits skips when a merge commit is present, when already a single clean commit, or on git error', function () {
        var mod = loadWithRealPrHelper({
            file_read: function () { return 'deadbeef12345678'; }
        });
        assert.equal(mod.squashDevelopmentWipCommits(function () { return ''; }, '1', 'main', ''), false);
        assert.equal(mod.squashDevelopmentWipCommits(function (cmd) {
            if (cmd.indexOf('git rev-list --merges') === 0) return 'mergesha';
            return '';
        }, '1', 'main', 'msg'), false);
        assert.equal(mod.squashDevelopmentWipCommits(function (cmd) {
            if (cmd.indexOf('git log --format=%s') === 0) return 'msg\n';
            return '';
        }, '1', 'main', 'msg'), false);
        assert.equal(mod.squashDevelopmentWipCommits(function () {
            throw new Error('git failed');
        }, '1', 'main', 'msg'), false);

        // gh-1472: squashes across self-heal merge commits when all non-merge commits are WIP / ticket commits
        // gh-1553: the reset targets the NEWEST self-heal merge, never the pre-merge base
        var healCmds = [];
        assert.equal(mod.squashDevelopmentWipCommits(function (cmd) {
            healCmds.push(cmd);
            if (cmd.indexOf('git rev-list --merges deadbeef12345678..HEAD') === 0) return 'mergesha\n';
            if (cmd.indexOf('git rev-list --merges mergesha..HEAD') === 0) return '';
            if (cmd.indexOf('git log --merges --format=%s deadbeef12345678..HEAD') === 0) return "Merge remote-tracking branch 'origin/ai/2010283' into ai/2010283\n";
            if (cmd.indexOf('git log --no-merges --format=%s') === 0) return '2010283 WIP auto-save 1\n2010283 WIP auto-save 2\n';
            if (cmd.indexOf('git log --format=%s mergesha..HEAD') === 0) return '2010283 WIP auto-save 1\n2010283 WIP auto-save 2\n';
            return '';
        }, '2010283', 'main', '2010283 Implement feature'), true);
        assert.ok(healCmds.indexOf('git reset --soft mergesha') !== -1);
        assert.ok(healCmds.indexOf('git reset --soft deadbeef12345678') === -1, 'pre-merge base must never be the reset target (would flatten base content into the PR diff)');
    });

    test('gh-1553: dev squash with a foreign (non-self-heal) merge keeps history untouched', function () {
        var cmds = [];
        var mod = loadWithRealPrHelper({
            file_read: function () { return 'deadbeef12345678'; }
        });
        var squashed = mod.squashDevelopmentWipCommits(function (cmd) {
            cmds.push(cmd);
            if (cmd.indexOf('git rev-list --merges') === 0) return 'mergesha\n';
            if (cmd.indexOf('git log --merges --format=%s') === 0) return 'Merge feature-branch into ai/2010283\n';
            if (cmd.indexOf('git log --no-merges --format=%s') === 0) return '2010283 WIP auto-save 1\n2010283 WIP auto-save 2\n';
            return '';
        }, '2010283', 'main', '2010283 Implement feature');
        assert.equal(squashed, false, 'a foreign merge in the range aborts the squash');
        assert.ok(cmds.indexOf('git reset --soft deadbeef12345678') === -1);
        assert.ok(cmds.indexOf('git reset --soft mergesha') === -1);
    });

    test('performPushOnly squashes WIP auto-save commits and pushes with --force-with-lease', function () {
        var calls = [];
        var mod = loadWithRealPrHelper({
            file_read: function () { return 'deadbeef12345678'; },
            cli_execute_command: function (opts) {
                var c = opts.command;
                calls.push(c);
                if (c === 'git log --format=%s deadbeef12345678..HEAD') {
                    return 'AB#2010283: WIP auto-save 2026-04-19T14:58:58Z\n';
                }
                if (c === 'git rev-parse origin/main') return 'base-sha';
                if (c === 'git merge-base origin/main HEAD') return 'base-sha';
                if (c === 'git ls-remote --heads origin ai/2010283') {
                    return '0123456789abcdef0123456789abcdef01234567\trefs/heads/ai/2010283\n';
                }
                return '';
            }
        });
        var res = mod.performPushOnly('ai/2010283', 'main', 'AB#2010283 Clean feature commit', '2010283');
        assert.equal(res.success, true);
        assert.ok(calls.indexOf('git reset --soft deadbeef12345678') !== -1);
        assert.ok(calls.indexOf('git commit -m "AB#2010283 Clean feature commit"') !== -1);
        assert.ok(calls.indexOf('git push -u origin ai/2010283 --force-with-lease') !== -1);
    });

    test('pr_already_open squashes recorded WIP auto-save + agent commits and force-with-lease pushes before early return (gh-1398)', function () {
        var commands = [];
        var fakeScm = {
            listPrs: function () {
                return [{
                    number: 77,
                    html_url: 'https://github.com/acme/widgets/pull/77',
                    head: { ref: 'ai/2066776' }
                }];
            }
        };
        var loaded = loadForOutcomePinning({
            file_read: function (args) {
                if (args.path === 'input/2066776/dev_base_head.txt') return 'deadbeef12345678';
                return '';
            },
            cli_execute_command: function (args) {
                var c = args.command;
                commands.push(c);
                if (c === 'git rev-list --merges deadbeef12345678..HEAD') return '';
                if (c === 'git log --format=%s deadbeef12345678..HEAD') {
                    return 'feat: agent commit\n2066776 WIP auto-save 2026-11-10T10-00-00\n';
                }
                return '';
            }
        }, { scm: fakeScm });
        var res = loaded.mod.action({
            ticket: { key: '2066776', fields: { summary: 'Fix widget', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {}
        });
        assert.equal(res.success, true);
        assert.equal(res.path, 'pr_already_open');
        assert.ok(commands.indexOf('git reset --soft deadbeef12345678') !== -1,
            'must soft-reset to dev_base_head.txt before returning pr_already_open');
        assert.ok(commands.some(function (c) { return c.indexOf('git commit -m "') === 0 && c.indexOf('2066776') !== -1; }),
            'must commit squashed changes with development commit message');
        assert.ok(commands.indexOf('git push -u origin ai/2066776 --force-with-lease') !== -1,
            'must force-with-lease push squashed branch when PR already open');
    });

    test('squashAndPushOpenPrWipCommits returns false on missing ctx, clean single commit, or push error (gh-1398)', function () {
        var loadedNoCommit = loadForOutcomePinning({
            file_read: function (args) {
                if (args && args.path === 'input/2066776/dev_base_head.txt') return 'deadbeef12345678\n';
                return null;
            },
            cli_execute_command: function (args) {
                if (args.command === 'git rev-list --merges deadbeef12345678..HEAD') return '';
                if (args.command === 'git log --format=%s deadbeef12345678..HEAD') return '2066776 Fix widget\n';
                return '';
            }
        });
        assert.equal(loadedNoCommit.mod.squashAndPushOpenPrWipCommits(null), false);
        assert.equal(loadedNoCommit.mod.squashAndPushOpenPrWipCommits({
            ticketKey: '2066776',
            ticketSummary: 'Fix widget',
            config: { formats: { commitMessage: { development: '{ticketKey} {ticketSummary}' } } },
            expectedBranch: 'ai/2066776'
        }), false);

        var loadedThrows = loadForOutcomePinning({
            file_read: function () { return 'deadbeef12345678\n'; }
        });
        assert.equal(loadedThrows.mod.squashAndPushOpenPrWipCommits({
            ticketKey: '2066776',
            config: { get formats() { throw new Error('boom'); } }
        }), false);
    });

    test('logMoveToStatusOutcome logs stage-label fallback honestly instead of claiming Moved to In Review (dm.ai#795)', function () {
        var logs = [];
        var mod = loadWithRealPrHelper({});
        var origLog = console.log;
        console.log = function () { logs.push(Array.prototype.slice.call(arguments).join(' ')); };
        try {
            mod.logMoveToStatusOutcome('2010283', 'In Review', { moved: false, marked: true, label: 'stage_in_review' });
            mod.logMoveToStatusOutcome('2010283', 'In Review', { moved: true, marked: false }, '(no code changes needed)');
        } finally {
            console.log = origLog;
        }
        assert.contains(logs[0], 'transition to In Review rejected — marked with label stage_in_review');
        assert.contains(logs[1], 'Moved 2010283 to In Review (no code changes needed)');
    });

    test('ticketDescriptorOf resolves summary and description for ADO-shaped tickets so PR title and commit message keep the summary (gh-1442)', function () {
        var mod = loadWithRealPrHelper({});
        var adoTicket = {
            key: '2071862',
            title: '[DEV] AI Factory: agents skip local Eclipse (ecj) check',
            description: 'Task description on ADO',
            fields: {
                'System.Title': '[DEV] AI Factory: agents skip local Eclipse (ecj) check',
                'System.Description': 'Task description on ADO'
            }
        };
        var desc = mod.ticketDescriptorOf({
            ticket: adoTicket,
            response: 'done',
            metadata: { contextId: 'story_development' }
        }, {});
        assert.equal(desc.ticketKey, '2071862');
        assert.equal(desc.ticketSummary, '[DEV] AI Factory: agents skip local Eclipse (ecj) check');
        assert.equal(desc.ticketDescription, 'Task description on ADO');

        var prTitle = configLoaderModule.formatTemplate('AB#{ticketKey}: {ticketSummary}', {
            ticketKey: desc.ticketKey,
            ticketSummary: desc.ticketSummary
        });
        var commitMsg = mod.openPrDevCommitMessage({
            ticketKey: desc.ticketKey,
            ticketSummary: desc.ticketSummary,
            config: { formats: { commitMessage: { development: 'AB#{ticketKey}: {ticketSummary}' } } }
        });
        assert.equal(prTitle, 'AB#2071862: [DEV] AI Factory: agents skip local Eclipse (ecj) check');
        assert.equal(commitMsg, 'AB#2071862: [DEV] AI Factory: agents skip local Eclipse (ecj) check');
    });

    test('gh-1501: non-publish early exits (ask-mode, plan-mode, interrupted reset) squash multiple WIP auto-save commits in-place before returning', function () {
        var commands = [];
        var mod = loadWithRealPrHelper({
            file_read: function (args) {
                if (args && args.path === 'input/TS-1501/dev_base_head.txt') return '1111111111111111\n';
                return '';
            },
            cli_execute_command: function (opts) {
                var c = opts.command;
                commands.push(c);
                if (c === 'git rev-parse --abbrev-ref HEAD') return 'ai/TS-1501\n';
                if (c === 'git rev-list --merges 1111111111111111..HEAD') return '';
                if (c === 'git log --format=%s 1111111111111111..HEAD') {
                    return 'TS-1501 WIP auto-save 2\nTS-1501 WIP auto-save 1\n';
                }
                return '';
            }
        });
        assert.equal(mod.squashNonPublishWipCommits(null), false);
        var squashed = mod.squashNonPublishWipCommits({
            ticketKey: 'TS-1501',
            baseBranch: 'main',
            config: { workingDir: null, git: { baseBranch: 'main' } }
        });
        assert.equal(squashed, true);
        assert.ok(commands.indexOf('git reset --soft 1111111111111111') !== -1);
        assert.ok(commands.indexOf('git push -u origin ai/TS-1501 --force-with-lease') !== -1);
    });
});

// ── gh-1521: the dev leg's usage comment posts on the failure outcome too ──
suite('developTicketAndCreatePR — gh-1521 usage comment on failure outcomes', function () {

    function failLoader(failStub) {
        return loadDevelopTicketAndCreatePR({ tokenUsageCommentStub: failStub });
    }

    test('concludeActionFailure posts usage telemetry (deduped, never a blocker)', function () {
        var posted = [];
        var mod = failLoader({
            postTokenUsageComments: function () {},
            postTokenUsageSafely: function (key, params) { posted.push({ key: key, params: params }); },
            customParamsOf: function (p) { return (p && p.customParams) || {}; }
        });
        var params = { ticket: { key: 'PROJ-1521', fields: { summary: 'Do the thing' } } };
        var result = mod.concludeActionFailure(params, new Error('push rejected'));
        assert.equal(result.path, 'development-reset-for-retry');
        assert.deepEqual(posted, [{ key: 'PROJ-1521', params: params }],
            'the failure outcome posts usage exactly once');
    });

    test('concludeActionFailure: marked dead-letter rethrow still posts usage first', function () {
        var posted = [];
        var mod = failLoader({
            postTokenUsageComments: function () {},
            postTokenUsageSafely: function (key) { posted.push(key); },
            customParamsOf: function (p) { return (p && p.customParams) || {}; }
        });
        var marked = new Error('interrupted');
        marked.interruptedReset = true;
        var threw = null;
        try { mod.concludeActionFailure({ ticket: { key: 'PROJ-1521' } }, marked); } catch (e) { threw = e; }
        assert.equal(threw, marked);
        assert.deepEqual(posted, ['PROJ-1521'], 'posted before the rethrow');
    });

    test('concludeActionFailure: unknown ticket → no post', function () {
        var posted = [];
        var mod = failLoader({
            postTokenUsageComments: function () {},
            postTokenUsageSafely: function (key) { posted.push(key); },
            customParamsOf: function (p) { return (p && p.customParams) || {}; }
        });
        mod.concludeActionFailure({}, new Error('boom'));
        assert.deepEqual(posted, []);
    });
});

suite('developTicketAndCreatePR — interLegGitDelta finalized HEAD stamp', function () {
    test('finalizeDevelopmentSuccess swallows interLegGitDelta.recordFinalizedHead errors', function () {
        var called = 0;
        var mod = loadDevelopTicketAndCreatePR({
            interLegGitDeltaStub: {
                recordFinalizedHead: function () { called++; throw new Error('record boom'); }
            }
        });
        var res = mod.finalizeDevelopmentSuccess(
            {},
            { ticketKey: 'GH-99', config: { git: {} }, customParams: {}, initiator: null },
            'ai/gh-99',
            { prUrl: 'https://github.com/o/r/pull/99' },
            false
        );
        assert.equal(res.success, true);
        assert.equal(called, 1);
    });
});

// ── stage-0: dev-leg response contract (PR-body-source gate) ────────────────
// Pins the gate that kills the phantom-PR path: a silently-died AI CLI (no
// interrupted comment → gh-742 blind) used to cut a PR with the
// 'Development changes.' placeholder body and the wrapper armed agent:review
// on it. Shadow (the default) warns + lets the PR proceed; enforce throws the
// gh-742-style marked error BEFORE createPullRequest — review never arms.
suite('developTicketAndCreatePR — dev-leg response contract (stage-0)', function () {

    function recordingGitMock(branchName, prUrl) {
        var commands = [];
        var inner = committedWorkGitMock(branchName, prUrl);
        return {
            commands: commands,
            // substring match over the recorded full command lines
            ranCommand: function (prefix) {
                return commands.join('|').indexOf(prefix) !== -1;
            },
            cli: function (args) {
                commands.push(args.command);
                return inner(args);
            }
        };
    }

    function validPrBody() {
        var body = '### What changed\n- Tokenizer rewrite: the scanner now keeps byte offsets for every token,\n';
        body += '- the parser hands those offsets to the diagnostics layer,\n';
        body += '- and the formatter round-trips them without losing column information\n';
        while (body.trim().length < 220) {
            body += '- follow-up note: covered end to end by the new unit suite.\n';
        }
        return body;
    }

    test('enforce: a placeholder-quality body fails the run BEFORE createPullRequest', function () {
        var comments = [];
        var movedTo = [];
        var git = recordingGitMock('ai/TS-1900', 'https://github.com/acme/widgets/pull/1900');
        var loaded = loadForOutcomePinning({
            cli_execute_command: git.cli,
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function (args) { movedTo.push(args.statusName); }
        }, { responseMd: 'done.' });

        var caught = null;
        try {
            loaded.mod.action({
                ticket: { key: 'TS-1900', fields: { summary: 'silent death', description: '', labels: [] } },
                metadata: { contextId: 'story_development' },
                customParams: { legResponseContract: { mode: 'enforce' } }
            });
        } catch (e) { caught = e; }

        assert.ok(caught, 'a placeholder-quality body must fail the run in enforce mode');
        assert.equal(caught.legResponseInvalid, true, 'the gh-742-style marker must ride the error');
        assert.contains(caught.message, 'RESPONSE-CONTRACT-REJECTED: response below minimum length');

        // createPullRequest never entered: its own verification block
        // (ls-remote on the BASE branch — the publish pipeline only probes the
        // HEAD branch post-push) and the gh pr create call are unique to it.
        assert.equal(git.ranCommand('git ls-remote --heads origin main'), false,
            'createPullRequest base verification must NOT run');
        assert.equal(git.ranCommand('gh pr create'), false,
            'createPullRequest must NOT run after a contract rejection');

        // The violation is visible: comment carries the greppable marker.
        var violation = comments.filter(function (c) { return c.comment.indexOf('RESPONSE-CONTRACT-REJECTED:') !== -1; });
        assert.equal(violation.length, 1, 'exactly one contract-violation comment, got: ' + comments.length);

        // NO retry loop: the leg does not reset the ticket for re-dispatch —
        // the zombie/park machinery stays the only re-dispatch path.
        assert.deepEqual(movedTo, [], 'a contract rejection must not move the ticket (no reset-for-retry)');
    });

    test('enforce: an empty response body rejects with the missing-or-empty reason', function () {
        var comments = [];
        var git = recordingGitMock('ai/TS-1901', 'https://github.com/acme/widgets/pull/1901');
        var loaded = loadForOutcomePinning({
            cli_execute_command: git.cli,
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function () { }
        }, { responseMd: '   \n\t  ' });

        // Layered defense: a blank body never REACHES the gate through
        // action() — ensureResponseForPrBody's pre-existing cold reset
        // (interruptedReset, gh-742/gh-775) owns that path. Pin that order…
        var viaAction = null;
        try {
            loaded.mod.action({
                ticket: { key: 'TS-1901', fields: { summary: 'blank body', description: '', labels: [] } },
                metadata: { contextId: 'story_development' },
                customParams: { legResponseContract: { mode: 'enforce' } }
            });
        } catch (e) { viaAction = e; }
        assert.ok(viaAction && viaAction.interruptedReset === true,
            'a blank body must hit the pre-existing cold reset, not the gate');

        // …and drive the gate directly for its own blank-body rule (the
        // module owns the behavior; the dev file only injects its seams).
        var gateCaught = null;
        var contractModule = loadModule('js/common/legResponseContract.js', makeRequire({}));
        try {
            contractModule.gateResponseForPr('   \n\t  ',
                { legResponseContract: { mode: 'enforce' } },
                {
                    ticketKey: 'TS-1901',
                    markup: commentMarkupModule,
                    postComment: function (body) { comments.push({ comment: body }); }
                });
        } catch (e) { gateCaught = e; }
        assert.ok(gateCaught && gateCaught.legResponseInvalid, 'the gate must reject a whitespace-only body');
        assert.contains(gateCaught.message, 'RESPONSE-CONTRACT-REJECTED: response.md missing or empty');
        assert.equal(comments.filter(function (c) {
            return c.comment.indexOf('RESPONSE-CONTRACT-REJECTED:') !== -1;
        }).length, 1, 'the violation comment posts once');
    });

    test('shadow (default): the PR is STILL created and the marker rides the result', function () {
        var comments = [];
        var prUrl = 'https://github.com/acme/widgets/pull/1902';
        var git = recordingGitMock('ai/TS-1902', prUrl);
        var loaded = loadForOutcomePinning({
            cli_execute_command: git.cli,
            jira_post_comment: function (args) { comments.push(args); },
            jira_move_to_status: function () { }
        }, { responseMd: 'done.' });

        var result = loaded.mod.action({
            ticket: { key: 'TS-1902', fields: { summary: 'shadow body', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {}
        });

        assert.equal(result.success, true, 'shadow mode must not fail the leg');
        assert.equal(result.prUrl, prUrl, 'shadow mode must still create the PR');
        assert.equal(result.legResponseContract, 'RESPONSE-CONTRACT-SHADOW: response below minimum length');
        assert.ok(git.ranCommand('gh pr create'), 'the PR creation command must have run');

        // No rejection comment in shadow — the warn is the observability, the
        // marker on the result is the countable signal.
        assert.equal(comments.filter(function (c) {
            return c.comment.indexOf('RESPONSE-CONTRACT-REJECTED:') !== -1;
        }).length, 0, 'shadow mode must not post the violation comment');
    });

    test('a valid body passes ENFORCE with no marker on the result', function () {
        var prUrl = 'https://github.com/acme/widgets/pull/1903';
        var git = recordingGitMock('ai/TS-1903', prUrl);
        var loaded = loadForOutcomePinning({
            cli_execute_command: git.cli
        }, { responseMd: validPrBody() });

        var result = loaded.mod.action({
            ticket: { key: 'TS-1903', fields: { summary: 'real work', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: { legResponseContract: { mode: 'enforce', minBodyChars: 200 } }
        });

        assert.equal(result.success, true);
        assert.equal(result.prUrl, prUrl);
        assert.equal(result.legResponseContract, null, 'a valid body carries no contract marker');
        assert.ok(git.ranCommand('gh pr create'), 'the PR creation command must have run');
    });

    test('a valid body passes SHADOW (default knob) with no marker on the result', function () {
        var prUrl = 'https://github.com/acme/widgets/pull/1904';
        var git = recordingGitMock('ai/TS-1904', prUrl);
        var loaded = loadForOutcomePinning({
            cli_execute_command: git.cli
        }, { responseMd: validPrBody() });

        var result = loaded.mod.action({
            ticket: { key: 'TS-1904', fields: { summary: 'real work', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {}
        });

        assert.equal(result.success, true);
        assert.equal(result.prUrl, prUrl);
        assert.equal(result.legResponseContract, null);
    });

    test('loader wiring: the loaded dev module resolves the contract module', function () {
        var loaded = loadForOutcomePinning({}, {});
        // The dev module requires ./common/legResponseContract.js at load;
        // a missing REAL_COMMON_MODULES entry fails the whole suite at load.
        // Pin the gate's presence through a live shadow run instead of an
        // export check (the dev file adds no exports for the gate).
        var result = loaded.mod.enforceResponseContract === undefined;
        var git = recordingGitMock('ai/TS-1905', 'https://github.com/acme/widgets/pull/1905');
        var probe = loadForOutcomePinning({
            cli_execute_command: git.cli
        }, { responseMd: 'done.' });
        var outcome = probe.mod.action({
            ticket: { key: 'TS-1905', fields: { summary: 'x', description: '', labels: [] } },
            metadata: { contextId: 'story_development' },
            customParams: {}
        });
        assert.equal(outcome.success, true);
        assert.equal(outcome.legResponseContract, 'RESPONSE-CONTRACT-SHADOW: response below minimum length',
            'the gate must run inside action() through the resolved module');
        assert.ok(result !== undefined, 'sanity');
    });

});
