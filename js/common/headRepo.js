/**
 * Repo-head attribution predicates (gh-1636 rework CRAP gate).
 *
 * A pure LEAF module (no requires) so every loader can resolve it —
 * testRunner.js REAL_COMMON_MODULES picks it up automatically for any
 * makeRequire map that omits it. Shared by the autopilot enroll core
 * (js/common/autopilot.js) and the githubSource guard chain.
 *
 * GraalJS constraints: var declarations, plain functions, JSON-safe.
 */
'use strict';

// The PR-list item's head attribution (gh-1059 resolver) with the
// prStatus twin as fallback; null when the payload cannot attribute.
function headFullOf(item) {
    return (item && item.headRepo) || (item && item.pr && item.pr.headRepo) || null;
}

// 'Owner/Repo' → lowercase 'owner/repo'; null for anything that is not
// a well-formed two-segment full name (missing, malformed, extra slashes).
function normalizeFullRepo(headFull) {
    if (typeof headFull !== 'string') return null;
    var parts = headFull.split('/');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    return parts[0].toLowerCase() + '/' + parts[1].toLowerCase();
}

// True when the head is the base repo (case-insensitive). Without an
// owner/repo to compare against (legacy wiring) every head passes — the
// caller owns the exclusion decision. With the base spelled, a foreign
// OR malformed OR missing head is NOT the base (fail closed).
function isSameRepoHead(headFull, owner, repo) {
    if (!owner || !repo) return true;
    return normalizeFullRepo(headFull) === normalizeFullRepo(owner + '/' + repo);
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        headFullOf: headFullOf,
        normalizeFullRepo: normalizeFullRepo,
        isSameRepoHead: isSameRepoHead
    };
}
