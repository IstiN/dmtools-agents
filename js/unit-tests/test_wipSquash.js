/**
 * Unit tests for js/common/wipSquash.js (gh-1472).
 */

var wipSquash = loadModule('js/common/wipSquash.js');

suite('wipSquash (gh-1472)', function () {

    test('isValidGitSha and cleanText handle valid/invalid inputs and git warnings', function () {
        assert.equal(wipSquash.isValidGitSha('deadbeef12345678'), true);
        assert.equal(wipSquash.isValidGitSha('abc1234'), true);
        assert.equal(wipSquash.isValidGitSha('not-a-sha'), false);
        assert.equal(wipSquash.isValidGitSha(null), false);
        assert.equal(wipSquash.cleanText('warning: inexact rename\nnote: hint\nabc1234\n'), 'abc1234');
        assert.equal(wipSquash.cleanText(null), '');
    });

    test('readExistingBaseFile returns trimmed content or null on missing/error', function () {
        assert.equal(wipSquash.readExistingBaseFile(null, null), null);
        assert.equal(wipSquash.readExistingBaseFile('a', function () { return '  abc1234 \n'; }), 'abc1234');
        assert.equal(wipSquash.readExistingBaseFile('a', function () { return '   '; }), null);
        assert.equal(wipSquash.readExistingBaseFile('a', function () { throw new Error('missing'); }), null);
    });

    test('isWipOrTicketSubject identifies WIP auto-save, target message, and ticket-key subjects', function () {
        assert.equal(wipSquash.isWipOrTicketSubject('', 'PROJ-1', 'msg'), false);
        assert.equal(wipSquash.isWipOrTicketSubject('PROJ-1: WIP auto-save 2026-11-11', 'OTHER', 'msg'), true);
        assert.equal(wipSquash.isWipOrTicketSubject('exact target', 'OTHER', 'exact target'), true);
        assert.equal(wipSquash.isWipOrTicketSubject('feat(PROJ-1): add handler', 'PROJ-1', 'other'), true);
        assert.equal(wipSquash.isWipOrTicketSubject('chore: unrelated commit', 'PROJ-1', 'other'), false);
    });

    test('rangeHasOnlyWipOrTicketCommits checks ancestor and subject safety', function () {
        assert.equal(wipSquash.rangeHasOnlyWipOrTicketCommits(null, 'bad', 'PROJ-1'), false);
        assert.equal(wipSquash.rangeHasOnlyWipOrTicketCommits(function (cmd) {
            if (cmd.indexOf('git log') === 0) return '';
            return '';
        }, 'abc1234', 'PROJ-1'), true);
        assert.equal(wipSquash.rangeHasOnlyWipOrTicketCommits(function (cmd) {
            if (cmd.indexOf('git log') === 0) return 'PROJ-1 WIP auto-save 1\nPROJ-1 feat\n';
            return '';
        }, 'abc1234', 'PROJ-1'), true);
        assert.equal(wipSquash.rangeHasOnlyWipOrTicketCommits(function (cmd) {
            if (cmd.indexOf('git log') === 0) return 'PROJ-1 WIP auto-save 1\nsomeone else\n';
            return '';
        }, 'abc1234', 'PROJ-1'), false);
        assert.equal(wipSquash.rangeHasOnlyWipOrTicketCommits(function () {
            throw new Error('not ancestor');
        }, 'abc1234', 'PROJ-1'), false);
    });

    test('walkBackContiguousWipBase walks back across contiguous WIP auto-save commits', function () {
        assert.equal(wipSquash.walkBackContiguousWipBase(null, 'not-sha'), 'not-sha');
        assert.equal(wipSquash.walkBackContiguousWipBase(function () {
            return 'abc1234:Normal commit\n';
        }, 'abc1234'), 'abc1234');
        assert.equal(wipSquash.walkBackContiguousWipBase(function (cmd) {
            if (cmd.indexOf('git log') === 0) {
                return '3333333:PROJ-1: WIP auto-save 2\n2222222:PROJ-1: WIP auto-save 1\n1111111:Initial commit\n';
            }
            if (cmd === 'git rev-parse 2222222^') return '1111111\n';
            return '';
        }, '3333333'), '1111111');
        assert.equal(wipSquash.walkBackContiguousWipBase(function (cmd) {
            if (cmd.indexOf('git log') === 0) return 'malformed-line-without-colon\n';
            return '';
        }, '3333333'), '3333333');
        assert.equal(wipSquash.walkBackContiguousWipBase(function () {
            throw new Error('git error');
        }, '3333333'), '3333333');
    });

    test('resolvePersistedBaseHead preserves valid base across interrupted/resumed runs or walks back WIP commits', function () {
        // Case 1: existing === current
        assert.equal(wipSquash.resolvePersistedBaseHead({
            filePath: 'base.txt',
            currentSha: 'abc1234',
            readFn: function () { return 'abc1234\n'; }
        }), 'abc1234');

        // Case 2: existing is ancestor with only WIP/ticket commits
        assert.equal(wipSquash.resolvePersistedBaseHead({
            filePath: 'base.txt',
            currentSha: 'def5678',
            ticketKey: 'PROJ-1',
            readFn: function () { return 'abc1234\n'; },
            runCommand: function (cmd) {
                if (cmd.indexOf('git log --no-merges') === 0) return 'PROJ-1 WIP auto-save 1\n';
                return '';
            }
        }), 'abc1234');

        // Case 3: no existing file, current sits on WIP commits -> walks back
        assert.equal(wipSquash.resolvePersistedBaseHead({
            filePath: 'base.txt',
            currentSha: 'def5678',
            ticketKey: 'PROJ-1',
            readFn: function () { return null; },
            runCommand: function (cmd) {
                if (cmd.indexOf('git log --no-merges --format=%H:%s') === 0) {
                    return 'def5678:PROJ-1 WIP auto-save 1\nabc1234:Base commit\n';
                }
                if (cmd === 'git rev-parse def5678^') return 'abc1234\n';
                return '';
            }
        }), 'abc1234');

        // Case 4: no currentSha
        assert.equal(wipSquash.resolvePersistedBaseHead({}), null);
    });

    test('isReworkWipSquashEnabled defaults to true unless explicitly false', function () {
        assert.equal(wipSquash.isReworkWipSquashEnabled(undefined), true);
        assert.equal(wipSquash.isReworkWipSquashEnabled({}), true);
        assert.equal(wipSquash.isReworkWipSquashEnabled({ squashReworkWip: null }), true);
        assert.equal(wipSquash.isReworkWipSquashEnabled({ squashReworkWip: true }), true);
        assert.equal(wipSquash.isReworkWipSquashEnabled({ squashReworkWip: false }), false);
        assert.equal(wipSquash.isReworkWipSquashEnabled({ squashReworkWip: 'true' }), false);
    });

    test('inspectSquashRange and inspectReworkSquashRange handle self-heal merges and reject foreign merges', function () {
        var devOk = wipSquash.inspectSquashRange(function (cmd) {
            if (cmd.indexOf('git rev-list --merges') === 0) return 'm1\n';
            if (cmd.indexOf('git log --merges') === 0) return "Merge branch 'origin/ai/PROJ-1' into ai/PROJ-1\n";
            if (cmd.indexOf('git log --no-merges') === 0) return 'PROJ-1 WIP auto-save 1\nPROJ-1 feat\n';
            return '';
        }, 'abc..HEAD', 'PROJ-1', 'PROJ-1 final');
        assert.equal(devOk.skipReason, null);
        assert.equal(devOk.subjects.length, 2);

        var devForeignAcrossMerge = wipSquash.inspectSquashRange(function (cmd) {
            if (cmd.indexOf('git rev-list --merges') === 0) return 'm1\n';
            if (cmd.indexOf('git log --merges') === 0) return "Merge branch 'origin/ai/PROJ-1' into ai/PROJ-1\n";
            if (cmd.indexOf('git log --no-merges') === 0) return 'PROJ-1 WIP auto-save 1\nforeign commit\n';
            return '';
        }, 'abc..HEAD', 'PROJ-1', 'PROJ-1 final');
        assert.ok(devForeignAcrossMerge.skipReason.indexOf('merge commit') !== -1);

        var devEmptyMerges = wipSquash.inspectSquashRange(function (cmd) {
            if (cmd.indexOf('git rev-list --merges') === 0) return 'm1\n';
            if (cmd.indexOf('git log --merges') === 0) return '';
            return '';
        }, 'abc..HEAD', 'PROJ-1', 'PROJ-1 final');
        assert.ok(devEmptyMerges.skipReason.indexOf('merge commit') !== -1);

        var devThrowsAcrossMerge = wipSquash.inspectSquashRange(function (cmd) {
            if (cmd.indexOf('git rev-list --merges') === 0) return 'm1\n';
            throw new Error('git boom');
        }, 'abc..HEAD', 'PROJ-1', 'PROJ-1 final');
        assert.ok(devThrowsAcrossMerge.skipReason.indexOf('merge commit') !== -1);

        var devBadMerge = wipSquash.inspectSquashRange(function (cmd) {
            if (cmd.indexOf('git rev-list --merges') === 0) return 'm1\n';
            if (cmd.indexOf('git log --merges') === 0) return 'Custom merge commit\n';
            return '';
        }, 'abc..HEAD', 'PROJ-1', 'PROJ-1 final');
        assert.ok(devBadMerge.skipReason.indexOf('merge commit') !== -1);

        var reworkBadMerge = wipSquash.inspectReworkSquashRange(function (cmd) {
            if (cmd.indexOf('git rev-list --merges') === 0) return 'm1\n';
            if (cmd.indexOf('git log --merges') === 0) return 'Custom merge commit\n';
            return '';
        }, 'abc..HEAD', 'PROJ-1', 'PROJ-1 rework');
        assert.ok(reworkBadMerge.skipReason.indexOf('non-self-heal merge') !== -1);

        var baseBranchMerge = wipSquash.inspectReworkSquashRange(function (cmd) {
            if (cmd.indexOf('git rev-list --merges') === 0) return 'm1\n';
            if (cmd.indexOf('git log --merges') === 0) return "Merge branch 'main' into ai/PROJ-1\n";
            if (cmd.indexOf('git log --no-merges') === 0) return 'PROJ-1 WIP auto-save 1\nPROJ-1 WIP auto-save 2\n';
            return '';
        }, 'abc..HEAD', 'PROJ-1', 'PROJ-1 rework');
        assert.equal(baseBranchMerge.skipReason, null);
        assert.equal(baseBranchMerge.subjects.length, 2);

        assert.equal(wipSquash.persistBaseHeadFile({}), null);
        var writtenBase = null;
        var persisted = wipSquash.persistBaseHeadFile({
            folder: 'input/PROJ-1',
            fileName: 'rework_base_head.txt',
            currentSha: '2222222',
            ticketKey: 'PROJ-1',
            readFn: function () { throw new Error('missing'); },
            writeFn: function (arg) { writtenBase = arg; },
            runCommand: function () { return ''; }
        });
        assert.equal(persisted, '2222222');
        assert.deepEqual(writtenBase, { path: 'input/PROJ-1/rework_base_head.txt', content: '2222222' });
    });

    test('walkBackContiguousWipBase walks across interrupted partial-work commits too (gh-1501)', function () {
        var walked = wipSquash.walkBackContiguousWipBase(function (cmd) {
            if (cmd.indexOf('git log') === 0) {
                return '4444444:PROJ-1 WIP: partial analysis (agent interrupted)\n3333333:PROJ-1: WIP auto-save 2\n2222222:PROJ-1: WIP auto-save 1\n1111111:Initial commit\n';
            }
            if (cmd === 'git rev-parse 2222222^') return '1111111\n';
            return '';
        }, '4444444');
        assert.equal(walked, '1111111');
    });

    test('squashAndPushInPlace squashes multi-WIP range on current branch and skips when invalid/single (gh-1501)', function () {
        assert.equal(wipSquash.squashAndPushInPlace(null), false);
        assert.equal(wipSquash.squashAndPushInPlace({ runCommand: function () { return ''; } }), false);

        var singleCmds = [];
        assert.equal(wipSquash.squashAndPushInPlace({
            runCommand: function (cmd) {
                singleCmds.push(cmd);
                if (cmd === 'git rev-parse --abbrev-ref HEAD') return 'ai/PROJ-1\n';
                if (cmd.indexOf('git log') === 0) return '2222222:PROJ-1 WIP auto-save 1\n1111111:Base\n';
                if (cmd === 'git rev-parse 2222222^') return '1111111\n';
                return '';
            },
            ticketKey: 'PROJ-1',
            baseBranch: 'main'
        }), false, 'single WIP commit should not trigger in-place squash');

        var cmds = [];
        var squashed = wipSquash.squashAndPushInPlace({
            runCommand: function (cmd) {
                cmds.push(cmd);
                if (cmd === 'git rev-parse --abbrev-ref HEAD') return 'ai/PROJ-1\n';
                if (cmd === 'git rev-list --merges 1111111..HEAD') return '';
                if (cmd === 'git log --format=%s 1111111..HEAD') {
                    return 'PROJ-1 WIP auto-save 2026-11-15T16-10-00\nPROJ-1 WIP auto-save 2026-11-15T16-05-00\n';
                }
                return '';
            },
            baseSha: '1111111',
            ticketKey: 'PROJ-1',
            baseBranch: 'main',
            commitMessage: 'PROJ-1 WIP auto-save (squashed)'
        });
        assert.equal(squashed, true);
        assert.ok(cmds.indexOf('git reset --soft 1111111') !== -1);
        assert.ok(cmds.indexOf('git commit -m "PROJ-1 WIP auto-save (squashed)"') !== -1);
        assert.ok(cmds.indexOf('git push -u origin ai/PROJ-1 --force-with-lease') !== -1);

        assert.equal(wipSquash.squashAndPushInPlace({
            runCommand: function (cmd) {
                if (cmd === 'git rev-parse --abbrev-ref HEAD') return 'main\n';
                return '';
            },
            baseSha: '1111111',
            ticketKey: 'PROJ-1',
            baseBranch: 'main'
        }), false, 'must refuse to squash on baseBranch');
        assert.equal(wipSquash.readRecordedBaseSha('input/PROJ-1/dev_base_head.txt', function () { return '1111111\n'; }), '1111111');
        assert.equal(wipSquash.readRecordedBaseSha('input/PROJ-1/dev_base_head.txt', function () { return 'not-a-sha\n'; }), null);
        assert.equal(wipSquash.squashTicketWipInPlace(null, function () { return ''; }), false);
        assert.equal(wipSquash.squashTicketWipInPlace({ ticketKey: 'PROJ-1' }), false);
        assert.equal(wipSquash.squashTicketWipInPlace({ ticketKey: 'PROJ-1', prTarget: 'develop' }, function (cmd) {
            if (cmd === 'git rev-parse --abbrev-ref HEAD') return 'ai/PROJ-1\n';
            if (cmd === 'git rev-list --merges 1111111..HEAD') return '';
            if (cmd === 'git log --format=%s 1111111..HEAD') return 'PROJ-1 WIP auto-save 2\nPROJ-1 WIP auto-save 1\n';
            return '';
        }, function () { return '1111111\n'; }), true);

        assert.equal(wipSquash.isSafeNonBaseBranch('HEAD', 'main'), false);
        assert.equal(wipSquash.isSafeNonBaseBranch('master', 'main'), false);
        assert.equal(wipSquash.resolveInPlaceBaseSha({ runCommand: function () { throw new Error('boom'); } }), null);
        assert.equal(wipSquash.buildInPlaceMessage(null, null), 'ticket WIP auto-save (squashed)');
        assert.equal(wipSquash.squashAndPushInPlace({
            runCommand: function () { throw new Error('git boom'); },
            ticketKey: 'PROJ-1'
        }), false);
    });

    test('gh-1553: newestSelfHealMergeInRange picks the newest self-heal merge, and squashAndPushInPlace resets to it (not the pre-merge base)', function () {
        var noMerges = wipSquash.newestSelfHealMergeInRange(function (cmd) {
            if (cmd === 'git rev-list --merges abc..HEAD') return '';
            return '';
        }, 'abc');
        assert.equal(noMerges, null, 'merge-free range: caller keeps its base');

        var foreign = wipSquash.newestSelfHealMergeInRange(function (cmd) {
            if (cmd === 'git rev-list --merges abc..HEAD') return 'deadbee\n';
            if (cmd === 'git log --first-parent --merges --format=%s abc..HEAD') return 'merge: somebody else\n';
            return '';
        }, 'abc');
        assert.equal(foreign, null, 'non-self-heal merge: never a squash base');

        var selfHeal = wipSquash.newestSelfHealMergeInRange(function (cmd) {
            if (cmd === 'git rev-list --merges abc..HEAD') return 'deadbee\n';
            if (cmd === 'git log --first-parent --merges --format=%s abc..HEAD') {
                return "Merge remote-tracking branch 'origin/main' into ai/PROJ-1\n";
            }
            return '';
        }, 'abc');
        assert.equal(selfHeal, 'deadbee', 'newest self-heal merge wins');

        var cmds = [];
        var squashed = wipSquash.squashAndPushInPlace({
            runCommand: function (cmd) {
                cmds.push(cmd);
                if (cmd === 'git rev-parse --abbrev-ref HEAD') return 'ai/PROJ-1\n';
                if (cmd === 'git rev-list --merges 1111111..HEAD') return 'deadbee\n';
                if (cmd === 'git rev-list --merges deadbee..HEAD') return '';
                if (cmd === 'git log --first-parent --merges --format=%s 1111111..HEAD') {
                    return "Merge remote-tracking branch 'origin/main' into ai/PROJ-1\n";
                }
                if (cmd === 'git log --first-parent --no-merges --format=%s 1111111..HEAD') {
                    return 'PROJ-1 WIP auto-save 2\nPROJ-1 WIP auto-save 1\n';
                }
                if (cmd === 'git log --format=%s deadbee..HEAD') {
                    return 'PROJ-1 WIP auto-save 2\nPROJ-1 WIP auto-save 1\n';
                }
                return '';
            },
            baseSha: '1111111',
            ticketKey: 'PROJ-1',
            baseBranch: 'main',
            commitMessage: 'PROJ-1 WIP auto-save (squashed)'
        });
        assert.equal(squashed, true);
        assert.ok(cmds.indexOf('git reset --soft deadbee') !== -1, 'reset targets the self-heal merge — the merge commit survives');
        assert.ok(cmds.indexOf('git reset --soft 1111111') === -1, 'the pre-merge base is never the reset target (would flatten the merge)');
        assert.ok(cmds.indexOf('git push -u origin ai/PROJ-1 --force-with-lease') !== -1);
    });
    test('inspectSquashRange and inspectReworkSquashRange use --first-parent so foreign commits brought in by a base-branch merge do not block WIP squash (gh-1528)', function () {
        // Simulate `git merge origin/main` during preCliReworkSetup bringing foreign main-branch
        // commits into the second parent of the merge while first-parent has only WIP/ticket commits.
        var reworkWithBaseMerge = wipSquash.inspectReworkSquashRange(function (cmd) {
            if (cmd === 'git rev-list --first-parent --merges abc..HEAD') return 'merge1\n';
            if (cmd === 'git log --first-parent --merges --format=%s abc..HEAD') {
                return "Merge remote-tracking branch 'origin/main' into ai/PROJ-1\n";
            }
            if (cmd === 'git log --first-parent --no-merges --format=%s abc..HEAD') {
                return 'PROJ-1 WIP auto-save 2\nPROJ-1 WIP auto-save 1\n';
            }
            if (cmd === 'git log --no-merges --format=%s abc..HEAD') {
                return 'PROJ-1 WIP auto-save 2\nchore: unrelated main-branch commit\nPROJ-1 WIP auto-save 1\n';
            }
            return '';
        }, 'abc..HEAD', 'PROJ-1', 'PROJ-1 rework');
        assert.equal(reworkWithBaseMerge.skipReason, null, 'foreign second-parent commits must not abort rework WIP squash');
        assert.equal(reworkWithBaseMerge.subjects.length, 2);

        var devWithBaseMerge = wipSquash.inspectSquashRange(function (cmd) {
            if (cmd === 'git rev-list --merges abc..HEAD') return 'merge1\n';
            if (cmd === 'git log --first-parent --merges --format=%s abc..HEAD') {
                return "Merge remote-tracking branch 'origin/main' into ai/PROJ-1\n";
            }
            if (cmd === 'git log --first-parent --no-merges --format=%s abc..HEAD') {
                return 'PROJ-1 WIP auto-save 1\nPROJ-1 implement feature\n';
            }
            if (cmd === 'git log --no-merges --format=%s abc..HEAD') {
                return 'PROJ-1 WIP auto-save 1\nchore: foreign commit on main\nPROJ-1 implement feature\n';
            }
            return '';
        }, 'abc..HEAD', 'PROJ-1', 'PROJ-1 final');
        assert.equal(devWithBaseMerge.skipReason, null, 'foreign second-parent commits must not abort dev WIP squash');
        assert.equal(devWithBaseMerge.subjects.length, 2);
    });
    test('canSquashWipSubjects and resolveContextBaseBranch cover single-safe-message and fallback branches', function () {
        assert.equal(wipSquash.canSquashWipSubjects([], 'msg'), false);
        assert.equal(wipSquash.canSquashWipSubjects(['msg'], 'msg'), false);
        assert.equal(wipSquash.canSquashWipSubjects(['normal 1', 'normal 2'], 'msg'), false);
        assert.equal(wipSquash.canSquashWipSubjects(['WIP auto-save 1'], 'msg'), true);
        assert.equal(wipSquash.resolveContextBaseBranch({ prTarget: 'rel' }), 'rel');
        assert.equal(wipSquash.resolveContextBaseBranch({ baseBranch: 'dev' }), 'dev');
        assert.equal(wipSquash.resolveContextBaseBranch({ config: { git: { baseBranch: 'trunk' } } }), 'trunk');
        assert.equal(wipSquash.resolveContextBaseBranch({}), 'main');
    });

    test('rangeHasRealCodeDiff covers diff/merge/subject branches directly (gh-1553)', function () {
        // Table: git subcommand fragment -> output. execFn stub stays data-driven (CRAP gate).
        function execFrom(table) {
            return function (opts) {
                for (var key in table) {
                    if (opts.command.indexOf(key) !== -1) return table[key];
                }
                return '';
            };
        }
        // No file diff at all -> false (no real code changes).
        assert.equal(wipSquash.rangeHasRealCodeDiff('abc1234', {}, execFrom({})), false);
        // Diff present, no merge commits in range -> true.
        assert.equal(wipSquash.rangeHasRealCodeDiff('abc1234', {}, execFrom({
            'git diff --name-only': 'src/a.js\n'
        })), true);
        // Diff present but ONLY merge commits (no non-merge subjects) -> false.
        assert.equal(wipSquash.rangeHasRealCodeDiff('abc1234', {}, execFrom({
            'git diff --name-only': 'src/a.js\n',
            'git rev-list --merges': 'mergesha\n'
        })), false);
        // Merge + non-merge subjects but all non-merge changes are in excluded paths -> false.
        assert.equal(wipSquash.rangeHasRealCodeDiff('abc1234', {}, execFrom({
            'git diff --name-only': 'src/a.js\n',
            'git rev-list --merges': 'mergesha\n',
            'git log --no-merges --format=%s': 'WIP auto-save 1\n'
        })), false);
        // Merge + non-merge subjects + real non-merge file changes -> true.
        assert.equal(wipSquash.rangeHasRealCodeDiff('abc1234', {}, execFrom({
            'git diff --name-only': 'src/a.js\n',
            'git rev-list --merges': 'mergesha\n',
            'git log --no-merges --format=%s': 'WIP auto-save 1\n',
            'git log --no-merges --name-only --format=': 'src/b.js\n'
        })), true);
    });

});
