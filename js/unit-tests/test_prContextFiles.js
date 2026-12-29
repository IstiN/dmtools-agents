/**
 * Unit tests for js/common/prContextFiles.js — pure PR context markdown/JSON
 * builders and file_write helpers extracted from gitOps.js for the module-size
 * ratchet.
 */

var forkCheckoutForPrContext = loadModule('js/common/forkCheckout.js',
    makeRequire({ './validationLiveness.js': loadModule('js/common/validationLiveness.js', makeRequire({}), {}) }), {});
var prContextFilesMod = loadModule('js/common/prContextFiles.js',
    makeRequire({ './forkCheckout.js': forkCheckoutForPrContext }), {});

suite('prContextFiles', function () {
    test('trimLargeTextForInput returns short text unchanged and truncates oversized text with head+tail', function () {
        assert.equal(prContextFilesMod.trimLargeTextForInput('short', 'PR Diff', 100), 'short');
        assert.equal(prContextFilesMod.trimLargeTextForInput(null, 'PR Diff', 100), '');
        var big = new Array(201).join('x');
        var trimmed = prContextFilesMod.trimLargeTextForInput(big, 'PR Diff', 50);
        assert.contains(trimmed, '# PR Diff Truncated');
        assert.contains(trimmed, 'Original size: 200 characters.');
    });

    test('writePRContext writes pr_info.md, pr_diff.txt, pr_discussions.md, and filters resolved threads in pr_discussions_raw.json', function () {
        var writes = {};
        var mod = loadModule('js/common/prContextFiles.js',
            makeRequire({ './forkCheckout.js': forkCheckoutForPrContext }), {
                file_write: function (args) { writes[args.path] = args.content; }
            });
        mod.writePRContext(
            'input/gh-1',
            {
                number: 42,
                html_url: 'https://example/pr/42',
                title: 'feat: x',
                user: { login: 'dev' },
                head: { ref: 'ai/gh-1' },
                base: { ref: 'main' },
                state: 'open',
                changed_files: 2,
                additions: 10,
                deletions: 3,
                body: 'PR body'
            },
            'diff --git a/x b/x',
            '### Thread 1',
            {
                threads: [
                    { id: 't1', resolved: false },
                    { id: 't2', resolved: true }
                ],
                census: { unresolved: 1 }
            }
        );
        assert.contains(writes['input/gh-1/pr_info.md'], '- **PR #**: 42');
        assert.contains(writes['input/gh-1/pr_info.md'], 'PR body');
        assert.equal(writes['input/gh-1/pr_diff.txt'], 'diff --git a/x b/x');
        assert.equal(writes['input/gh-1/pr_discussions.md'], '### Thread 1');
        var raw = JSON.parse(writes['input/gh-1/pr_discussions_raw.json']);
        assert.equal(raw.threads.length, 1);
        assert.equal(raw.threads[0].id, 't1');
        assert.equal(raw.census.unresolved, 1);
    });

    test('writePRContext handles missing optional fields and null markdown/rawThreads', function () {
        var writes = {};
        var mod = loadModule('js/common/prContextFiles.js',
            makeRequire({ './forkCheckout.js': forkCheckoutForPrContext }), {
                file_write: function (args) { writes[args.path] = args.content; }
            });
        mod.writePRContext('input/gh-2', { number: 1, html_url: 'u', title: 't', state: 'open' }, '', null, null);
        assert.contains(writes['input/gh-2/pr_info.md'], '- **Author**: unknown');
        assert.equal(writes['input/gh-2/pr_diff.txt'], 'No diff available');
        assert.equal(writes['input/gh-2/pr_discussions.md'], undefined);
        assert.equal(writes['input/gh-2/pr_discussions_raw.json'], undefined);
        mod.writeInputFile('input/gh-2/empty.txt', null, 'empty');
        assert.equal(writes['input/gh-2/empty.txt'], '');
        mod.writeDiscussionsRawJson('input/gh-2', {});
        assert.equal(JSON.parse(writes['input/gh-2/pr_discussions_raw.json']).threads.length, 0);
    });
});
