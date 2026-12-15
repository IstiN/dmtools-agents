/**
 * Unit tests: the inline-comment `comment`-file-path contract across the
 * test-automation review prompt/instruction packs (gh-1602).
 *
 * `instructions/pr_review/base/output_rules.md` is the machine contract:
 * every inline comment entry in `outputs/pr_review.json` references its
 * comment TEXT via the `comment` field — the file PATH of an
 * `outputs/pr_review_comments/<name>.md` file — never an inline `body`.
 * The machine poster enforces it (`js/common/reviewFilter.isCommentFilePath`
 * wired into `js/postPRReviewComments.js`), and the story/bug posters route
 * through the same poster (`js/postStoryTestAutomationReview.js` requires
 * `./postPRReviewComments.js`).
 *
 * Guards, per drifted file (all three are bundled INTO the review-leg
 * prompts together with the base contract, so any inline-`body` example
 * contradicts the machine rule inside the same prompt):
 *   C1 no inline `"body":` example remains in the file;
 *   C2 the file teaches the `comment`-file-path shape (a `"comment":`
 *      example carrying an `outputs/pr_review_comments/` path, or — for
 *      the bare output listing — an explicit contract line naming the
 *      `comment` field, the comments directory and the `body` prohibition).
 */

var CONTRACT_FILES = [
    {
        path: 'prompts/story_test_automation_review_prompt.md',
        kind: 'example'
    },
    {
        path: 'instructions/pr_test_automation_review/inline_comment_mapping.md',
        kind: 'example'
    },
    {
        path: 'prompts/bug_test_automation_review_prompt.md',
        kind: 'contract-line'
    }
];

function readText(p) {
    try {
        var c = file_read({ path: p });
        if (c === null || c === undefined) return null;
        return typeof c === 'string' ? c : String(c);
    } catch (e) {
        return null;
    }
}

suite('inline comment contract — comment file path, never inline body (gh-1602)', function () {

    test('every contract file exists (C0)', function () {
        CONTRACT_FILES.forEach(function (spec) {
            var text = readText(spec.path);
            assert.ok(text !== null, spec.path + ' must exist');
            assert.ok(String(text).trim().length > 0, spec.path + ' must be non-empty');
        });
    });

    test('no prompt/pack file teaches the inline "body" example shape (C1)', function () {
        CONTRACT_FILES.forEach(function (spec) {
            var text = String(readText(spec.path));
            assert.ok(text.indexOf('"body":') === -1,
                spec.path + ' still teaches the inline-body shape via a "body": example — ' +
                'the machine contract (instructions/pr_review/base/output_rules.md) is the ' +
                'comment file PATH in the "comment" field');
            assert.ok(text.indexOf("'body':") === -1,
                spec.path + ' still teaches the inline-body shape via a \'body\': example');
        });
    });

    test('example files teach the comment-file-path shape (C2, examples)', function () {
        CONTRACT_FILES.forEach(function (spec) {
            if (spec.kind !== 'example') return;
            var text = String(readText(spec.path));
            assert.ok(text.indexOf('"comment":') !== -1,
                spec.path + ' must carry a "comment": field example');
            assert.ok(text.indexOf('outputs/pr_review_comments/') !== -1,
                spec.path + ' must point the "comment" field at an outputs/pr_review_comments/ file path');
        });
    });

    test('bug review prompt states the explicit comment-path contract line (C2, contract line)', function () {
        var text = String(readText('prompts/bug_test_automation_review_prompt.md'));
        assert.ok(text.indexOf('outputs/pr_review_comments/') !== -1,
            'bug prompt must name the outputs/pr_review_comments/ directory');
        assert.ok(text.indexOf('comment') !== -1,
            'bug prompt must name the "comment" field as the inline-comment reference');
        assert.ok(/body/i.test(text),
            'bug prompt must explicitly prohibit inline "body" comment text');
    });
});
