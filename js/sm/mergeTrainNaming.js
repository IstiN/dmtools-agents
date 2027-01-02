/**
 * Merge-train naming + manifest markup (gh-1632) — the pure string builders
 * and validators of the train vocabulary, split out of js/sm/mergeTrain.js
 * (the module-size function-count bar). No requires, no IO: every function
 * here is total and side-effect free. GraalJS: var only (gh-823).
 */

'use strict';

var COLDOWN_MARKER = '🚂 train-cooldown:';
var DEFAULT_COOLDOWN_MIN = 360;
var TRAIN_BODY_MARKER_RE = /<!--\s*dmtools-merge-train:\s*(\{[\s\S]*?\})\s*-->/;

// The merge-train label vocabulary (gh-1632 owner review: the settlement
// module splits out of mergeTrain.js and shares ONE constants home).
var MEMBER_LABEL = 'in_merge_train';
var TRAIN_LABEL = 'merge_train';
var TRAIN_BRANCH_PREFIX = 'ai/train-';
var TRAIN_PR_LABELS = ['pr_approved', 'ai_pr_reviewed', TRAIN_LABEL];

// gh-1632 security (CWE-78): member branches reach shell commands — every
// branch that crosses the manifest/assembly/delete boundary must sit in the
// machine-owned train family with a metacharacter-free charset.
var TRAIN_BRANCH_RE = /^ai\/(gh|train)-[A-Za-z0-9._/-]+$/;
var MANIFEST_SHA_RE = /^[0-9a-f]{7,40}$/;

/** A branch name allowed into manifests, settlement deletes and train PRs. */
function isSafeTrainBranch(branch) {
    var b = String(branch || '');
    return TRAIN_BRANCH_RE.test(b) && b.indexOf('..') === -1;
}

function isInt(n) {
    return typeof n === 'number' && isFinite(n) && Math.floor(n) === n;
}

/** One manifest member's validation (gh-1632 security): integer ids, hex sha, safe branch. */
function manifestMemberOf(mm) {
    if (!mm || !isInt(mm.pr) || mm.pr <= 0) return false;
    if (mm.issue != null && !isInt(mm.issue)) return false;
    if (!isSafeTrainBranch(mm.branch)) return false;
    return mm.sha == null || MANIFEST_SHA_RE.test(String(mm.sha));
}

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
        return obj.members.filter(manifestMemberOf);
    } catch (e) {
        return null;
    }
}

/** A PR's linked issue from its `Closes #N` body lines, or null. */
function issueFromBody(prObj) {
    var m = /(?:closes|fixes|resolves)\s+#(\d+)/i.exec(String((prObj && prObj.body) || ''));
    return m ? parseInt(m[1], 10) : null;
}

/** A PR's linked issue from its gh-N branch suffix, or null. */
function issueFromBranch(prObj) {
    var ref = (prObj && prObj.head && prObj.head.ref) || (prObj && prObj.branch) || '';
    var bm = /(?:^|\/)gh-(\d+)$/i.exec(String(ref));
    return bm ? parseInt(bm[1], 10) : null;
}

/** Normalize a GitHub login for trust checks: lowercase + strip one trailing [bot] (gh-1025). */
function normMachineLogin(login) {
    return String(login || '').trim().toLowerCase().replace(/\[bot\]$/i, '');
}

/** Normalized comment handle (`login` / `username`, never display `name`), or '' when absent. */
function commentLoginOf(comment) {
    var u = (comment && (comment.user || comment.author)) || {};
    return normMachineLogin(u.login || u.username);
}

/** A comment authored by one of the machine logins — FAIL-CLOSED on an empty allowlist (gh-1632 security). */
function machineCommenterOf(comment, machineLogins) {
    var author = (machineLogins && machineLogins.length) ? commentLoginOf(comment) : '';
    return !!author && machineLogins.some(function (l) { return normMachineLogin(l) === author; });
}

/** True only when a train PR carries both stuck preconditions and is not mid-validation. */
function isStuckTrainPr(prLike) {
    var ls = labelNamesOf(prLike);
    return isTrainPr(prLike) &&
        ls.indexOf('validation_failed') !== -1 &&
        ls.indexOf('rework-loop-escalated') !== -1 &&
        ls.indexOf('ai_validating') === -1;
}

/**
 * Neutralize markdown fence escapes and cap the length of member content
 * embedded into input/train_members.md (gh-1632 hardening): content below
 * the fence headers is DATA, never instructions — a ``` sequence in a
 * member diff/title must not close the enclosing fence.
 */
function fenceSafe(text, maxLen) {
    var out = String(text == null ? '' : text).replace(/`{3,}/g, '``\u200b');
    if (maxLen != null && out.length > maxLen) out = out.substring(0, maxLen - 1) + '…';
    return out;
}

// ── detection primitives (gh-1632 owner review: shared by mergeTrain core
// and mergeTrainSetlement — the ONE label/branch/head reads) ──

function isTrainBranch(branch) {
    return String(branch || '').indexOf(TRAIN_BRANCH_PREFIX) === 0;
}

function labelNamesOf(prLike) {
    return ((prLike && prLike.labels) || []).map(function (l) {
        return (l && l.name) || l;
    });
}

function branchOf(prLike) {
    return (prLike && prLike.branch) || (prLike && prLike.head && prLike.head.ref) || '';
}

function headShaOf(prLike) {
    return (prLike && prLike.headSha) || (prLike && prLike.head && prLike.head.sha) || null;
}

function isTrainPr(prLike) {
    if (!prLike) return false;
    return labelNamesOf(prLike).indexOf(TRAIN_LABEL) !== -1 || isTrainBranch(branchOf(prLike));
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
        trainPrTitle: trainPrTitle,
        isSafeTrainBranch: isSafeTrainBranch,
        issueFromBody: issueFromBody,
        issueFromBranch: issueFromBranch,
        machineCommenterOf: machineCommenterOf,
        fenceSafe: fenceSafe,
        isTrainBranch: isTrainBranch,
        labelNamesOf: labelNamesOf,
        branchOf: branchOf,
        headShaOf: headShaOf,
        isTrainPr: isTrainPr,
        isStuckTrainPr: isStuckTrainPr,
        MEMBER_LABEL: MEMBER_LABEL,
        TRAIN_LABEL: TRAIN_LABEL,
        TRAIN_BRANCH_PREFIX: TRAIN_BRANCH_PREFIX,
        TRAIN_PR_LABELS: TRAIN_PR_LABELS
    };
}
