/**
 * tokenBurnAnalystFiling — the fixture-shape normalizers + the filed-issue
 * collector for the token-burn analyst dossier (extracted from
 * tokenBurnAnalystContext.js: the module-size ratchet owns one filing
 * module; the pack file and the dossier module alias these in, call sites
 * and exports unchanged).
 *
 * Fixture contract shapes (analyst-test s-* inputs, 8/8 runs): labelNames /
 * normalizeRun / normalizeTokenRow / groupStrikes / buildFuse and the
 * by-number filed-issue index (this tick's verdict records first, then the
 * open tb:<key> issues the dedup search still finds).
 *
 * GraalJS-compatible: var/plain functions, no Node APIs, no dmtools globals.
 */

'use strict';

// The analyst never widens the defender's frame: struck keys beyond this cap
// are reported as keysOmitted, not probed (defender maxKeysPerTick default).
var CAP_KEYS = 25;

/** Display name out of one label (a string or a {name|Name} object). */
function labelDisplayName(label) {
    var name = (label && typeof label === 'object') ? (label.name || label.Name) : label;
    return name ? String(name).trim() : '';
}

/** Label list (strings or {name} objects) -> display names. */
function labelNames(labels) {
    var names = [];
    if (!Array.isArray(labels)) return names;
    for (var i = 0; i < labels.length; i++) {
        var name = labelDisplayName(labels[i]);
        if (name && names.indexOf(name) === -1) names.push(name);
    }
    return names;
}

/** 'gh-154' / 'pr-45' -> 154 (tokenBurnReaction.anchorNumberFromKey parity); null otherwise. */
function anchorNumberFromKey(key) {
    var m = /^(?:gh|pr)-(\d+)$/.exec(String(key || ''));
    return m ? parseInt(m[1], 10) : null;
}

function keyKind(key) {
    return String(key || '').indexOf('pr-') === 0 ? 'pr' : 'issue';
}

/** The reliable array check (no Node APIs; cross-realm safe). */
/** null when the field is absent (undefined/null), the raw value otherwise. */
function fieldOrNull(value) {
    return (value !== undefined && value !== null) ? value : null;
}

/** startedAt/endedAt-style stamp: the raw value or null. */
function stampOrNull(value) {
    return value || null;
}

/** The run's leg: the strike's legType wins over the run's own. */
function runLeg(legType, r) {
    return String(legType || r.leg || '');
}

/** Verdict strike runs -> fixture concludedRuns shape (leg inferred from the strike). */
function normalizeRun(run, legType) {
    var r = run || {};
    return {
        runId: fieldOrNull(r.runId),
        url: String(r.url || ''),
        conclusion: String(r.conclusion || ''),
        startedAt: stampOrNull(r.startedAt),
        endedAt: stampOrNull(r.endedAt),
        durationMinutes: fieldOrNull(r.durationMinutes),
        leg: runLeg(legType, r)
    };
}

/** at/rowAt dual-field stamp (both spellings appear in the wild). */
function rowAtStamp(r) {
    return r.at || r.rowAt || null;
}

/** request count when numeric; absent/junk -> null (the analyst's tokens:null honesty). */
function numericOrNull(value) {
    return typeof value === 'number' ? value : null;
}

/** The row's key: the row's own wins over the strike key. */
function rowKey(r, key) {
    return String(r.key || key || '');
}

/** Verdict strike row -> fixture tokenRow shape: request counts + source only
 *  (the proven dossier carries NO token amounts — the analyst's tokens:null
 *  honesty is a behavior-test finding, keep it). */
function normalizeTokenRow(row, key) {
    var r = row || {};
    return {
        key: rowKey(r, key),
        leg: String(r.leg || ''),
        requests: numericOrNull(r.requests),
        source: String(r.source || ''),
        rowAt: rowAtStamp(r),
        runId: fieldOrNull(r.runId)
    };
}

/** Group strikes by key, preserving first-seen order, capped at CAP_KEYS. */
function groupStrikes(strikes) {
    var groups = {};
    var order = [];
    var omitted = [];
    for (var i = 0; i < strikes.length; i++) {
        var strike = strikes[i] || {};
        var key = String(strike.key || '');
        if (!key) continue;
        if (groups[key]) {
            groups[key].push(strike);
            continue;
        }
        if (order.length >= CAP_KEYS) {
            if (omitted.indexOf(key) === -1) omitted.push(key);
            continue;
        }
        groups[key] = [strike];
        order.push(key);
    }
    return { groups: groups, order: order, omitted: omitted };
}

/** Unique legTypes / predicates across the family's strikes. */
function uniqueValues(listOfStrikes, field) {
    var values = [];
    for (var i = 0; i < listOfStrikes.length; i++) {
        var v = String(listOfStrikes[i][field] || '').trim();
        if (v && values.indexOf(v) === -1) values.push(v);
    }
    return values;
}

/** The fuse line the params file carries: 'token-burn strike gh-1/dev/P1 streak 2/2 (tick <at>)'. */
function buildFuse(family, verdict) {
    var first = family.strikeRecords[0] || {};
    var head = family.keys.join('+') + '/' + String(first.legType || '?') + '/' + String(first.predicate || '?');
    var streak = first.streak !== undefined ? ' streak ' + first.streak + '/' + first.threshold : '';
    var tick = verdict && verdict.generatedAt ? ' (tick ' + verdict.generatedAt + ')' : '';
    return 'token-burn strike ' + head + streak + tick;
}

/** Merge label names an existing record missed (verdict records carry none;
 *  the tb: search hit knows the real label set). */
function mergeIssueLabels(byNumber, number, labels) {
    var names = labelNames(labels);
    for (var i = 0; i < names.length; i++) {
        if (byNumber[number].labels.indexOf(names[i]) === -1) byNumber[number].labels.push(names[i]);
    }
}

/** One filed-issue record in the fixture shape; a known number only merges labels. */
function recordFiledIssue(byNumber, order, number, title, labels, filedBy) {
    if (number === null || number === undefined) return;
    if (byNumber[number] !== undefined) {
        mergeIssueLabels(byNumber, number, labels);
        return;
    }
    byNumber[number] = {
        number: number,
        title: String(title || ''),
        state: 'open',
        labels: labelNames(labels),
        assignee: null, // the defender never assigns (tokenBurnIo contract)
        filedBy: filedBy
    };
    order.push(number);
}

/** The filed-issue number out of one verdict record shape (issueNumber, or
 *  the dedup hit's existingIssue); undefined for junk records. */
function verdictRecordNumber(rec) {
    if (!rec) return undefined;
    if (rec.issueNumber !== undefined && rec.issueNumber !== null) return rec.issueNumber;
    return rec.existingIssue;
}

/** One verdict record list (filed / duplicates) into the byNumber index. */
function appendVerdictRecords(byNumber, order, records, tick) {
    var list = Array.isArray(records) ? records : [];
    for (var i = 0; i < list.length; i++) {
        var rec = list[i];
        var number = verdictRecordNumber(rec);
        if (number === undefined || number === null) continue;
        recordFiledIssue(byNumber, order, number, rec.title, [], 'token-burn defender tick ' + tick);
    }
}

/** Filing records from the verdict itself (filed + duplicates lists). */
function filedFromVerdict(byNumber, order, verdict, tick) {
    var lists = [verdict.filed, verdict.duplicates];
    for (var l = 0; l < lists.length; l++) {
        appendVerdictRecords(byNumber, order, lists[l], tick);
    }
}

/** Open tb:<key> issues for ONE key (best effort: a failed search logs + skips). */
function searchTbIssues(io, cfg, key) {
    try {
        return io.searchOpenIssuesByLabel(cfg, 'tb:' + key) || [];
    } catch (eSearch) {
        console.error('token_burn_analyst: tb: search failed for ' + key + ' (' + eSearch + ')');
        return [];
    }
}

/** Open tb:<key> issues into the byNumber index (order preserved). */
function appendSearchIssues(byNumber, order, open, key) {
    for (var o = 0; o < open.length; o++) {
        var issue = open[o] || {};
        if (issue.number === undefined || issue.number === null) continue;
        recordFiledIssue(byNumber, order, issue.number, issue.title, issue.labels,
            'open tb:' + key + ' issue found at dossier build time');
    }
}

/** Open tb:<key> issues the dedup search still finds, for every family key. */
function filedFromSearch(byNumber, order, io, cfg, keys) {
    if (!io || !io.searchOpenIssuesByLabel) return;
    for (var k = 0; k < keys.length; k++) {
        appendSearchIssues(byNumber, order, searchTbIssues(io, cfg, keys[k]), keys[k]);
    }
}

/** Filed/known [token-burn] issues for the family: this tick's verdict records
 *  first, then the open tb:<key> issues the dedup search still finds. */
function collectFiledIssues(verdict, io, cfg, keys) {
    var byNumber = {};
    var order = [];
    var tick = verdict && verdict.generatedAt ? verdict.generatedAt : 'recent tick';
    filedFromVerdict(byNumber, order, verdict, tick);
    filedFromSearch(byNumber, order, io, cfg, keys);
    var filed = [];
    for (var f = 0; f < order.length; f++) filed.push(byNumber[order[f]]);
    return filed;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        labelNames: labelNames,
        anchorNumberFromKey: anchorNumberFromKey,
        keyKind: keyKind,
        normalizeRun: normalizeRun,
        normalizeTokenRow: normalizeTokenRow,
        groupStrikes: groupStrikes,
        uniqueValues: uniqueValues,
        buildFuse: buildFuse,
        collectFiledIssues: collectFiledIssues,
        CAP_KEYS: CAP_KEYS
    };
}
