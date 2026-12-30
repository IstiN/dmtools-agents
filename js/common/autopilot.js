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
    if (!section || typeof section !== 'object') return null;
    if (section.enabled === false) return null;
    return {
        label: (typeof section.label === 'string' && section.label) ?
            section.label : DEFAULTS.label
    };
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

// ONE comment body → the marker object, or null when the body carries no
// complete payload (fail closed — a half-written marker never reads as
// an enrollment).
function _markerObject(body) {
    var prefix = '<!-- ' + MARKER_TAG + ': ';
    var start = body.indexOf(prefix);
    if (start === -1) return null;
    var end = body.indexOf('-->', start + prefix.length);
    if (end === -1) return null;
    var obj = null;
    try { obj = JSON.parse(body.substring(start + prefix.length, end)); }
    catch (e) { return null; }
    if (!obj || typeof obj !== 'object' || !obj.state) return null;
    if (obj.pr !== undefined && obj.pr !== null) obj.pr = parseInt(obj.pr, 10);
    return obj;
}

// The newest TRUSTED marker across a comment feed (chronological — the
// last wins). trustedLogins is the machineAuthor allowlist; a comment
// with no readable author is never trusted; a feed with no trusted
// marker reads as NO marker (fail closed — the enrollment re-arms from
// the human label event instead).
function parseAutopilotMarker(comments, trustedLogins) {
    var allow = Array.isArray(trustedLogins) ? trustedLogins : null;
    if (!comments || !comments.length || !allow || !allow.length) return null;
    var found = null;
    for (var i = 0; i < comments.length; i++) {
        var who = machineAuthorModule.commentAuthorLogin(comments[i]);
        if (!who) continue;
        var norm = machineAuthorModule.trustedLogin(who);
        var ok = false;
        for (var a = 0; a < allow.length; a++) {
            if (machineAuthorModule.trustedLogin(allow[a]) === norm) { ok = true; break; }
        }
        if (!ok) continue;
        var body = (typeof comments[i] === 'string') ? comments[i] :
            (comments[i] && comments[i].body ? String(comments[i].body) : '');
        var hit = _markerObject(body);
        if (hit) found = hit;
    }
    return found;
}

// ── Transport command builder ────────────────────────────────────────────

function buildAddAssigneeCommand(owner, repo, prNumber, assignee) {
    return 'gh api repos/' + owner + '/' + repo + '/issues/' + String(prNumber) +
        '/assignees -X POST -f "assignees[]=' + assignee + '"';
}

// ── The decision core ────────────────────────────────────────────────────

function _step(op, fields) {
    var s = { op: op };
    if (fields) {
        for (var k in fields) s[k] = fields[k];
    }
    return s;
}

// The arm actor class: 'machine' | 'unverified' | 'untrusted' | 'human'.
// Mirrors guestTransplant.classifyArmActor (gh-1636): with a trustedActors
// list the human must be ON it; the legacy absent-list call keeps the
// old any-human-passes semantics (pure-core back-compat).
function _armActorClass(armEvent, machineLogins, trustedActors) {
    var login = armEvent && armEvent.login;
    if (!login) return 'unverified';
    var logins = machineAuthorModule.machineAuthorLogins(
        Array.isArray(machineLogins) ? machineLogins.join(',') : machineLogins);
    if (logins.length && machineAuthorModule.loginMatchesList(login, logins)) {
        return 'machine';
    }
    if (!Array.isArray(trustedActors)) return 'human';
    return trustedActorsModule.isTrustedActor(login, trustedActors) ? 'human' : 'untrusted';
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

// The one decision core. Input: {cfg, source {prNumber, labels, state},
// armEvent {login, createdAt, label}|null, trustedActors, machineLogins,
// assignee, marker}. Output: {decision, reason, steps, audit}.
function autopilotEnrollSequence(input) {
    var cfg = input.cfg;
    var source = input.source || {};
    var audit = 'autopilot: #' + String(source.prNumber) + ' ';

    var labels = source.labels || [];
    if (source.state && source.state !== 'OPEN') {
        return { decision: 'skip', reason: 'source-closed', steps: [],
                 audit: audit + 'skipped — source is ' + source.state };
    }
    if (labels.indexOf(cfg.label) === -1) {
        return { decision: 'skip', reason: 'not-armed', steps: [],
                 audit: audit + 'skipped — no ' + cfg.label + ' label' };
    }

    var actorClass = _armActorClass(input.armEvent, input.machineLogins, input.trustedActors);
    if (actorClass !== 'human') {
        return _refusal(actorClass, source, cfg, input.marker, input.assignee, audit);
    }

    if (input.marker && input.marker.state === 'active') {
        return { decision: 'noop', reason: 'already-enrolled', steps: [],
                 audit: audit + 'no-op — the PR is already enrolled (machine marker)' };
    }

    var assignee = input.assignee ||
        (Array.isArray(input.machineLogins) && input.machineLogins.length ?
            input.machineLogins[0] : null);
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
