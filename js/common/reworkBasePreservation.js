/**
 * Base-branch preservation guard for PR rework legs.
 *
 * Root cause (live PR #1638 rework 52825840221): when `preCliReworkSetup`
 * starts a rework pass with merge conflicts (`input/<key>/merge_conflicts.md`
 * present), `git merge origin/<baseBranch> --no-commit --no-ff` leaves
 * conflict markers in the working tree. An agent resolving conflicts by hand
 * can accidentally stage leftover markers (`<<<<<<<` / `=======` / `>>>>>>>`)
 * into `HEAD` or discard lines that landed on `origin/<baseBranch>` in
 * parallel PRs (e.g. newly registered test suites in `run_all.json` or hooks
 * in `prLifecycleActions.js`).
 *
 * Pure parsing + deps-injected command runner so unit tests run hermetically
 * without touching git or network. GraalJS-clean (`var` + plain functions).
 */
'use strict';

var CONFLICT_BULLET_RE = /^-\s+`([^`\n]+)`\s*$/gm;
var COMMITTED_MARKER_RE = /^(?:[^\n]*:)?(?:<{7}(?:\s|$)|={7}\r?$|>{7}(?:\s|$))/m;

/** Extract conflicted file paths listed in `merge_conflicts.md`. */
function parseConflictFilesMarkdown(markdown) {
    if (!markdown || typeof markdown !== 'string') return [];
    var files = [];
    var m;
    CONFLICT_BULLET_RE.lastIndex = 0;
    while ((m = CONFLICT_BULLET_RE.exec(markdown)) !== null) {
        var f = m[1].trim();
        if (f && files.indexOf(f) === -1) files.push(f);
    }
    return files;
}

/** Shell-quote a single argument with POSIX single quotes. */
function shellQuote(value) {
    return "'" + String(value == null ? '' : value).replace(/'/g, "'\\''") + "'";
}

function isDiffRemovedContentLine(line) {
    return line.charAt(0) === '-' && line.indexOf('---') !== 0;
}

function consumeDiffLine(byFile, current, line) {
    if (line.indexOf('diff --git ') === 0) return null;
    if (line.indexOf('--- a/') === 0) {
        var next = line.substring(6).trim();
        if (!byFile[next]) byFile[next] = [];
        return next;
    }
    if (current && isDiffRemovedContentLine(line)) {
        var trimmed = line.substring(1).trim();
        if (trimmed.length >= 4) byFile[current].push(trimmed);
    }
    return current;
}

/** Parse removed (`-`) content lines per file from a unified diff (`-U0`). */
function parseRemovedLinesByFile(diffText) {
    var byFile = {};
    if (!diffText || typeof diffText !== 'string') return byFile;
    var lines = diffText.split('\n');
    var current = null;
    for (var i = 0; i < lines.length; i++) {
        current = consumeDiffLine(byFile, current, lines[i]);
    }
    return byFile;
}

function toCountMap(items) {
    var counts = {};
    for (var i = 0; i < (items || []).length; i++) {
        var k = items[i];
        counts[k] = (counts[k] || 0) + 1;
    }
    return counts;
}

function diffDroppedForOneFile(knownRemovals, afterList) {
    var knownCounts = toCountMap(knownRemovals);
    var fileDropped = [];
    for (var j = 0; j < afterList.length; j++) {
        var line = afterList[j];
        if (knownCounts[line] > 0) {
            knownCounts[line]--;
        } else {
            fileDropped.push(line);
        }
    }
    return fileDropped;
}

/**
 * Compare removed lines relative to `origin/<base>` AFTER conflict resolution
 * against both:
 *   1. `preMergeDiff` (`origin/<base>...<baseHead>`): removals the PR already
 *      carried before this rework pass; and
 *   2. `legOwnDiff` (`<baseHead>..HEAD`, optional): lines present in `<baseHead>`
 *      that THIS rework leg intentionally deleted as part of fixing review
 *      findings.
 *
 * Subtracting both leaves ONLY lines that arrived on `origin/<base>` after the
 * PR branched (absent from `<baseHead>`) and were dropped during conflict
 * resolution.
 */
function findDroppedBaseLines(preMergeDiff, postMergeDiff, conflictFiles, legOwnDiff) {
    var beforeByFile = parseRemovedLinesByFile(preMergeDiff);
    var legOwnByFile = parseRemovedLinesByFile(legOwnDiff);
    var afterByFile = parseRemovedLinesByFile(postMergeDiff);
    var dropped = [];
    var files = conflictFiles || [];
    for (var i = 0; i < files.length; i++) {
        var file = files[i];
        var afterList = afterByFile[file] || [];
        var known = (beforeByFile[file] || []).concat(legOwnByFile[file] || []);
        var fileDropped = afterList.length ? diffDroppedForOneFile(known, afterList) : [];
        if (fileDropped.length > 0) {
            dropped.push({ file: file, lines: fileDropped.slice(0, 8), total: fileDropped.length });
        }
    }
    return dropped;
}

function truncatePreviewLine(l) {
    return l.length > 90 ? l.substring(0, 87) + '...' : l;
}

function formatDroppedReport(baseBranch, dropped) {
    if (!dropped || !dropped.length) return '';
    var parts = [
        'Base-branch preservation check (' + baseBranch + '): conflict resolution dropped ' +
            dropped.length + ' conflicted file(s)\' upstream lines from origin/' + baseBranch + ':'
    ];
    for (var i = 0; i < dropped.length; i++) {
        var d = dropped[i];
        parts.push('  - ' + d.file + ' (' + d.total + ' dropped upstream line(s)): ' +
            d.lines.slice(0, 3).map(truncatePreviewLine).join(' | '));
    }
    parts.push('Re-check `git diff origin/' + baseBranch + '...HEAD -- <file>` and restore upstream additions that belong to ' + baseBranch + '.');
    return parts.join('\n');
}

function readTextOrNull(readFile, path) {
    try {
        var raw = readFile(path);
        return raw ? String(raw) : null;
    } catch (e) {
        return null;
    }
}

function isHexSha(s) {
    return /^[0-9a-f]{7,40}$/i.test(String(s || '').trim());
}

function buildPathspecArgs(files) {
    return (files || []).map(shellQuote).join(' ');
}

function execOrMessage(exec, command) {
    try {
        return String(exec(command) || '').trim();
    } catch (e) {
        return String((e && e.message) || e || '').trim();
    }
}

/**
 * Check BOTH the committed `HEAD` tree (`git grep` — catches markers the agent
 * staged and committed!) AND the live working tree/index (`git diff --check`).
 */
function findConflictMarkers(exec, pathArgs) {
    var headHits = execOrMessage(exec, "git grep -nE '^(<{7}( |$)|={7}$|>{7}( |$))' HEAD -- " + pathArgs);
    if (headHits && COMMITTED_MARKER_RE.test(headHits)) return headHits;
    var wtHits = execOrMessage(exec, 'git diff --check HEAD -- ' + pathArgs);
    return /conflict marker/i.test(wtHits) ? wtHits : '';
}

function probeDroppedLines(exec, baseBranch, baseHead, pathArgs, conflictFiles) {
    try {
        var qBase = 'origin/' + shellQuote(baseBranch);
        var qHead = shellQuote(baseHead);
        var preDiff = String(exec('git diff -U0 ' + qBase + '...' + qHead + ' -- ' + pathArgs) || '');
        var legOwnDiff = String(exec('git diff -U0 ' + qHead + '..HEAD -- ' + pathArgs) || '');
        var postDiff = String(exec('git diff -U0 ' + qBase + '...HEAD -- ' + pathArgs) || '');
        var dropped = findDroppedBaseLines(preDiff, postDiff, conflictFiles, legOwnDiff);
        return { ok: true, conflictFiles: conflictFiles, dropped: dropped, warning: formatDroppedReport(baseBranch, dropped) };
    } catch (eDiff) {
        return { ok: true, conflictFiles: conflictFiles, dropped: [], warning: '' };
    }
}

/** Audit a rework branch after conflict resolution for leftover markers or dropped upstream lines. */
function auditConflictResolution(deps) {
    var inputFolder = deps.inputFolder;
    var baseBranch = deps.baseBranch || 'main';
    var conflictFiles = parseConflictFilesMarkdown(readTextOrNull(deps.readFile, inputFolder + '/merge_conflicts.md'));
    if (!conflictFiles.length) return { ok: true, conflictFiles: [], dropped: [], warning: '' };
    var pathArgs = buildPathspecArgs(conflictFiles);
    var markerOut = findConflictMarkers(deps.exec, pathArgs);
    if (markerOut) {
        return { ok: false, reason: 'conflict-markers', conflictFiles: conflictFiles, dropped: [], warning: 'Unresolved git conflict markers remain in conflicted files:\n' + markerOut };
    }
    var baseHead = String(readTextOrNull(deps.readFile, inputFolder + '/rework_base_head.txt') || '').trim();
    if (!isHexSha(baseHead)) return { ok: true, conflictFiles: conflictFiles, dropped: [], warning: '' };
    return probeDroppedLines(deps.exec, baseBranch, baseHead, pathArgs, conflictFiles);
}

/** Ambient post-sync runner for `pushReworkChanges.commitAndPush`: throws on markers or `strictBasePreservation`. */
function enforceFromReworkPush(inputFolder, baseBranch, customParams, readFile, cmd) {
    var audit = auditConflictResolution({
        inputFolder: inputFolder,
        baseBranch: baseBranch,
        readFile: readFile,
        exec: cmd
    });
    if (!audit.ok) throw new Error(audit.warning);
    if (audit.warning) {
        if (customParams && customParams.strictBasePreservation === true) throw new Error(audit.warning);
        console.warn('⚠️ ' + audit.warning);
    }
    return audit;
}

module.exports = {
    parseConflictFilesMarkdown: parseConflictFilesMarkdown,
    parseRemovedLinesByFile: parseRemovedLinesByFile,
    findDroppedBaseLines: findDroppedBaseLines,
    formatDroppedReport: formatDroppedReport,
    auditConflictResolution: auditConflictResolution,
    enforceFromReworkPush: enforceFromReworkPush
};
