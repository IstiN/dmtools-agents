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
    var seen = {};
    var out = [];
    function add(raw) {
        var label = 'tb:' + raw;
        if (!seen[label]) {
            seen[label] = true;
            out.push(label);
        }
    }
    add(key);
    keyStrikes.forEach(function (st) {
        ((st && st.sourceKeys) || []).forEach(add);
    });
    return out;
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

function parseIsoMs(raw) {
    var ms = raw ? Date.parse(raw) : NaN;
    return isNaN(ms) ? null : ms;
}

function maxTimestampMs(current, candidate) {
    if (candidate === null) return current;
    return current === null || candidate > current ? candidate : current;
}

function latestClosedAtMs(io, cfg, key, keyStrikes) {
    var latest = null;
    collectTbLabels(key, keyStrikes).forEach(function (label) {
        queryClosedIssues(io, cfg, label).forEach(function (item) {
            var raw = item && (item.closed_at || item.closedAt || item.updated_at || item.updatedAt);
            latest = maxTimestampMs(latest, parseIsoMs(raw));
        });
    });
    return latest;
}

function latestStrikeRunMs(filing) {
    var latest = null;
    filing.forEach(function (st) {
        ((st && st.runs) || []).forEach(function (run) {
            latest = maxTimestampMs(latest, parseIsoMs(run && (run.endedAt || run.startedAt)));
        });
    });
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
