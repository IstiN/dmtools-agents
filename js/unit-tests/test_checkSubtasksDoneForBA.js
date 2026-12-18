/**
 * Unit tests for js/checkSubtasksDoneForBA.js
 */

function baTrackers(mocks) {
    return loadModule('js/common/trackers.js', makeRequire({
        '../config.js': configModule,
        './ticketKeyShapes.js': loadModule('js/common/ticketKeyShapes.js')
    }), mocks);
}

function loadBaCheck(mocks) {
    mocks = mocks || {};
    var configLoaderMock = {
        loadProjectConfig: function() {
            return {
                jira: {
                    questionsMode: mocks.questionsMode,
                    questions: {
                        fetchJql: 'parent = {ticketKey} AND issuetype = Subtask ORDER BY created ASC'
                    },
                    statuses: {
                        BA_ANALYSIS: 'BA Analysis',
                        DONE: 'Done'
                    },
                    issueTypes: {
                        SUBTASK: 'Subtask'
                    }
                }
            };
        }
    };

    return loadModule(
        'js/checkSubtasksDoneForBA.js',
        makeRequire({
            './configLoader.js': configLoaderMock,
            './common/tokenUsageComment.js': {
                postTokenUsageComments: function() {},
                postTokenUsageCommentsSafely: function() {}
            },
            './common/linkedIssuesReport.js': loadModule('js/common/linkedIssuesReport.js'),
            './common/trackers.js': baTrackers(mocks),
            './common/questionsComment.js': loadModule('js/common/questionsComment.js'),
            './common/smDoneCheck.js': loadModule('js/common/smDoneCheck.js', makeRequire({}))
        }),
        mocks
    );
}

suite('checkSubtasksDoneForBA', function() {

    test('moves story to BA Analysis when no clarification subtasks exist', function() {
        var moved = [];
        var comments = [];
        var removedLabels = [];
        var baCheck = loadBaCheck({
            jira_search_by_jql: function() { return []; },
            jira_move_to_status: function(args) { moved.push(args); },
            jira_post_comment: function(args) { comments.push(args); },
            jira_remove_label: function(args) { removedLabels.push(args); }
        });

        var result = baCheck.action({
            ticket: { key: 'DMC-975' },
            jobParams: { customParams: { removeLabel: 'sm_story_ba_check_triggered' } }
        });

        assert.equal(result.success, true);
        assert.equal(result.action, 'moved_to_ba_analysis_no_subtasks');
        assert.deepEqual(moved[0], { key: 'DMC-975', statusName: 'BA Analysis' });
        assert.contains(comments[0].comment, 'No clarification subtasks were created');
        assert.equal(removedLabels.length, 0, 'lock should not be released after successful transition');
    });

    test('releases lock when at least one clarification subtask is not Done', function() {
        var removedLabels = [];
        var moved = [];
        var searchCalls = 0;
        var baCheck = loadBaCheck({
            jira_search_by_jql: function() {
                searchCalls++;
                return searchCalls === 1
                    ? [{ key: 'DMC-976' }]
                    : [{ key: 'DMC-976' }];
            },
            jira_move_to_status: function(args) { moved.push(args); },
            jira_post_comment: function() {},
            jira_remove_label: function(args) { removedLabels.push(args); }
        });

        var result = baCheck.action({
            ticket: { key: 'DMC-975' },
            jobParams: { customParams: { removeLabel: 'sm_story_ba_check_triggered' } }
        });

        assert.equal(result.action, 'waiting');
        assert.equal(moved.length, 0);
        assert.deepEqual(removedLabels[0], {
            key: 'DMC-975',
            label: 'sm_story_ba_check_triggered'
        });
    });

    test('ado provider: uses ado_* tools only, no jira_* (wave2d3)', function() {
        var calls = [];
        var mocks = {
            ado_search_by_wiql: function(a) { calls.push({ t: 'search', a: a }); return { value: [] }; },
            ado_move_to_state: function(a) { calls.push({ t: 'move', a: a }); },
            ado_add_work_item_comment: function(a) { calls.push({ t: 'comment', a: a }); },
            jira_search_by_jql: function() { throw new Error('jira_search_by_jql must not be called'); },
            jira_move_to_status: function() { throw new Error('jira_move_to_status must not be called'); },
            jira_post_comment: function() { throw new Error('jira_post_comment must not be called'); }
        };
        var baCheck = loadBaCheck(mocks);
        var result = baCheck.action({
            ticket: { key: '42' },
            jobParams: { customParams: { trackerProvider: 'ado' } }
        });
        assert.equal(result.success, true);
        assert.equal(result.action, 'moved_to_ba_analysis_no_subtasks');
        var move = calls.filter(function(c) { return c.t === 'move'; })[0];
        assert.equal(String(move.a.id), '42');
        assert.equal(calls.filter(function(c) { return c.t === 'comment'; }).length, 1);
        assert.equal(calls[0].t, 'search');
        assert.equal(
            calls[0].a.wiql,
            "SELECT [System.Id] FROM WorkItems WHERE [System.Parent] = 42 AND [System.WorkItemType] = 'Subtask'"
        );
    });

    test('ado provider: filters subtasks in-memory with a single WIQL query when subtasks exist', function() {
        var calls = [];
        var mocks = {
            ado_search_by_wiql: function(a) {
                calls.push({ t: 'search', a: a });
                return {
                    value: [
                        { id: 101, fields: { 'System.Title': 'Q1', 'System.State': 'Done' } },
                        { id: 102, fields: { 'System.Title': 'Q2', 'System.State': 'Active' } }
                    ]
                };
            },
            ado_remove_work_item_label: function(a) { calls.push({ t: 'rm', a: a }); }
        };
        var baCheck = loadBaCheck(mocks);
        var result = baCheck.action({
            ticket: { key: '42' },
            jobParams: { customParams: { trackerProvider: 'ado', removeLabel: 'sm_story_ba_check_triggered' } }
        });
        assert.equal(result.action, 'waiting');
        assert.equal(result.total, 2);
        assert.equal(result.notDone, 1);
        assert.equal(calls.filter(function(c) { return c.t === 'search'; }).length, 1, 'only 1 WIQL search call');
    });

    test('moves story to BA Analysis when all subtasks are Done', function() {
        var moved = [];
        var comments = [];
        var baCheck = loadBaCheck({
            jira_search_by_jql: function() {
                return [{ key: 'DMC-976', fields: { status: { name: 'Done' } } }];
            },
            jira_move_to_status: function(args) { moved.push(args); },
            jira_post_comment: function(args) { comments.push(args); }
        });

        var result = baCheck.action({
            ticket: { key: 'DMC-975' },
            jobParams: { customParams: {} }
        });

        assert.equal(result.success, true);
        assert.equal(result.action, 'moved_to_ba_analysis');
        assert.equal(result.total, 1);
        assert.deepEqual(moved[0], { key: 'DMC-975', statusName: 'BA Analysis' });
        assert.contains(comments[0].comment, 'All *1* subtask(s) are *Done*');
    });

    test('pure helpers: subtaskHasStatus, subtasksHaveStatus, shouldFilterSubtasksInMemory, countNotDoneSubtasks', function() {
        var baCheck = loadBaCheck();
        assert.equal(baCheck.subtaskHasStatus(null), false);
        assert.equal(baCheck.subtaskHasStatus({ key: 'K-1' }), false);
        assert.equal(baCheck.subtaskHasStatus({ key: 'K-1', status: 'Done' }), true);
        assert.equal(baCheck.subtaskHasStatus({ key: 'K-1', fields: { status: { name: 'Done' } } }), true);

        assert.equal(baCheck.subtasksHaveStatus([]), false);
        assert.equal(baCheck.subtasksHaveStatus([{ key: 'K-1' }]), false);
        assert.equal(baCheck.subtasksHaveStatus([{ key: 'K-1', status: 'Done' }]), true);

        var jiraTracker = {
            provider: function() { return 'jira'; },
            hasStage: function(st, stageKey, doneStatus) { return st.status === doneStatus; },
            searchIssues: function() { return [{ key: 'K-2' }]; }
        };
        var adoTracker = {
            provider: function() { return 'ado'; },
            hasStage: function(st, stageKey, doneStatus) { return st.status === doneStatus; }
        };

        assert.equal(baCheck.shouldFilterSubtasksInMemory(adoTracker, [{ key: '1' }], 'parent = 1'), true);
        assert.equal(baCheck.shouldFilterSubtasksInMemory(jiraTracker, [{ key: '1' }], 'SELECT [System.Id] FROM WorkItems'), true);
        assert.equal(baCheck.shouldFilterSubtasksInMemory(jiraTracker, [{ key: '1', status: 'Done' }], 'parent = 1'), true);
        assert.equal(baCheck.shouldFilterSubtasksInMemory(jiraTracker, [{ key: '1' }], null), false);

        assert.equal(
            baCheck.countNotDoneSubtasks(adoTracker, [{ status: 'Done' }, { status: 'Active' }], 'SELECT 1', 'Done'),
            1
        );
        assert.equal(
            baCheck.countNotDoneSubtasks(jiraTracker, [{ key: 'K-1' }], 'parent = K-1', 'Done'),
            1
        );

        var errRes = baCheck.action({ jobParams: { customParams: { removeLabel: 'sm_lbl' } } });
        assert.equal(errRes.success, false);
    });
});

suite('checkSubtasksDoneForBA — questions as comment', function() {
    var QUESTIONS = { body: 'h3. Open questions and recommended answers\n\nh4. 1. [Q] X', created: '2026-01-01T10:00:00.000+0000' };

    function run(comments, labels) {
        var moved = [];
        var removed = [];
        var baCheck = loadBaCheck({
            questionsMode: 'comment',
            jira_get_comments: function() { return { comments: comments }; },
            jira_get_ticket: function(args) {
                return { key: args.key, fields: { summary: 's', status: { name: 'Definition' }, labels: labels } };
            },
            jira_search_by_jql: function() { throw new Error('no sub-task search in comment mode'); },
            jira_move_to_status: function(args) { moved.push(args); },
            jira_post_comment: function() {},
            jira_remove_label: function(args) { removed.push(args); }
        });
        var result = baCheck.action({ ticket: { key: 'K-1' }, jobParams: { customParams: { removeLabel: 'sm_lock' } } });
        return { result: result, moved: moved, removed: removed };
    }

    test('waits while the questions comment has no answered label', function() {
        var r = run([QUESTIONS], []);
        assert.equal(r.result.action, 'waiting');
        assert.equal(r.moved.length, 0);
        assert.equal(r.removed.length, 1, 'lock released for the next cycle');
    });

    test('moves to BA Analysis when the answered label is set', function() {
        var r = run([QUESTIONS], ['questions_answered']);
        assert.equal(r.result.action, 'moved_to_ba_analysis');
        assert.deepEqual(r.moved[0], { key: 'K-1', statusName: 'BA Analysis' });
    });

    test('moves on when no questions comment exists', function() {
        var r = run([{ body: 'hello', created: '2026-01-01T10:00:00.000+0000' }], []);
        assert.equal(r.result.action, 'moved_to_ba_analysis_no_subtasks');
    });
});
