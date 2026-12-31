/**
 * Unit tests for factory audit improvements:
 *   1. `js/common/reworkBasePreservation.js` — conflict-resolution guard
 *      (parsing `merge_conflicts.md`, detecting leftover conflict markers,
 *      surfacing upstream `origin/<base>` lines accidentally dropped during
 *      manual conflict resolution, and ignoring intentional pre-merge removals).
 *   2. `js/common/prContextFiles.js` + `js/postPRReviewComments.js` — pinned
 *      `- **Head SHA**:` in `pr_info.md` prevents mid-review push races from
 *      discarding specialist candidates as stale or approving an unreviewed head.
 *   3. `setup/review-verdict.sh` — multi-login `MACHINE_AUTHOR`, GitHub App
 *      login normalization (`dmtools-factory-bot` vs `dmtools-factory-bot[bot]`),
 *      and primary `<!-- dmtools:review-verdict {...} -->` HTML marker extraction.
 *   4. `scripts/providers/fa.sh` — `env -u FA_LOG_FILE` prevents child `fa`
 *      processes spawned by `dart test` from truncating the parent session trace.
 */

var preservation = loadModule('js/common/reworkBasePreservation.js', makeRequire({}), {});

suite('reworkBasePreservation — parseConflictFilesMarkdown & findDroppedBaseLines', function () {
    test('extracts backtick-wrapped paths from merge_conflicts.md and deduplicates', function () {
        var md = '# ⚠️ Merge Conflicts\n\n- `js/unit-tests/run_all.json`\n- `js/sm/prLifecycleActions.js`\n- `js/unit-tests/run_all.json`\n';
        assert.deepEqual(
            preservation.parseConflictFilesMarkdown(md),
            ['js/unit-tests/run_all.json', 'js/sm/prLifecycleActions.js']
        );
        assert.deepEqual(preservation.parseConflictFilesMarkdown(''), []);
        assert.deepEqual(preservation.parseConflictFilesMarkdown(null), []);
    });

    test('flags upstream lines dropped during conflict resolution while ignoring intentional pre-merge removals', function () {
        var preDiff = [
            'diff --git a/js/unit-tests/run_all.json b/js/unit-tests/run_all.json',
            '--- a/js/unit-tests/run_all.json',
            '+++ b/js/unit-tests/run_all.json',
            '@@ -10,1 +10,1 @@',
            '-        "js/unit-tests/test_legacyRemovedByThisPr.js",',
            '+        "js/unit-tests/test_mergeTrain.js",'
        ].join('\n');

        var postDiff = [
            'diff --git a/js/unit-tests/run_all.json b/js/unit-tests/run_all.json',
            '--- a/js/unit-tests/run_all.json',
            '+++ b/js/unit-tests/run_all.json',
            '@@ -10,3 +10,1 @@',
            '-        "js/unit-tests/test_legacyRemovedByThisPr.js",',
            '-        "js/unit-tests/test_autopilot.js",',
            '-        "js/unit-tests/test_trustedActors.js",',
            '+        "js/unit-tests/test_mergeTrain.js",'
        ].join('\n');

        var dropped = preservation.findDroppedBaseLines(preDiff, postDiff, ['js/unit-tests/run_all.json']);
        assert.equal(dropped.length, 1);
        assert.equal(dropped[0].file, 'js/unit-tests/run_all.json');
        assert.equal(dropped[0].total, 2);
        assert.deepEqual(dropped[0].lines, [
            '"js/unit-tests/test_autopilot.js",',
            '"js/unit-tests/test_trustedActors.js",'
        ]);
        var report = preservation.formatDroppedReport('main', dropped);
        assert.contains(report, 'origin/main');
        assert.contains(report, 'js/unit-tests/run_all.json (2 dropped upstream line(s))');
    });

    test('returns empty dropped list when all upstream lines are preserved', function () {
        var preDiff = '--- a/a.js\n+++ b/a.js\n-const oldVal = 1;\n';
        var postDiff = '--- a/a.js\n+++ b/a.js\n-const oldVal = 1;\n';
        assert.deepEqual(preservation.findDroppedBaseLines(preDiff, postDiff, ['a.js']), []);
        assert.equal(preservation.formatDroppedReport('main', []), '');
    });
});

    test('ignores lines intentionally deleted by THIS rework leg (<baseHead>..HEAD) even with strictBasePreservation=true', function () {
        var preDiff = '';
        var legOwnDiff = [
            'diff --git a/js/sm/prLifecycleActions.js b/js/sm/prLifecycleActions.js',
            '--- a/js/sm/prLifecycleActions.js',
            '+++ b/js/sm/prLifecycleActions.js',
            '-    const obsoleteCallRemovedInRework = true;'
        ].join('\n');
        var postDiff = [
            'diff --git a/js/sm/prLifecycleActions.js b/js/sm/prLifecycleActions.js',
            '--- a/js/sm/prLifecycleActions.js',
            '+++ b/js/sm/prLifecycleActions.js',
            '-    const obsoleteCallRemovedInRework = true;',
            '-    deps.syncMemoryBranch(repoInfo, effectiveConfig, { justMergedPr: true });'
        ].join('\n');
        var dropped = preservation.findDroppedBaseLines(preDiff, postDiff, ['js/sm/prLifecycleActions.js'], legOwnDiff);
        assert.equal(dropped.length, 1);
        assert.deepEqual(dropped[0].lines, ['deps.syncMemoryBranch(repoInfo, effectiveConfig, { justMergedPr: true });']);

        var postDiffClean = [
            'diff --git a/js/sm/prLifecycleActions.js b/js/sm/prLifecycleActions.js',
            '--- a/js/sm/prLifecycleActions.js',
            '+++ b/js/sm/prLifecycleActions.js',
            '-    const obsoleteCallRemovedInRework = true;'
        ].join('\n');
        assert.deepEqual(preservation.findDroppedBaseLines(preDiff, postDiffClean, ['js/sm/prLifecycleActions.js'], legOwnDiff), []);
    });

suite('reworkBasePreservation — auditConflictResolution', function () {
    test('short-circuits cleanly when merge_conflicts.md is absent', function () {
        var cmds = [];
        var res = preservation.auditConflictResolution({
            inputFolder: 'input/pr-10',
            baseBranch: 'main',
            readFile: function () { throw new Error('missing'); },
            exec: function (c) { cmds.push(c); return ''; }
        });
        assert.equal(res.ok, true);
        assert.equal(cmds.length, 0);
    });

    test('fails hard when leftover git conflict markers remain in conflicted files', function () {
        var files = {
            'input/pr-10/merge_conflicts.md': '- `js/sm/prLifecycleActions.js`\n'
        };
        var res = preservation.auditConflictResolution({
            inputFolder: 'input/pr-10',
            baseBranch: 'main',
            readFile: function (p) { return files[p] || null; },
            exec: function (c) {
                if (c.indexOf('git diff --check') === 0) {
                    throw new Error('js/sm/prLifecycleActions.js:42: leftover conflict marker');
                }
                return '';
            }
        });
        assert.equal(res.ok, false);
        assert.equal(res.reason, 'conflict-markers');
        assert.contains(res.warning, 'Unresolved git conflict markers');
    });

    test('catches conflict markers ALREADY COMMITTED into HEAD (post-commit pushReworkChanges sequencing)', function () {
        var files = {
            'input/pr-10/merge_conflicts.md': '- `js/sm/prLifecycleActions.js`\n'
        };
        var res = preservation.auditConflictResolution({
            inputFolder: 'input/pr-10',
            baseBranch: 'main',
            readFile: function (p) { return files[p] || null; },
            exec: function (c) {
                if (c.indexOf('git grep -nE') === 0) {
                    return 'HEAD:js/sm/prLifecycleActions.js:88:<<<<<<< HEAD\nHEAD:js/sm/prLifecycleActions.js:90:=======\nHEAD:js/sm/prLifecycleActions.js:92:>>>>>>> origin/main';
                }
                return '';
            }
        });
        assert.equal(res.ok, false);
        assert.equal(res.reason, 'conflict-markers');
        assert.contains(res.warning, '<<<<<<< HEAD');
    });

    test('surfaces dropped upstream base-branch lines when rework_base_head.txt is present', function () {
        var files = {
            'input/pr-10/merge_conflicts.md': '- `js/sm/prLifecycleActions.js`\n',
            'input/pr-10/rework_base_head.txt': '3609179a5ad98f4ba9da2ecec0fde637a08a1e58\n'
        };
        var res = preservation.auditConflictResolution({
            inputFolder: 'input/pr-10',
            baseBranch: 'main',
            readFile: function (p) { return files[p] || null; },
            exec: function (c) {
                if (c.indexOf('git diff --check') === 0) return '';
                if (c.indexOf('3609179a') !== -1) return '';
                return '--- a/js/sm/prLifecycleActions.js\n+++ b/js/sm/prLifecycleActions.js\n-      deps.syncMemoryBranch(repoInfo, effectiveConfig, { justMergedPr: true });\n';
            }
        });
        assert.equal(res.ok, true);
        assert.equal(res.dropped.length, 1);
        assert.contains(res.warning, 'syncMemoryBranch');
    });

    test('gracefully degrades when rework_base_head.txt is absent or git diff throws', function () {
        var filesNoHead = { 'input/pr-10/merge_conflicts.md': '- `a.js`\n' };
        var r1 = preservation.auditConflictResolution({
            inputFolder: 'input/pr-10',
            baseBranch: 'main',
            readFile: function (p) { return filesNoHead[p] || null; },
            exec: function () { return ''; }
        });
        assert.equal(r1.ok, true);
        assert.equal(r1.warning, '');

        var filesWithHead = {
            'input/pr-10/merge_conflicts.md': '- `a.js`\n',
            'input/pr-10/rework_base_head.txt': 'abcdef1234567\n'
        };
        var r2 = preservation.auditConflictResolution({
            inputFolder: 'input/pr-10',
            baseBranch: 'main',
            readFile: function (p) { return filesWithHead[p] || null; },
            exec: function (c) {
                if (c.indexOf('git diff --check') === 0) return '';
                throw new Error('git diff failed');
            }
        });
        assert.equal(r2.ok, true);
        assert.equal(r2.warning, '');
    });

    test('enforceFromReworkPush warns by default and throws when strictBasePreservation=true or conflict markers exist', function () {
        var files = {
            'input/pr-10/merge_conflicts.md': '- `run_all.json`\n',
            'input/pr-10/rework_base_head.txt': '3609179a5ad98f4ba9da2ecec0fde637a08a1e58\n'
        };
        var readFn = function (p) { return files[p] || null; };
        var execDropped = function (c) {
            if (c.indexOf('git diff --check') === 0) return '';
            if (c.indexOf('3609179a') !== -1) return '';
            return '--- a/run_all.json\n+++ b/run_all.json\n-        "js/unit-tests/test_autopilot.js",\n';
        };
        assert.doesNotThrow(function () {
            preservation.enforceFromReworkPush('input/pr-10', 'main', {}, readFn, execDropped);
        });
        assert.throws(function () {
            preservation.enforceFromReworkPush('input/pr-10', 'main', { strictBasePreservation: true }, readFn, execDropped);
        });
        assert.throws(function () {
            preservation.enforceFromReworkPush('input/pr-10', 'main', {}, readFn, function () {
                throw new Error('run_all.json:10: leftover conflict marker');
            });
        });
    });
});

suite('prContextFiles + postPRReviewComments — pinned Head SHA & fa.sh / review-verdict.sh contracts', function () {
    test('prContextFiles writes - **Head SHA** when prDetails.head.sha is present', function () {
        var writes = {};
        var prContextFiles = loadModule('js/common/prContextFiles.js', makeRequire({
            './forkCheckout.js': { forkHeadInfoLine: function () { return ''; } },
            './agentMemorySync.js': { prepareLegFromAmbientGlobals: function () {} }
        }), {
            file_write: function (a) { writes[a.path] = a.content; }
        });
        prContextFiles.writePRContext('input/pr-99', {
            number: 99,
            html_url: 'https://github.com/acme/repo/pull/99',
            title: 'Test',
            user: { login: 'dev' },
            head: { ref: 'feat/x', sha: 'd5ef161103c6411687a872aa8ea1a99083cada53' },
            base: { ref: 'main' },
            state: 'open'
        }, 'diff', null, null);
        assert.contains(writes['input/pr-99/pr_info.md'], '- **Head SHA**: `d5ef161103c6411687a872aa8ea1a99083cada53`');
    });

    test('fa.sh unsets FA_LOG_FILE for the fa subprocess so child dart-test E2Es cannot truncate the trace', function () {
        var faSh = file_read({ path: 'scripts/providers/fa.sh' });
        assert.contains(faSh, 'env -u FA_LOG_FILE');
    });

    test('setup/review-verdict.sh extracts dmtools:review-verdict marker and matches App login without [bot] suffix', function () {
        var verdictSh = file_read({ path: 'setup/review-verdict.sh' });
        assert.contains(verdictSh, 'dmtools:review-verdict');
        assert.contains(verdictSh, 'split(",")');
        var applySh = file_read({ path: 'scripts/apply-review-verdict.sh' });
        assert.contains(applySh, '[A-Za-z0-9._,\\[\\] -]+');
    });
});
