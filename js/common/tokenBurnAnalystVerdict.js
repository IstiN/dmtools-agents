/**
 * tokenBurnAnalystVerdict — the strict-verdict parser + the report comment
 * assembly for the token-burn analyst post action (extracted from
 * tokenBurnAnalystPost.js: the module-size ratchet owns one verdict module;
 * the pack file aliases these in, exports and call sites unchanged).
 *
 * The verdict line contract (analyst prompt Step 4, v0.2.1): FIRST
 * single-line strict JSON object carrying a verdict class, tolerating fence
 * markers and noise lines. The comment body is the dedup-marker + verdict
 * report posted onto the family's filed [token-burn] issues.
 *
 * GraalJS-compatible: var declarations, plain functions, no arrow functions,
 * no Node APIs, no dmtools globals (pure — everything arrives as arguments).
 */

'use strict';

var VERDICT_CLASSES = ['active-burn', 'contained', 'clean'];
var CAUSE_CLASSES = ['tracked-file', 'provider', 'human-owned', 'unknown'];
var MARKER_PREFIX = '<!-- token-burn-analyst: ';
var MARKER_SUFFIX = ' -->';
var MAX_REPORT_CHARS = 60000;

/** Route a parsed verdict object to its class; null when it matches no contract. */
function resolveVerdictClass(parsed) {
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.verdict === 'string' && VERDICT_CLASSES.indexOf(parsed.verdict) !== -1) {
        return parsed.verdict;
    }
    return null;
}

/** Raw shapes[].keys -> trimmed, deduped, first-seen key names. */
function shapeKeyNames(shape) {
    var keys = Array.isArray(shape.keys) ? shape.keys : [];
    var keyNames = [];
    for (var i = 0; i < keys.length; i++) {
        var k = String(keys[i] || '').trim();
        if (k && keyNames.indexOf(k) === -1) keyNames.push(k);
    }
    return keyNames;
}

/** The cause class; anything outside the contract degrades to 'unknown'. */
function shapeCauseClass(shape) {
    var cause = String(shape.cause || '').trim();
    return CAUSE_CLASSES.indexOf(cause) !== -1 ? cause : 'unknown';
}

function normalizeShape(raw) {
    var shape = raw && typeof raw === 'object' ? raw : {};
    return {
        shape: String(shape.shape || '').trim(),
        keys: shapeKeyNames(shape),
        cause: shapeCauseClass(shape),
        evidence: String(shape.evidence || '').trim()
    };
}

/** Raw parsed.shapes -> normalizeShape per entry ([] when absent/not an array). */
function arrayOfNormalized(parsed) {
    var shapes = Array.isArray(parsed && parsed.shapes) ? parsed.shapes : [];
    var normalized = [];
    for (var s = 0; s < shapes.length; s++) normalized.push(normalizeShape(shapes[s]));
    return normalized;
}

/** Raw parsed.stopActions -> trimmed non-empty strings (order preserved). */
function trimmedStopActions(parsed) {
    var stopActions = Array.isArray(parsed && parsed.stopActions) ? parsed.stopActions : [];
    var actions = [];
    for (var a = 0; a < stopActions.length; a++) {
        var action = String(stopActions[a] || '').trim();
        if (action) actions.push(action);
    }
    return actions;
}

/** First single-line strict JSON object in the response that carries an
 *  analyst verdict class. Tolerates fence markers, leading whitespace and
 *  noise lines before/after (the FIRST contract line still wins). */
function parseVerdict(responseText) {
    /** Cheap shape filter before JSON.parse: '{'-wrapped line mentioning "verdict". */
    function looksLikeVerdictLine(line) {
        if (line.length < 2 || line.charAt(0) !== '{' || line.charAt(line.length - 1) !== '}') return false;
        return line.indexOf('"verdict"') !== -1;
    }
    /** Strip a markdown fence prefix ("```json") if the agent wrapped the line. */
    function stripFence(line) {
        var stripped = line;
        while (stripped.charAt(0) === '`') {
            var nl = stripped.indexOf('\n');
            if (nl === -1) return '';
            stripped = stripped.substring(nl + 1);
        }
        return stripped;
    }
    /** Verdict object from a parsed strict-JSON line (null if no contract class). */
    function verdictFromParsed(parsed, lineNumber) {
        var verdictClass = resolveVerdictClass(parsed);
        if (verdictClass === null) return null;
        var spend = (parsed.spend && typeof parsed.spend === 'object' &&
            !Array.isArray(parsed.spend)) ? parsed.spend : {};
        return {
            verdict: verdictClass,
            shapes: arrayOfNormalized(parsed),
            spend: spend,
            stopActions: trimmedStopActions(parsed),
            summary: typeof parsed.summary === 'string' ? parsed.summary : '',
            line: lineNumber
        };
    }
    if (!responseText) return null;
    var lines = String(responseText).split('\n');
    for (var i = 0; i < lines.length; i++) {
        var line = stripFence(lines[i]).trim();
        if (!looksLikeVerdictLine(line)) continue;
        try {
            var verdict = verdictFromParsed(JSON.parse(line), i + 1);
            if (verdict) return verdict;
        } catch (e) {
            // not JSON — keep scanning
        }
    }
    return null;
}

// ── comment assembly + dedup marker ──────────────────────────────────────────

/** FNV-1a 32-bit, hex 8 chars (no Node crypto in GraalJS). */
function verdictHash(text) {
    var hash = 0x811c9dc5;
    for (var i = 0; i < text.length; i++) {
        hash = hash ^ (text.charCodeAt(i) & 0xff);
        hash = (hash * 0x01000193) & 0xffffffff;
    }
    var hex = (hash >>> 0).toString(16);
    while (hex.length < 8) hex = '0' + hex;
    return hex;
}

/** The response below the verdict line (the report the prompt wrote). */
function reportBelowVerdict(responseText) {
    var lines = String(responseText || '').split('\n');
    var start = 0;
    for (var i = 0; i < lines.length; i++) {
        if (lines[i].indexOf('"verdict"') !== -1) {
            start = i + 1;
            break;
        }
    }
    var report = lines.slice(start).join('\n').trim();
    if (report.length > MAX_REPORT_CHARS) {
        report = report.substring(0, MAX_REPORT_CHARS) + '\n... (truncated)';
    }
    return report;
}

/** Comment body pieces: dedup marker + verdict header + summary block. */
function verdictHeaderLines(verdict) {
    var lines = [];
    lines.push(MARKER_PREFIX + verdictHash(JSON.stringify(verdict)) + MARKER_SUFFIX);
    lines.push('## Token-burn analyst verdict: `' + verdict.verdict + '`');
    lines.push('');
    if (verdict.summary) {
        lines.push(verdict.summary);
        lines.push('');
    }
    return lines;
}

/** One bullet per verdict shape, then a blank line when any were written. */
function verdictShapeLines(verdict) {
    var lines = [];
    for (var s = 0; s < verdict.shapes.length; s++) {
        var shape = verdict.shapes[s];
        lines.push('- **' + (shape.shape || 'unshaped') + '** (' + shape.cause + '): ' +
            shape.keys.join(', ') + (shape.evidence ? ' — ' + shape.evidence : ''));
    }
    if (verdict.shapes.length > 0) lines.push('');
    return lines;
}

/** The per-verdict-class notice lines (clean = closing rationale, contained
 *  = triage routing). */
function verdictNoticeLines(verdict) {
    var lines = [];
    if (verdict.verdict === 'clean') {
        lines.push('_Noise verdict — closing rationale for the humans. This issue is NOT closed by the analyst; humans close._');
        lines.push('');
    }
    if (verdict.verdict === 'contained') {
        lines.push('_The machinery already tripped; this report routes the triage (repair vs escalation vs close)._');
        lines.push('');
    }
    return lines;
}

/** The report below the verdict line, fenced (absent report -> no block). */
function reportLines(responseText) {
    var lines = [];
    var report = reportBelowVerdict(responseText);
    if (report) {
        lines.push('---');
        lines.push('');
        lines.push(report);
        lines.push('');
    }
    return lines;
}

/** Comment body: dedup marker + verdict header + shapes + the full report. */
function buildCommentBody(verdict, responseText) {
    var lines = verdictHeaderLines(verdict);
    lines = lines.concat(verdictShapeLines(verdict));
    lines = lines.concat(verdictNoticeLines(verdict));
    lines = lines.concat(reportLines(responseText));
    lines.push('---');
    lines.push('<sub>Posted by the token_burn_analyst agent leg. The analyst never assigns and never closes.</sub>');
    return lines.join('\n');
}

/** mcpParse-lite: pull the comment array out of a bridge payload shape. */
function mcpCommentList(res) {
    if (!res) return [];
    if (Object.prototype.toString.call(res.items) === '[object Array]') return res.items;
    if (Object.prototype.toString.call(res.comments) === '[object Array]') return res.comments;
    return [];
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        parseVerdict: parseVerdict,
        resolveVerdictClass: resolveVerdictClass,
        normalizeShape: normalizeShape,
        verdictHash: verdictHash,
        reportBelowVerdict: reportBelowVerdict,
        buildCommentBody: buildCommentBody,
        mcpCommentList: mcpCommentList,
        VERDICT_CLASSES: VERDICT_CLASSES,
        MARKER_PREFIX: MARKER_PREFIX,
        MARKER_SUFFIX: MARKER_SUFFIX
    };
}
