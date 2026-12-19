/**
 * The census key contract (gh-1603): the thread census (`issueCounts`)
 * spelled in every prompt example and instruction few-shot MUST use the
 * machine's plural `suggestions` key. The machine census consumers
 * (js/common/reviewVerdicts.js record building, reviewPolicy approve gating,
 * formalReviewCard census line, mergeBackstop) read `suggestions` — a prompt
 * example that emits the singular `"suggestion"` key teaches the reviewer
 * agent a key the cross-check never counts, so approve-with-suggestions
 * gating can pass while suggestion threads go uncounted.
 *
 * Discovery mirrors test_reviewPromptFreshness: git ls-files over the
 * tracked prompts/ and instructions/ trees; every markdown contract file is
 * scanned for the singular census key.
 *
 * Fails when a prompt/instruction emits `"suggestion":` — the machine parses
 * the plural spelling; a singular example is census drift, not a style
 * preference. (The gh-1350 singular tolerance in postPRReviewComments.js is
 * a defense, not a license: contract files teach the machine spelling.)
 */

var CENSUS_KEY_RE = /"suggestion"\s*:/;

/** The three contract files gh-1603 names — the plural anchors. */
var PLURAL_ANCHORS = [
    'prompts/story_test_automation_review_prompt.md',
    'instructions/pr_review/base/few_shots_format.md',
    'instructions/pr_review/generalist/few_shots.md'
];

function readText(path) {
    try {
        return file_read({ path: path });
    } catch (e) {
        return null;
    }
}

function listTrackedContractFiles() {
    var output = cli_execute_command({ command: 'git ls-files "prompts" "instructions"' });
    return (output || '').split('\n').map(function(f) { return f.trim(); })
        .filter(function(f) { return f && f.indexOf('.md', f.length - 3) !== -1; })
        .sort();
}

/** The 1-based line numbers where the singular census key appears. */
function singularKeyLines(text) {
    var lines = String(text || '').split('\n');
    var hits = [];
    for (var i = 0; i < lines.length; i++) {
        if (CENSUS_KEY_RE.test(lines[i])) hits.push((i + 1) + ': ' + lines[i].replace(/^\s+/, ''));
    }
    return hits;
}

suite('censusKeyContract — every census example spells the plural `suggestions` key (gh-1603)', function() {

    test('the three contract files named by gh-1603 exist and teach the plural key', function() {
        PLURAL_ANCHORS.forEach(function(path) {
            var text = readText(path);
            assert.ok(text !== null, path + ' must exist (git-tracked contract file)');
            assert.contains(text, '"suggestions"', path + ' must teach the plural `suggestions` census key');
        });
    });

    test('no prompt or instruction emits the singular "suggestion" census key', function() {
        var files = listTrackedContractFiles();
        assert.ok(files.length >= 20, 'expected the tracked prompts/instructions markdown set, got: ' + files.length);
        var failures = [];
        files.forEach(function(path) {
            var hits = singularKeyLines(readText(path));
            if (hits.length > 0) failures.push(path + '\n    ' + hits.join('\n    '));
        });
        assert.deepEqual(failures, [],
            'singular census keys found — the machine reads `suggestions` (js/common/reviewVerdicts.js:81); ' +
            'a singular `"suggestion"` key is invisible to the issue-count cross-check:\n' + failures.join('\n'));
    });
});
