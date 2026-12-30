/**
 * Merge-train naming + manifest markup (gh-1632) — the pure string builders
 * of the train vocabulary, split out of js/sm/mergeTrain.js (the module-size
 * function-count bar). No requires, no IO: every function here is total and
 * side-effect free. GraalJS: var only (gh-823).
 */

'use strict';

var COLDOWN_MARKER = '🚂 train-cooldown:';
var DEFAULT_COOLDOWN_MIN = 360;
var TRAIN_BODY_MARKER_RE = /<!--\s*dmtools-merge-train:\s*(\{[\s\S]*?\})\s*-->/;

function shortSha(sha) {
    return String(sha || '').substring(0, 7);
}

function trainBranchName(firstPrNumber, headSha) {
    return 'ai/train-' + firstPrNumber + '-' + shortSha(headSha);
}

// The canonical frozen-member tuple: sorted member PR numbers, comma-joined.
function memberTuple(members) {
    return (members || []).map(function (m) {
        return m.pr;
    }).sort(function (a, b) { return a - b; }).join(',');
}

function manifestMarker(members) {
    return '<!-- dmtools-merge-train: ' + JSON.stringify({ members: members }) + ' -->';
}

function cooldownMarkerLine(tuple, atIso) {
    return COLDOWN_MARKER + ' ' + tuple + ' at ' + atIso;
}

/** The signed manifest members of a train PR body, or null (absent/unparseable). */
function parseManifestFromBody(body) {
    var m = TRAIN_BODY_MARKER_RE.exec(String(body || ''));
    if (!m) return null;
    try {
        var obj = JSON.parse(m[1]);
        if (!obj || !Array.isArray(obj.members)) return null;
        return obj.members.filter(function (mm) {
            return mm && typeof mm.pr === 'number';
        });
    } catch (e) {
        return null;
    }
}

function trainPrTitle(members) {
    return '[train] ' + (members || []).map(function (m) {
        return '#' + m.pr;
    }).join(' + ');
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        COLDOWN_MARKER: COLDOWN_MARKER,
        DEFAULT_COOLDOWN_MIN: DEFAULT_COOLDOWN_MIN,
        shortSha: shortSha,
        trainBranchName: trainBranchName,
        memberTuple: memberTuple,
        manifestMarker: manifestMarker,
        parseManifestFromBody: parseManifestFromBody,
        cooldownMarkerLine: cooldownMarkerLine,
        trainPrTitle: trainPrTitle
    };
}
