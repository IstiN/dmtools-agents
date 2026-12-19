/**
 * tokenUsageAnchor.js — run-title anchoring + leg-fallback primitives for
 * the token-usage row projection (gh-1108 vocabulary), extracted from
 * aiTeammateTokenUsageReporter.js: the module-size ratchet owns the split
 * (the reporter aliases these back through direct module references, call
 * semantics unchanged).
 *
 * ONE title vocabulary with teammateEventDedup: the issue anchor via
 * issueOfRunName (stub '#<n>' and factory 'gh-<n>' families, trailing-digit
 * guarded), the leg via legOfRunName (stub tail / '▶ leg (SM)' / emoji
 * families), plus a whole-token 'pr-<n>' scan for the PR-anchored dispatch
 * slot (the stub's '· pr-<N>', gh-1075). pr wins over issue — the finer
 * anchor when a title carries both.
 *
 * Pure string functions, no Node APIs, JSON-safe data.
 */

'use strict';

var teammateEventDedup = require('./teammateEventDedup.js');

/** The whole-token 'pr-<n>' scan: a pr number NOT immediately followed by
 *  another digit (so 'pr-12' never matches inside 'pr-123'). First match
 *  wins; null when the title carries none. */
function prAnchorOf(text) {
    var re = /(?:^|[^0-9a-zA-Z])pr-(\d+)/g;
    var m = re.exec(text);
    while (m) {
        var after = text.charAt(m.index + m[0].length);
        if (after === '' || after < '0' || after > '9') return parseInt(m[1], 10);
        m = re.exec(text);
    }
    return null;
}

/**
 * Run title → token-row anchor. Returns { key, pr, issue, leg }; key is
 * null when NEITHER anchor resolves — an unresolvable run yields no row,
 * never a wrong key.
 */
function parseRunAnchor(title) {
    var text = String(title || '');
    var pr = prAnchorOf(text);
    var issue = teammateEventDedup.issueOfRunName(text);
    return {
        pr: pr,
        issue: issue,
        leg: teammateEventDedup.legOfRunName(text) || '',
        key: pr != null ? 'pr-' + pr : (issue != null ? 'issue-' + issue : null)
    };
}

/**
 * Leg fallback when the title carries none (pre-gh-1065 event-path titles):
 * the runner-config basename family — *rework* → rework, *review* → review,
 * *develop* → dev, else '' (honest unknown; resolveLeg's rework-first
 * discipline from js/factory/token_usage.js).
 */
function legFromAgent(agent) {
    var stem = String(agent || '');
    if (!stem) return '';
    if (stem.indexOf('rework') !== -1) return 'rework';
    if (stem.indexOf('review') !== -1) return 'review';
    if (stem.indexOf('develop') !== -1) return 'dev';
    return '';
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        prAnchorOf: prAnchorOf,
        parseRunAnchor: parseRunAnchor,
        legFromAgent: legFromAgent
    };
}
