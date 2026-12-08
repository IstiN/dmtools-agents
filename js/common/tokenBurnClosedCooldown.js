/**
 * tokenBurnClosedCooldown — suppresses re-filing a tb:<key> incident when a
 * human already closed a previous tb:<key> issue AFTER every violating run in
 * the current strike window ended (e.g. flutter_agent_harness#2707 → #2714).
 */
'use strict';

var mcpParse = require('./mcpParse');

function searchClosedIssuesByLabel(cfg, label) {
    try {
        var parsed = mcpParse.parseMcp(github_search_issues({
            query: 'is:closed is:issue label:"' + String(label) + '"',
            workspace: cfg.owner || '',
            repository: cfg.name || ''
        }));
        var items = parsed.items || parsed;
        return Array.isArray(items) ? items : [];
    } catch (e) {
        console.error('token-burn: closed issue search failed for ' + label + ' (' + e + ')');
        return [];
    }
}

function collectTbLabels(key, keyStrikes) {
    var labels = ['tb:' + key];
    for (var s = 0; s < keyStrikes.length; s++) {
        var keys = (keyStrikes[s] && keyStrikes[s].sourceKeys) || [];
        for (var k = 0; k < keys.length; k++) {
            var label = 'tb:' + keys[k];
            if (labels.indexOf(label) === -1) labels.push(label);
        }
    }
    return labels;
}

function queryClosedIssues(io, cfg, label) {
    if (io && typeof io.searchClosedIssuesByLabel === 'function') {
        var res = io.searchClosedIssuesByLabel(cfg, label);
        return Array.isArray(res) ? res : [];
    }
    if (typeof github_search_issues === 'function') {
        return searchClosedIssuesByLabel(cfg, label);
    }
    return [];
}

function parseIssueClosedMs(item) {
    if (!item) return null;
    var raw = item.closed_at || item.closedAt || item.updated_at || item.updatedAt;
    var ms = raw ? Date.parse(raw) : NaN;
    return isNaN(ms) ? null : ms;
}

function maxTimestampMs(current, candidate) {
    if (candidate === null) return current;
    return current === null || candidate > current ? candidate : current;
}

function latestClosedAtMs(io, cfg, key, keyStrikes) {
    var labels = collectTbLabels(key, keyStrikes);
    var latest = null;
    for (var i = 0; i < labels.length; i++) {
        var closed = queryClosedIssues(io, cfg, labels[i]);
        for (var j = 0; j < closed.length; j++) {
            latest = maxTimestampMs(latest, parseIssueClosedMs(closed[j]));
        }
    }
    return latest;
}

function parseRunEndedMs(run) {
    if (!run) return null;
    var raw = run.endedAt || run.startedAt;
    var ms = raw ? Date.parse(raw) : NaN;
    return isNaN(ms) ? null : ms;
}

function latestStrikeRunMs(filing) {
    var latest = null;
    for (var s = 0; s < filing.length; s++) {
        var runs = (filing[s] && filing[s].runs) || [];
        for (var r = 0; r < runs.length; r++) {
            latest = maxTimestampMs(latest, parseRunEndedMs(runs[r]));
        }
    }
    return latest;
}

function suppressedByClosedIssue(io, cfg, key, keyStrikes, filing) {
    var closedMs = latestClosedAtMs(io, cfg, key, keyStrikes);
    if (closedMs === null) return false;
    var latestRunMs = latestStrikeRunMs(filing);
    return latestRunMs !== null && latestRunMs <= closedMs;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        searchClosedIssuesByLabel: searchClosedIssuesByLabel,
        latestClosedAtMs: latestClosedAtMs,
        latestStrikeRunMs: latestStrikeRunMs,
        suppressedByClosedIssue: suppressedByClosedIssue
    };
}
