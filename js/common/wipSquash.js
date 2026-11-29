/**
 * Shared WIP auto-save base persistence and squash helpers (gh-1472).
 *
 * Ensures interrupted and resumed development / rework legs preserve their
 * squash base across restarts, squash WIP auto-save commits cleanly (including
 * across non-fast-forward self-heal merge commits when safe), and log clear
 * warnings whenever a squash is skipped.
 */

var SHA_RE = /^[0-9a-f]{7,40}$/i;
var WIP_RE = /WIP auto-save|WIP:? partial analysis/;
function isValidGitSha(val) {
    return SHA_RE.test(String(val || '').trim());
}

function cleanText(val) {
    return String(val || '')
        .replace(/^(warning|note):.*$/gm, '')
        .trim();
}

function readExistingBaseFile(filePath, readFn) {
    if (!filePath || typeof readFn !== 'function') return null;
    try {
        var raw = String(readFn({ path: filePath }) || '').trim();
        return raw || null;
    } catch (e) {
        return null;
    }
}
function readRecordedBaseSha(filePath, readFn) {
    var raw = readExistingBaseFile(filePath, readFn);
    return isValidGitSha(raw) ? raw : null;
}


function parseLines(raw) {
    return cleanText(raw)
        .split('\n')
        .map(function (l) { return l.trim(); })
        .filter(Boolean);
}

function matchesTicketOrTarget(s, ticketKey, targetMsg) {
    if (targetMsg && s === targetMsg) return true;
    return !!(ticketKey && s.indexOf(String(ticketKey)) !== -1);
}

function isWipOrTicketSubject(subject, ticketKey, targetMsg) {
    var s = String(subject || '').trim();
    if (!s) return false;
    if (WIP_RE.test(s)) return true;
    return matchesTicketOrTarget(s, ticketKey, targetMsg);
}

function allSubjectsMatchWipOrTicket(subjects, ticketKey, targetMsg) {
    for (var i = 0; i < subjects.length; i++) {
        if (!isWipOrTicketSubject(subjects[i], ticketKey, targetMsg)) return false;
    }
    return true;
}

function rangeHasOnlyWipOrTicketCommits(runCommand, baseSha, ticketKey) {
    if (!isValidGitSha(baseSha) || typeof runCommand !== 'function') return false;
    try {
        runCommand('git merge-base --is-ancestor ' + baseSha + ' HEAD');
        var subjects = parseLines(runCommand('git log --no-merges --format=%s ' + baseSha + '..HEAD'));
        return allSubjectsMatchWipOrTicket(subjects, ticketKey, null);
    } catch (e) {
        return false;
    }
}

function parseOldestContiguousWipSha(lines) {
    var oldestWipSha = null;
    for (var i = 0; i < lines.length; i++) {
        var idx = lines[i].indexOf(':');
        if (idx === -1) break;
        if (!WIP_RE.test(lines[i].substring(idx + 1))) break;
        oldestWipSha = lines[i].substring(0, idx).trim();
    }
    return oldestWipSha;
}

function walkBackContiguousWipBase(runCommand, headSha) {
    if (!isValidGitSha(headSha) || typeof runCommand !== 'function') return headSha;
    try {
        var lines = parseLines(runCommand('git log --no-merges --format=%H:%s -50 ' + headSha));
        var oldestWipSha = parseOldestContiguousWipSha(lines);
        if (!oldestWipSha) return headSha;
        var parentSha = cleanText(runCommand('git rev-parse ' + oldestWipSha + '^'));
        return isValidGitSha(parentSha) ? parentSha : headSha;
    } catch (e) {
        return headSha;
    }
}

function canPreserveExistingBase(existing, current, runCommand, ticketKey) {
    if (!existing) return false;
    if (!current || existing === current) return true;
    return rangeHasOnlyWipOrTicketCommits(runCommand, existing, ticketKey);
}

/**
 * Resolve the base SHA to record in `<folder>/<fileName>` at setup time:
 * 1. If `<folder>/<fileName>` already exists with a valid SHA and all commits in
 *    `<existing>..HEAD` are WIP auto-save / ticket commits, preserve `<existing>`.
 * 2. Otherwise, if `currentSha` sits on top of contiguous `WIP auto-save` commits
 *    left by an interrupted run, walk back to the parent of the oldest contiguous
 *    WIP commit so the resumed run folds them too.
 * 3. Otherwise return `currentSha`.
 */
function resolvePersistedBaseHead(options) {
    var opts = options || {};
    var existing = readExistingBaseFile(opts.filePath, opts.readFn);
    var current = String(opts.currentSha || '').trim();
    if (canPreserveExistingBase(existing, current, opts.runCommand, opts.ticketKey)) {
        return existing;
    }
    if (!current) return null;
    return walkBackContiguousWipBase(opts.runCommand, current);
}

/**
 * Persist the setup base SHA into `<folder>/<fileName>` using the provided
 * runner and file hooks. Never throws; returns the written SHA or null.
 */
function persistBaseHeadFile(options) {
    var opts = options || {};
    if (!opts.folder || !opts.currentSha) return null;
    var filePath = opts.folder + '/' + (opts.fileName || 'dev_base_head.txt');
    var baseSha = resolvePersistedBaseHead({
        filePath: filePath,
        readFn: opts.readFn,
        currentSha: opts.currentSha,
        ticketKey: opts.ticketKey || String(opts.folder).split('/').pop(),
        runCommand: opts.runCommand
    });
    if (baseSha && typeof opts.writeFn === 'function') {
        opts.writeFn({ path: filePath, content: String(baseSha) });
    }
    return baseSha;
}

/**
 * Rework WIP squash is enabled by default (`customParams.squashReworkWip !== false`).
 */
function isReworkWipSquashEnabled(customParams) {
    if (!customParams || customParams.squashReworkWip === undefined || customParams.squashReworkWip === null) {
        return true;
    }
    return customParams.squashReworkWip === true;
}

/**
 * True when `<base>..HEAD` contains at least one `WIP auto-save` commit and is
 * not already a single commit with `safeMessage`.
 */
function canSquashWipSubjects(subjects, safeMessage) {
    if (!subjects || subjects.length === 0) return false;
    if (subjects.length === 1 && subjects[0] === safeMessage) return false;
    for (var i = 0; i < subjects.length; i++) {
        if (WIP_RE.test(subjects[i])) return true;
    }
    return false;
}

function isSelfHealMergeSubject(subject) {
    var s = String(subject || '').trim();
    if (!s) return false;
    return /^Merge (remote-tracking )?branch /i.test(s) || WIP_RE.test(s);
}

function readMergeSubjects(runCommand, range) {
    var firstParent = parseLines(runCommand('git log --first-parent --merges --format=%s ' + range));
    if (firstParent.length > 0) return firstParent;
    return parseLines(runCommand('git log --merges --format=%s ' + range));
}

function readNonMergeSubjectsAcrossMerge(runCommand, range) {
    var firstParent = parseLines(runCommand('git log --first-parent --no-merges --format=%s ' + range));
    if (firstParent.length > 0) return firstParent;
    return parseLines(runCommand('git log --no-merges --format=%s ' + range));
}

/**
 * gh-1553: when the squash range `<base>..HEAD` contains self-heal base merges,
 * the squash must reset to the NEWEST such merge — resetting to the pre-merge
 * base would flatten the merge into an ordinary commit and record base-branch
 * content as branch-owned edits (which then silently goes stale on later merges).
 * Returns the newest self-heal merge sha, or null when the range has no merges
 * or any merge is not self-heal (the caller then keeps its original base).
 */
function newestSelfHealMergeInRange(runCommand, base) {
    try {
        var merges = parseLines(runCommand('git rev-list --merges ' + base + '..HEAD'));
        if (merges.length === 0) return null;
        if (!allMergesAreSelfHeal(runCommand, base + '..HEAD')) return null;
        return merges[0];
    } catch (e) {
        return null;
    }
}

/**
 * gh-1553: resolve the squash base for squashDevelopmentWipCommits-style callers
 * whose host module is at its size pin. Resets must never cross a self-heal base
 * merge (that flattens base-branch content into branch-owned edits). Returns
 * { base, check }: the newest self-heal merge (re-validating the post-merge
 * segment) or the original base/check; null when the tail is not squashable.
 */
function narrowSquashBaseToNewestSelfHealMerge(runCommand, base, ticketKey, safeMsg, check) {
    var newestMerge = newestSelfHealMergeInRange(runCommand, base);
    if (!newestMerge) return { base: base, check: check };
    var tail = inspectSquashRange(runCommand, newestMerge + '..HEAD', ticketKey, safeMsg);
    if (tail.skipReason) return null;
    return { base: newestMerge, check: tail };
}

function allMergesAreSelfHeal(runCommand, range) {
    var mergeSubjects = readMergeSubjects(runCommand, range);
    if (mergeSubjects.length === 0) return false;
    for (var i = 0; i < mergeSubjects.length; i++) {
        if (!isSelfHealMergeSubject(mergeSubjects[i])) return false;
    }
    return true;
}

function canSquashAcrossMerges(runCommand, range, ticketKey, safeMessage) {
    try {
        if (!allMergesAreSelfHeal(runCommand, range)) return false;
        var nonMerge = readNonMergeSubjectsAcrossMerge(runCommand, range);
        if (!allSubjectsMatchWipOrTicket(nonMerge, ticketKey, safeMessage)) return false;
        return canSquashWipSubjects(nonMerge, safeMessage);
    } catch (e) {
        return false;
    }
}

/**
 * Inspect `<range>` (`<base>..HEAD`) and return `{ subjects, skipReason }`.
 * Handles both merge-free ranges and self-heal merge ranges where every
 * non-merge commit is a WIP auto-save or belongs to `ticketKey`.
 */
function inspectSquashRange(runCommand, range, ticketKey, safeMessage) {
    var merges = cleanText(runCommand('git rev-list --merges ' + range));
    if (merges) {
        if (canSquashAcrossMerges(runCommand, range, ticketKey, safeMessage)) {
            return {
                subjects: readNonMergeSubjectsAcrossMerge(runCommand, range),
                skipReason: null
            };
        }
        return { subjects: [], skipReason: 'merge commit(s) present in ' + range };
    }
    var subjects = parseLines(runCommand('git log --format=%s ' + range));
    if (!canSquashWipSubjects(subjects, safeMessage)) {
        return {
            subjects: [],
            skipReason: subjects.length <= 1 ? 'no squashing needed (<= 1 commit or already clean)' : 'no WIP auto-save commit in ' + range
        };
    }
    return { subjects: subjects, skipReason: null };
}

/**
 * Inspect rework `<range>` (`<base>..HEAD`) and return `{ subjects, skipReason }`.
 */
function canSquashReworkSubjects(subjects, ticketKey, reworkMsg) {
    if (!subjects || subjects.length < 2) return false;
    if (!allSubjectsMatchWipOrTicket(subjects, ticketKey, reworkMsg)) return false;
    return canSquashWipSubjects(subjects, null);
}

function inspectReworkSquashRange(runCommand, range, ticketKey, reworkMsg) {
    var merges = cleanText(runCommand('git rev-list --first-parent --merges ' + range)) ||
        cleanText(runCommand('git rev-list --merges ' + range));
    if (merges && !allMergesAreSelfHeal(runCommand, range)) {
        return { subjects: [], skipReason: 'non-self-heal merge commit in ' + range };
    }
    var subjects = merges
        ? readNonMergeSubjectsAcrossMerge(runCommand, range)
        : parseLines(runCommand('git log --format=%s ' + range));
    if (subjects.length < 2) {
        return { subjects: [], skipReason: 'fewer than 2 commits in ' + range };
    }
    if (!canSquashReworkSubjects(subjects, ticketKey, reworkMsg)) {
        return { subjects: [], skipReason: 'foreign or non-WIP commit in ' + range };
    }
    return { subjects: subjects, skipReason: null };
}

function isSafeNonBaseBranch(branch, baseBranch) {
    if (!branch || branch === 'HEAD') return false;
    if (branch === 'main' || branch === 'master') return false;
    return !(baseBranch && branch === baseBranch);
}

function resolveInPlaceBaseSha(opts) {
    if (isValidGitSha(opts.baseSha)) return String(opts.baseSha).trim();
    try {
        var head = cleanText(opts.runCommand('git rev-parse HEAD'));
        var walked = walkBackContiguousWipBase(opts.runCommand, head);
        return (walked && walked !== head) ? walked : null;
    } catch (e) {
        return null;
    }
}

function buildInPlaceMessage(ticketKey, commitMessage) {
    var msg = commitMessage || ((ticketKey || 'ticket') + ' WIP auto-save (squashed)');
    return String(msg).replace(/"/g, "'").replace(/[\r\n]+/g, ' ').trim();
}

function canSquashInPlace(runCommand, baseSha, ticketKey) {
    var check = inspectSquashRange(runCommand, baseSha + '..HEAD', ticketKey, null);
    if (check.skipReason) return false;
    return check.subjects.length >= 2;
}

/**
 * Squash multiple WIP auto-save commits in `<baseSha>..HEAD` into a single WIP
 * commit in-place and `--force-with-lease` push on non-publish / interrupted exits (gh-1501).
 */
/**
 * gh-1553: resolve the reset target for the in-place WIP squash. Any self-heal
 * base merge in the range must survive — squash only the segment after the
 * newest such merge. Returns the sha to reset to, or null when the range is
 * not squashable (both the full range and the post-merge segment are checked).
 */
function prepareInPlaceSquashBase(opts) {
    var baseSha = resolveInPlaceBaseSha(opts);
    if (!baseSha || !canSquashInPlace(opts.runCommand, baseSha, opts.ticketKey)) return null;
    var mergeSha = newestSelfHealMergeInRange(opts.runCommand, baseSha);
    if (mergeSha && !canSquashInPlace(opts.runCommand, mergeSha, opts.ticketKey)) return null;
    return mergeSha || baseSha;
}

function squashAndPushInPlace(options) {
    var opts = options || {};
    if (typeof opts.runCommand !== 'function') return false;
    try {
        var branch = cleanText(opts.runCommand('git rev-parse --abbrev-ref HEAD'));
        if (!isSafeNonBaseBranch(branch, opts.baseBranch)) return false;
        var baseSha = prepareInPlaceSquashBase(opts);
        if (!baseSha) return false;
        var msg = buildInPlaceMessage(opts.ticketKey, opts.commitMessage);
        opts.runCommand('git reset --soft ' + baseSha);
        opts.runCommand('git commit -m "' + msg + '"');
        opts.runCommand('git push -u origin ' + branch + ' --force-with-lease');
        return true;
    } catch (e) {
        console.warn('squashAndPushInPlace skipped:', e);
        return false;
    }
}
function resolveContextBaseBranch(ctx) {
    if (ctx.prTarget) return ctx.prTarget;
    if (ctx.baseBranch) return ctx.baseBranch;
    var gitCfg = ctx.config && ctx.config.git;
    return (gitCfg && gitCfg.baseBranch) || 'main';
}

function resolveContextRunCommand(ctx, runCommand) {
    if (typeof runCommand === 'function') return runCommand;
    if (typeof ctx.cliTool !== 'function') return null;
    return function (c) { return ctx.cliTool({ command: c }) || ''; };
}

function squashTicketWipInPlace(ctx, runCommand, readFn) {
    if (!ctx || !ctx.ticketKey) return false;
    var fn = resolveContextRunCommand(ctx, runCommand);
    if (!fn) return false;
    return squashAndPushInPlace({
        runCommand: fn,
        baseSha: readRecordedBaseSha('input/' + ctx.ticketKey + '/dev_base_head.txt', readFn || ctx.readFn),
        ticketKey: ctx.ticketKey,
        baseBranch: resolveContextBaseBranch(ctx),
        commitMessage: ctx.ticketKey + ' WIP auto-save (squashed)'
    });
}


function rangeHasRealCodeDiff(base, opts, execFn) {
    var out = cleanText(execFn(Object.assign({}, opts, {
        command: 'git diff --name-only ' + base + ' HEAD -- . ' +
            "':!outputs' ':!input' ':!.dmtools' ':!.dmtools-logs' ':!.dmtools-session-output.log'"
    })) || '');
    if (!out) return false;
    var merges = cleanText(execFn(Object.assign({}, opts, {
        command: 'git rev-list --merges ' + base + '..HEAD'
    })) || '');
    if (!merges) return true;
    var subjects = cleanText(execFn(Object.assign({}, opts, {
        command: 'git log --no-merges --format=%s ' + base + '..HEAD'
    })) || '');
    if (!subjects) return false;
    return cleanText(execFn(Object.assign({}, opts, {
        command: 'git log --no-merges --name-only --format= ' + base + '..HEAD -- . ' +
            "':!outputs' ':!input' ':!.dmtools' ':!.dmtools-logs' ':!.dmtools-session-output.log'"
    })) || '').length > 0;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        isValidGitSha: isValidGitSha,
        cleanText: cleanText,
        readExistingBaseFile: readExistingBaseFile,
        readRecordedBaseSha: readRecordedBaseSha,
        parseLines: parseLines,
        matchesTicketOrTarget: matchesTicketOrTarget,
        isWipOrTicketSubject: isWipOrTicketSubject,
        allSubjectsMatchWipOrTicket: allSubjectsMatchWipOrTicket,
        rangeHasOnlyWipOrTicketCommits: rangeHasOnlyWipOrTicketCommits,
        parseOldestContiguousWipSha: parseOldestContiguousWipSha,
        walkBackContiguousWipBase: walkBackContiguousWipBase,
        canPreserveExistingBase: canPreserveExistingBase,
        resolvePersistedBaseHead: resolvePersistedBaseHead,
        persistBaseHeadFile: persistBaseHeadFile,
        isReworkWipSquashEnabled: isReworkWipSquashEnabled,
        canSquashWipSubjects: canSquashWipSubjects,
        isSelfHealMergeSubject: isSelfHealMergeSubject,
        allMergesAreSelfHeal: allMergesAreSelfHeal,
        newestSelfHealMergeInRange: newestSelfHealMergeInRange,
        narrowSquashBaseToNewestSelfHealMerge: narrowSquashBaseToNewestSelfHealMerge,
        canSquashAcrossMerges: canSquashAcrossMerges,
        inspectSquashRange: inspectSquashRange,
        canSquashReworkSubjects: canSquashReworkSubjects,
        inspectReworkSquashRange: inspectReworkSquashRange,
        isSafeNonBaseBranch: isSafeNonBaseBranch,
        resolveInPlaceBaseSha: resolveInPlaceBaseSha,
        buildInPlaceMessage: buildInPlaceMessage,
        canSquashInPlace: canSquashInPlace,
        squashAndPushInPlace: squashAndPushInPlace,
        resolveContextBaseBranch: resolveContextBaseBranch,
        resolveContextRunCommand: resolveContextRunCommand,
        squashTicketWipInPlace: squashTicketWipInPlace,
        rangeHasRealCodeDiff: rangeHasRealCodeDiff

    };
}
