/**
 * Unit tests: story_development pack completion guard (gh-712)
 *
 * Incident (live, fa gh-1164, runs of 2026-10-03/04): a dev leg lost its
 * work (never-committed autosave), the NEXT leg — fresh branch off main —
 * read session memory ("task complete"), saw main's release tip in git log,
 * and concluded the work was committed without ever diffing against
 * origin/main. Endgame: "No changes to commit" → "No Code Changes Needed"
 * posted → review armed with no PR.
 *
 * The js-side landing guard (developTicketAndCreatePR.branchCarriesWork)
 * catches this only AFTER the agent finished, via an expensive resume
 * round-trip. This test pins the missing pack-level rule: the
 * story_development instructions must force the agent itself to prove the
 * work landed BEFORE writing outputs/response.md or concluding "no changes
 * needed".
 *
 * Guard contract (from the ticket):
 *   1. general_guidelines.md flowchart must contain a completion-guard step
 *      running `git fetch origin main && git log origin/main..HEAD --oneline`
 *      with an EMPTY result treated as "work did not land".
 *   2. output_rules.md must make that guard a precondition of writing
 *      outputs/response.md AND of any "no changes needed" conclusion.
 *
 * Uses: file_read(), suite(), test(), assert. Tests run with cwd = repo
 * root (agents/), so instruction paths resolve directly.
 */

var GUIDELINES = 'instructions/story_development/general_guidelines.md';
var OUTPUT_RULES = 'instructions/story_development/output_rules.md';
var GIT_COMPLETION_GUARD = 'instructions/common/git_completion_guard.md';
var DYNAMIC_HEAD_DIFF = 'origin/${BASE_BR}..HEAD';
var TARGETED_FETCH = 'fetch --no-tags origin';

function readPackFile(path) {
    var c = file_read({ path: path });
    if (c === null || c === undefined) {
        throw new Error('cannot read pack file: ' + path);
    }
    return typeof c === 'string' ? c : String(c);
}

suite('completion guard — story_development pack (gh-712, gh-1297)', function () {

    test('general_guidelines.md contains the dynamic completion guard command', function () {
        var text = readPackFile(GUIDELINES);
        assert.ok(text.indexOf(TARGETED_FETCH) !== -1,
            'guidelines must instruct a targeted --no-tags fetch before proving completion (never blanket git fetch origin)');
        assert.ok(text.indexOf(DYNAMIC_HEAD_DIFF) !== -1,
            'guidelines must instruct the agent to diff HEAD against the dynamically discovered default branch');
        assert.ok(text.indexOf('origin/main') === -1 && text.indexOf('origin main') === -1,
            'guidelines must not hardcode origin/main or origin main');
    });

    test('general_guidelines.md treats an empty diff as "work did not land"', function () {
        var text = readPackFile(GUIDELINES).toLowerCase();
        assert.ok(text.indexOf('empty') !== -1 && text.indexOf('did not land') !== -1,
            'an empty default-branch..HEAD result must be defined as "work did not land" — ' +
            're-do/resume instead of reporting done');
    });

    test('completion guard runs BEFORE writing outputs/response.md', function () {
        var text = readPackFile(GUIDELINES);
        var guardIdx = text.indexOf(DYNAMIC_HEAD_DIFF);
        var summaryIdx = text.indexOf('outputs/response.md');
        assert.ok(guardIdx !== -1, 'guard step missing entirely');
        assert.ok(summaryIdx !== -1, 'response.md step missing entirely');
        assert.ok(guardIdx < summaryIdx,
            'the completion guard must appear in the flow BEFORE the "write outputs/response.md" step');
    });

    test('output_rules.md makes the guard a precondition of response.md and of "no changes needed"', function () {
        var text = readPackFile(OUTPUT_RULES);
        assert.ok(text.indexOf(DYNAMIC_HEAD_DIFF) !== -1,
            'output_rules must carry the dynamic guard command, not just the guidelines');
        assert.ok(text.indexOf('origin/main') === -1,
            'output_rules must not hardcode origin/main');
        assert.ok(text.indexOf('no changes needed') !== -1,
            'output_rules must extend the same guard to the "no changes needed" conclusion');
        var guardIdx = text.indexOf(DYNAMIC_HEAD_DIFF);
        var responseIdx = text.indexOf('outputs/response.md');
        assert.ok(guardIdx < responseIdx,
            'guard rule must be stated before the response.md output contract');
    });

    test('git_completion_guard.md uses dynamic default-branch discovery instead of hardcoded origin/main', function () {
        var text = readPackFile(GIT_COMPLETION_GUARD);
        assert.ok(text.indexOf(TARGETED_FETCH) !== -1,
            'git_completion_guard.md must run targeted --no-tags fetch');
        assert.ok(text.indexOf(DYNAMIC_HEAD_DIFF) !== -1,
            'git_completion_guard.md must diff against the dynamically discovered default branch');
        assert.ok(text.indexOf('origin/main') === -1 && text.indexOf('origin main') === -1,
            'git_completion_guard.md must not hardcode origin/main or origin main');
    });

    test('pr_rework uses no_closing_keywords.md instead of git_completion_guard.md so rework does not waste tokens running git log', function () {
        var reworkCfg = JSON.parse(readPackFile('pr_rework.json'));
        var prompts = reworkCfg.params.cliPrompts || [];
        assert.equal(prompts.indexOf('./agents/instructions/common/git_completion_guard.md'), -1,
            'pr_rework.json must NOT include git_completion_guard.md');
        assert.ok(prompts.indexOf('./agents/instructions/common/no_closing_keywords.md') !== -1,
            'pr_rework.json must include no_closing_keywords.md');
        var noClosing = readPackFile('instructions/common/no_closing_keywords.md');
        assert.ok(noClosing.indexOf('No closing keywords') !== -1,
            'no_closing_keywords.md must preserve the closing-keyword prohibition');
        assert.equal(noClosing.indexOf('git log'), -1,
            'no_closing_keywords.md must not instruct running git log');
    });

    test('shared instructions stay provider-neutral (no fa-specific bash background:true or bash_job), while scripts/providers/fa.sh injects the fa conditional rules', function () {
        var ephem = readPackFile('instructions/common/session_ephemerality.md');
        var reworkTdd = readPackFile('instructions/pr_rework/tdd_approach.md');
        var sharedTdd = readPackFile('instructions/common/tdd_shared_rules.md');
        [ephem, reworkTdd, sharedTdd].forEach(function (doc) {
            assert.equal(doc.indexOf('bash_job'), -1, 'shared instructions must not reference fa-only bash_job');
            assert.equal(doc.indexOf('background: true'), -1, 'shared instructions must not reference fa-only background: true');
            assert.equal(doc.indexOf('background:true'), -1, 'shared instructions must not reference fa-only background:true');
        });
        var faProvider = readPackFile('scripts/providers/fa.sh');
        assert.contains(faProvider, '_fa_conditional_prompt_appendix', 'fa.sh must define the conditional prompt appendix');
        assert.contains(faProvider, 'END YOUR TURN IMMEDIATELY', 'fa.sh conditional prompt must instruct passive headless drain');
        assert.contains(faProvider, 'NEVER poll `bash_job`', 'fa.sh conditional prompt must forbid bash_job polling loops');
    });
});
