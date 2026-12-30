/**
 * Autopilot (gh-1636) — the pure half of the same-repo `autopilot` rule.
 *
 * A same-repo PR (owner WIP, teammate, Dependabot — anything NOT
 * machine-authored) labeled `autopilot` by a TRUSTED actor is enrolled
 * in-place into the machine loop: a verified machine marker comment
 * `<!-- dmtools-autopilot: {...} -->` is stamped on the PR and
 * `ai-teammate` (the deployment's machine login) is added to the PR
 * assignees. From there the PR IS machine-managed: the `prMachineAuthor`
 * predicate recognizes enrolled PRs (see machineAuthor.
 * isAutopilotManaged) and every machine leg (review → rework →
 * validate → merge) flows on the PR's own number, branch and history.
 * Removing the `autopilot` label is the off switch — recognition keys
 * on the label, so the machine legs stop on the next query with zero
 * disenroll machinery.
 *
 * Cross-repo fork PRs do NOT come here: `autopilot` on a fork head is a
 * plain alias of `po_accept` and rides the guestTransplant engine
 * (smGuestTransplant.labels — gh-1636 T3).
 *
 * The trust model (fail closed everywhere):
 *   - the arm is the timeline event: `latestLabelArmEvent` (trustedActors.js)
 *     must surface a labeled event whose actor is a trusted human — a
 *     machine login or an actor off the trustedActors whitelist REFUSES
 *     (audit only), and a refusal over an EXISTING enrollment also
 *     DISENROLLS (label off + notice) so a forged re-label cannot keep
 *     a PR machine-managed;
 *   - the marker is machineAuthor-authenticated: only a comment authored
 *     by a configured machine login reads as an enrollment (the marker
 *     format is public and lives on the PR's own thread — a payload
 *     field proves nothing, the COMMENT AUTHOR does);
 *   - no machine identity configured → the lane skips (a deployment
 *     gap, not a security event).
 *
 * Orchestrated by the `enroll_autopilot_pr` localAction (ruleProcessor);
 * the sequence here is the whole decision — the wiring only executes
 * steps. Configuration (inert by default): `.dmtools/config.js`
 * `smAutopilot: { label: 'autopilot' }`.
 *
 * GraalJS constraints: var declarations, plain functions, JSON-safe
 * data. Hoisted requires (./machineAuthor.js, ./trustedActors.js — pure
 * leaves), never lazy (gh-823 pack-require rule).
 */

'use strict';

var machineAuthorModule = require('./machineAuthor.js');
var trustedActorsModule = require('./trustedActors.js');

var DEFAULTS = {
    label: 'autopilot'
};

// The marker HTML tag — the machine-parseable enrollment record.
var MARKER_TAG = 'dmtools-autopilot';

// Stable key order for the JSON payload (byte-stable comments).
var MARKER_KEYS = ['state', 'actor', 'armedAt', 'pr'];

// ── Config resolution (inert by default) ─────────────────────────────────

// The sm-style knob: inert (null) unless the project configures the
// section — project config wins, then jobParams. `enabled: false` is
// the off switch.
function resolveAutopilotConfig(jobParams, projectConfig) {
    var section = (projectConfig && projectConfig.smAutopilot) ||
        (jobParams && jobParams.smAutopilot) || null;
    if (!_sectionUsable(section)) return null;
    return { label: _sectionLabel(section) };
}

// The section is usable when it is an object and not switched off.
function _sectionUsable(section) {
    return !!section && typeof section === 'object' && section.enabled !== false;
}

// The configured label, or the DEFAULTS label when unset.
function _sectionLabel(section) {
    return (typeof section.label === 'string' && section.label) ?
        section.label : DEFAULTS.label;
}

// ── The machine marker (snapshot semantics) ──────────────────────────────

// One machine-parseable comment: the HTML JSON payload + one human line.
function autopilotMarkerComment(fields) {
    var f = fields || {};
    var payload = {};
    for (var i = 0; i < MARKER_KEYS.length; i++) {
        var k = MARKER_KEYS[i];
        if (f[k] !== undefined && f[k] !== null && f[k] !== '') payload[k] = f[k];
    }
    var who = String(f.actor || 'unknown');
    var human = '🤖 autopilot: this PR is machine-managed (armed by `' + who +
        '`' + (f.armedAt ? ' at ' + String(f.armedAt) : '') +
        '). Remove the label to take it back.';
    return '<!-- ' + MARKER_TAG + ': ' + JSON.stringify(payload) + ' -->\n' + human;
}

// ONE comment body → the raw marker payload (JSON between the tag and
// the `-->`), or null when the body carries no complete payload.
function _markerPayload(body) {
    var prefix = '<!-- ' + MARKER_TAG + ': ';
    var start = body.indexOf(prefix);
    if (start === -1) return null;
    var end = body.indexOf('-->', start + prefix.length);
    if (end === -1) return null;
    try { return JSON.parse(body.substring(start + prefix.length, end)); }
    catch (e) { return null; }
}

// ONE comment body → the marker object, or null when the body carries no
// complete payload (fail closed — a half-written marker never reads as
// an enrollment).
function _markerObject(body) {
    var obj = _markerPayload(body);
    if (!obj || typeof obj !== 'object' || !obj.state) return null;
    if (obj.pr !== undefined && obj.pr !== null) obj.pr = parseInt(obj.pr, 10);
    return obj;
}

// The normalized machineAuthor logins a marker author may match.
function _normalizedAllow(trustedLogins) {
    var allow = Array.isArray(trustedLogins) ? trustedLogins : [];
    var norm = [];
    for (var a = 0; a < allow.length; a++) norm.push(machineAuthorModule.trustedLogin(allow[a]));
    return norm;
}

// The comment body when the comment carries a marker authored by one of
// the allowlisted machine logins; null otherwise (never trusted).
function _trustedMarkerBody(comment, normAllow) {
    var who = machineAuthorModule.commentAuthorLogin(comment);
    if (!who) return null;
    if (!_loginInList(machineAuthorModule.trustedLogin(who), normAllow)) return null;
    return _commentBody(comment);
}

function _loginInList(login, normAllow) {
    for (var a = 0; a < normAllow.length; a++) {
        if (normAllow[a] === login) return true;
    }
    return false;
}

// A comment's body text — the plain-string spelling or the object one.
function _commentBody(comment) {
    if (typeof comment === 'string') return comment;
    return (comment && comment.body) ? String(comment.body) : '';
}

// The newest TRUSTED marker across a comment feed (chronological — the
// last wins). trustedLogins is the machineAuthor allowlist; a comment
// with no readable author is never trusted; a feed with no trusted
// marker reads as NO marker (fail closed — the enrollment re-arms from
// the human label event instead).
function parseAutopilotMarker(comments, trustedLogins) {
    if (!comments || !comments.length) return null;
    var normAllow = _normalizedAllow(trustedLogins);
    if (!normAllow.length) return null;
    var found = null;
    for (var i = 0; i < comments.length; i++) {
        var body = _trustedMarkerBody(comments[i], normAllow);
        if (!body) continue;
        var hit = _markerObject(body);
        if (hit) found = hit;
    }
    return found;
}

// ── Transport command builder ────────────────────────────────────────────

// One single-quoted shell word; an embedded single quote uses the '\''
// idiom so a config spelling can never terminate the word (the rework
// NIT: the assignee rode unquoted inside a double-quoted shell string).
function shellSingleQuote(value) {
    return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

function buildAddAssigneeCommand(owner, repo, prNumber, assignee) {
    return 'gh api repos/' + owner + '/' + repo + '/issues/' + String(prNumber) +
        '/assignees -X POST -f ' + shellSingleQuote('assignees[]=' + assignee);
}

// ── The decision core ────────────────────────────────────────────────────

function _step(op, fields) {
    var s = { op: op };
    if (fields) {
        for (var k in fields) s[k] = fields[k];
    }
    return s;
}

// The machineAuthor logins in the resolver's accepted spellings.
function _machineLoginList(machineLogins) {
    return machineAuthorModule.machineAuthorLogins(
        Array.isArray(machineLogins) ? machineLogins.join(',') : machineLogins);
}

// The trustedActors tail: with a list the human must be ON it; the
// legacy absent-list call keeps the old any-human-passes semantics
// (pure-core back-compat).
function _trustedActorClass(login, trustedActors) {
    if (!Array.isArray(trustedActors)) return 'human';
    return trustedActorsModule.isTrustedActor(login, trustedActors) ? 'human' : 'untrusted';
}

// The arm actor class: 'machine' | 'unverified' | 'untrusted' | 'human'.
// Mirrors guestTransplant.classifyArmActor (gh-1636): with a trustedActors
// list the human must be ON it; the legacy absent-list call keeps the
// old any-human-passes semantics (pure-core back-compat).
function _armActorClass(armEvent, machineLogins, trustedActors) {
    var login = armEvent && armEvent.login;
    if (!login) return 'unverified';
    var logins = _machineLoginList(machineLogins);
    if (logins.length && machineAuthorModule.loginMatchesList(login, logins)) {
        return 'machine';
    }
    return _trustedActorClass(login, trustedActors);
}

// The refusal — audit only when nothing is enrolled; with an EXISTING
// enrollment the refusal also DISENROLLS (label off + notice) so a
// forged or stale re-label cannot keep the PR machine-managed.
function _refusal(actorClass, source, cfg, marker, assignee, audit) {
    var reason = actorClass === 'machine' ? 'machine-actor'
        : (actorClass === 'untrusted' ? 'untrusted-actor' : 'actor-unverified');
    var steps = [];
    if (marker && marker.state === 'active') {
        steps.push(_step('remove_label', { prNumber: source.prNumber, label: cfg.label }));
        steps.push(_step('comment', {
            prNumber: source.prNumber,
            text: '🤖 autopilot disenrolled — the latest label arm was ' +
                actorClass + ' (not a trusted human actor). The machine lane stops here; ' +
                're-arm by having a trusted actor re-apply the label.'
        }));
    }
    return { decision: 'refuse', reason: reason, steps: steps,
             audit: audit + 'REFUSED — arm actor is ' + actorClass +
                 (steps.length ? ' (disenrolling the stale enrollment)' : ' (audit only, no action)') };
}

// The two early skips: a closed source and a PR without the trigger
// label. Returns the skip decision or null (the decision continues).
function _skipGuard(source, cfg, audit, base) {
    if (source.state && source.state !== 'OPEN') {
        return { decision: 'skip', reason: 'source-closed', steps: [],
                 audit: audit + 'skipped — source is ' + source.state };
    }
    // gh-1636 rework (BLOCKING): the enroll lane is SAME-REPO ONLY — a
    // fork head labeled `autopilot` must stay in the guest-transplant
    // lane (the Security Gate), never enroll in-place into the native
    // machine loop. With the base known, ANY head that is not a
    // well-formed same-repo full name (missing/unattributable included)
    // skips — fail closed; the query guard (sameRepo) is the first wall,
    // this core check is the second. `base` omitted = legacy wiring.
    if (base) {
        var head = (typeof source.headRepo === 'string') ? source.headRepo : null;
        var parts = head ? head.split('/') : [];
        var same = parts.length === 2 && parts[0] && parts[1] &&
            parts[0].toLowerCase() === String(base.owner).toLowerCase() &&
            parts[1].toLowerCase() === String(base.repo).toLowerCase();
        if (!same) {
            return { decision: 'skip', reason: 'cross-repo-fork', steps: [],
                     audit: audit + 'skipped — head ' + (head || '<unattributable>') +
                         ' is not ' + base.owner + '/' + base.repo +
                         ' (fork heads ride the guest-transplant Security Gate)' };
        }
    }
    if ((source.labels || []).indexOf(cfg.label) === -1) {
        return { decision: 'skip', reason: 'not-armed', steps: [],
                 audit: audit + 'skipped — no ' + cfg.label + ' label' };
    }
    return null;
}

// The assignee the enrollment rides: the explicit input wins, then the
// first configured machine login; null when none (deployment gap).
function _enrollAssignee(input) {
    if (input.assignee) return input.assignee;
    return (Array.isArray(input.machineLogins) && input.machineLogins.length) ?
        input.machineLogins[0] : null;
}

// An ACTIVE marker reads as already enrolled (the noop outcome).
function _alreadyEnrolled(marker) {
    return !!(marker && marker.state === 'active');
}

// The one decision core. Input: {cfg, source {prNumber, labels, state},
// armEvent {login, createdAt, label}|null, trustedActors, machineLogins,
// assignee, marker}. Output: {decision, reason, steps, audit}.
function autopilotEnrollSequence(input) {
    var cfg = input.cfg;
    var source = input.source || {};
    var audit = 'autopilot: #' + String(source.prNumber) + ' ';

    var skip = _skipGuard(source, cfg, audit, input.base);
    if (skip) return skip;

    var actorClass = _armActorClass(input.armEvent, input.machineLogins, input.trustedActors);
    if (actorClass !== 'human') {
        return _refusal(actorClass, source, cfg, input.marker, input.assignee, audit);
    }

    if (_alreadyEnrolled(input.marker)) {
        return { decision: 'noop', reason: 'already-enrolled', steps: [],
                 audit: audit + 'no-op — the PR is already enrolled (machine marker)' };
    }

    var assignee = _enrollAssignee(input);
    if (!assignee) {
        return { decision: 'skip', reason: 'no-machine-identity', steps: [],
                 audit: audit + 'skipped — no machine identity configured (deployment gap)' };
    }

    return {
        decision: 'enroll',
        reason: 'fresh',
        steps: [
            _step('comment', {
                prNumber: source.prNumber,
                text: autopilotMarkerComment({
                    state: 'active',
                    actor: input.armEvent.login,
                    armedAt: input.armEvent.createdAt || null,
                    pr: source.prNumber
                })
            }),
            _step('add_assignee', { prNumber: source.prNumber, assignee: assignee })
        ],
        audit: audit + 'enrolling the PR in-place (machine marker + assignee `' +
            assignee + '`) — machine legs flow on the PR\'s own number/branch'
    };
}

// ── Exports ──────────────────────────────────────────────────────────────

module.exports = {
    DEFAULTS: DEFAULTS,
    MARKER_TAG: MARKER_TAG,
    resolveAutopilotConfig: resolveAutopilotConfig,
    autopilotMarkerComment: autopilotMarkerComment,
    parseAutopilotMarker: parseAutopilotMarker,
    buildAddAssigneeCommand: buildAddAssigneeCommand,
    autopilotEnrollSequence: autopilotEnrollSequence
};
