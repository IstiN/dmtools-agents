/**
 * PR input-context file formatting and persistence helpers
 * (extracted from js/common/gitOps.js for the module-size ratchet — <= 500 lines).
 *
 * Pure formatting + `file_write` wrappers for `pr_info.md`, `pr_diff.txt`,
 * `pr_discussions.md`, and `pr_discussions_raw.json`; re-exported unchanged
 * from `js/common/gitOps.js`.
 */

var forkCheckout = require('./forkCheckout.js');
var agentMemorySync = require('./agentMemorySync.js');

var MAX_PR_DIFF_CONTEXT_CHARS = 12000;

function trimLargeTextForInput(content, label, maxChars) {
    var text = content || '';
    var limit = maxChars || MAX_PR_DIFF_CONTEXT_CHARS;
    if (text.length <= limit) return text;

    var headChars = Math.floor(limit * 0.65);
    var tailChars = limit - headChars;
    return [
        '# ' + label + ' Truncated',
        '',
        'Original size: ' + text.length + ' characters.',
        'Kept: first ' + headChars + ' and last ' + tailChars + ' characters.',
        '',
        'The full diff is available in the checked-out PR branch. Use `git diff` or CodeGraph for focused source navigation instead of relying only on this file.',
        '',
        '```diff',
        text.substring(0, headChars),
        '',
        '... [' + (text.length - limit) + ' characters omitted] ...',
        '',
        text.substring(text.length - tailChars),
        '```'
    ].join('\n');
}

function writeInputFile(path, content, label) {
    var text = content || '';
    console.log('Writing ' + label + ' to ' + path + ' (' + text.length + ' chars)');
    file_write({ path: path, content: text });
    console.log('Wrote ' + label + ' to ' + path);
}

function writeDiscussionsRawJson(inputFolder, rawThreads) {
    var allThreads = (rawThreads.threads || []);
    var openThreads = allThreads.filter(function(t) { return !!t && t.resolved !== true; });
    if (openThreads.length !== allThreads.length) {
        console.log('Filtered ' + (allThreads.length - openThreads.length) +
            ' already-resolved thread(s) out of pr_discussions_raw.json (gh-806 AC4)');
    }
    writeInputFile(
        inputFolder + '/pr_discussions_raw.json',
        JSON.stringify({ threads: openThreads, census: rawThreads.census || null }, null, 2),
        'pr_discussions_raw.json (' + openThreads.length + ' threads)'
    );
}

function _prInfoHeader(prDetails) {
    var prInfo = '# Pull Request Information\n\n';
    prInfo += '- **PR #**: ' + prDetails.number + '\n';
    prInfo += '- **URL**: ' + prDetails.html_url + '\n';
    prInfo += '- **Title**: ' + prDetails.title + '\n';
    prInfo += '- **Author**: ' + (prDetails.user ? prDetails.user.login : 'unknown') + '\n';
    prInfo += '- **Branch**: `' + (prDetails.head ? prDetails.head.ref : 'unknown') +
              '` → `' + (prDetails.base ? prDetails.base.ref : 'unknown') + '`\n';
    if (prDetails.head && prDetails.head.sha) {
        prInfo += '- **Head SHA**: `' + prDetails.head.sha + '`\n';
    }
    prInfo += forkCheckout.forkHeadInfoLine(prDetails);
    return prInfo;
}

function _prInfoStats(prDetails) {
    var prInfo = '- **State**: ' + prDetails.state + '\n';
    prInfo += '- **Files Changed**: ' + (prDetails.changed_files || 0) + '\n';
    prInfo += '- **Additions**: +' + (prDetails.additions || 0) + '\n';
    prInfo += '- **Deletions**: -' + (prDetails.deletions || 0) + '\n';
    prInfo += '- **Created**: ' + (prDetails.created_at || '') + '\n';
    prInfo += '- **Updated**: ' + (prDetails.updated_at || '') + '\n';
    return prInfo;
}

function _prInfoMarkdown(prDetails) {
    var prInfo = _prInfoHeader(prDetails) + _prInfoStats(prDetails);
    if (prDetails.body) {
        prInfo += '\n## PR Description\n\n' + prDetails.body + '\n';
    }
    return prInfo;
}

function writePRContext(inputFolder, prDetails, diff, markdown, rawThreads) {
    writeInputFile(inputFolder + '/pr_info.md', _prInfoMarkdown(prDetails), 'pr_info.md');
    var diffContext = trimLargeTextForInput(diff || 'No diff available', 'PR Diff', MAX_PR_DIFF_CONTEXT_CHARS);
    writeInputFile(inputFolder + '/pr_diff.txt', diffContext, 'pr_diff.txt');
    if (markdown) {
        writeInputFile(inputFolder + '/pr_discussions.md', markdown, 'pr_discussions.md');
    }
    if (rawThreads) {
        writeDiscussionsRawJson(inputFolder, rawThreads);
    }
    console.log('✅ PR context written to', inputFolder);
    agentMemorySync.prepareLegFromAmbientGlobals('review', null, null, null, inputFolder, diff);
}

module.exports = {
    trimLargeTextForInput: trimLargeTextForInput,
    writeInputFile: writeInputFile,
    writeDiscussionsRawJson: writeDiscussionsRawJson,
    writePRContext: writePRContext
};
