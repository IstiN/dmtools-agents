/**
 * ciCrapViolations.js — crap4dart tabular report & CRAP Ratchet violation
 * extractors + GitHub Actions ISO-8601 timestamp stripper.
 *
 * Extracted from ciViolations.js so both modules stay cleanly under the
 * 500-line / 40-function module-size budget and CRAP <= 8.
 * Pure module — no dmtools globals, GraalJS-clean (`var`, plain functions).
 */
'use strict';

var CRAP_THRESHOLD_RE = /(?:CRAP threshold exceeded:\s*[\d.]+\s*>\s*([\d.]+)|Max CRAP:\s*[\d.]+\s*(?:—\s*FAIL(?:ED)?\s*\(threshold:?\s*([\d.]+)\)|\(threshold:?\s*([\d.]+)\)\s*—\s*FAIL(?:ED)?))/i;
var RATCHET_LINE_RE = /^(?:REGRESSION|NEW\s*>\s*[\d.]+)\s+([A-Za-z0-9_.\-\/\\]+)::([^\s|`*]+):\s*(.+?)\s*$/;
var TABLE_ROW_RE = /^\s*([\d.]+)\s+(?:[\d.]+|N\/A)\s+(?:[\d.]+|N\/A)\s+(\d+)\s+([^\s|`]+)\s+([A-Za-z0-9_.\-\/\\:]+):(\d+)\s*$/;

/** Strip optional GitHub Actions ISO-8601 timestamp prefix ("2027-01-01T07:45:48.3334257Z "). */
function stripActionsTimestamp(line) {
    return String(line === null || line === undefined ? '' : line)
        .replace(/^\uFEFF?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s+/, '');
}

/** Extract failing CRAP threshold from crap4dart/crap4js summary lines, or null when passed/absent. */
function detectCrapTableThreshold(lines) {
    for (var i = 0; i < lines.length; i++) {
        var m = lines[i].match(CRAP_THRESHOLD_RE);
        if (m) return parseFloat([m[1], m[2], m[3]].filter(Boolean)[0]);
    }
    return null;
}

/** crap4dart/crap4js CRAP Ratchet ("REGRESSION" / "NEW > T") lines. */
function crapRatchetViolations(lines, checkName, taken, out) {
    lines.forEach(function(line, idx) {
        if (taken[idx]) return;
        var m = line.match(RATCHET_LINE_RE);
        if (!m) return;
        taken[idx] = true;
        out.push({ check: checkName, rule: 'crap', path: m[1], line: null, detail: m[2] + ': CRAP ' + m[3] });
    });
}

/** crap4dart tabular report ("CRAP COV% BR% CC METHOD FILE:LINE") rows exceeding failing threshold. */
function crapTableViolations(lines, checkName, taken, out) {
    var threshold = detectCrapTableThreshold(lines);
    if (threshold === null) return;
    lines.forEach(function(line, idx) {
        if (taken[idx]) return;
        var m = line.match(TABLE_ROW_RE);
        if (!m) return;
        taken[idx] = true;
        if (parseFloat(m[1]) <= threshold) return;
        out.push({
            check: checkName,
            rule: 'crap',
            path: m[4],
            line: parseInt(m[5], 10),
            detail: m[3] + ' has CRAP ' + m[1] + ' (CC ' + m[2] + ') > threshold ' + threshold
        });
    });
}

module.exports = {
    stripActionsTimestamp: stripActionsTimestamp,
    detectCrapTableThreshold: detectCrapTableThreshold,
    crapRatchetViolations: crapRatchetViolations,
    crapTableViolations: crapTableViolations
};
