/**
 * Trusted actors (gh-1636) — the ONE human-actor whitelist every
 * factory entry point keys on.
 *
 * The factory obeys human actions (assigning ai-teammate, arming
 * `autopilot` / `po_accept`, manual `ai_validating` / `agent:rework`
 * arms) only from actors on this list; everyone else is IGNORED (fail
 * closed). One canonical module, one precedence chain:
 *
 *   1. Env `DMTOOLS_TRUSTED_ACTORS` / `FACTORY_TRUSTED_ACTORS` (the
 *      GitHub repo/org var FACTORY_TRUSTED_ACTORS mapped into env by the
 *      factory runner leg) — accepts BOTH a comma-separated string
 *      ("IstiN, alice") and a JSON array ('["IstiN","alice"]').
 *   2. `jobParams.trustedActors` / `.dmtools/config.js` `trustedActors`
 *      (array or string).
 *   3. Default when unset/blank: [repoOwner] — ONLY the repository owner
 *      is trusted.
 *
 * Fail-closed semantics (never fail open):
 *   - a value starting with `[`/`{` that fails JSON.parse, parses to a
 *     non-array, or carries no usable entries trusts NOBODY ([]) and
 *     logs a loud error naming the knob;
 *   - a set-but-empty parse result is a hard [] — it never silently
 *     degrades to the owner default (a fat-fingered knob must not
 *     widen trust);
 *   - `machineAuthor` logins are NEVER a human voucher: a machine login
 *     listed under trustedActors does not authorize human actions
 *     (machine actions ride the machineAuthor path).
 *
 * This module also carries the two pure helpers the transport layers
 * consume:
 *   - `latestLabelArmEvent` (AC2/UT-2): the timeline replay over the
 *     GitHub issues events feed — the newest event among
 *     labeled/unlabeled for ANY of the trigger label aliases decides;
 *     an unlabeled-last sequence reads NOT ARMED. (guestTransplant's
 *     single-label parseLabelEvents predates this and stays untouched.)
 *   - `decideTrustedActorGate` (AC5/UT-4): the workflow `assigned`-gate
 *     decision — proceed/refuse + the `::notice::untrusted actor`
 *     audit line, fail-closed on malformed config or a missing actor.
 *
 * GraalJS constraints: var declarations, plain functions, JSON-safe
 * data. One hoisted require (./machineAuthor.js — a pure leaf), never
 * lazy (gh-823 pack-require rule).
 */

'use strict';

var machineAuthorModule = require('./machineAuthor.js');

// The trigger labels whose labeled/unlabeled timeline an arm probe may
// replay. The autopilot/po_accept knobs rename labels per project — the
// probe passes the CONFIGURED names, these are only documentation.
var TRIGGER_LABEL_DOC = ['autopilot', 'po_accept'];

// The knob names, in precedence order (kept as data so the error message
// names the knob that actually failed).
var ENV_KNOBS = ['DMTOOLS_TRUSTED_ACTORS', 'FACTORY_TRUSTED_ACTORS'];

// ── Normalization ────────────────────────────────────────────────────────

// The login normalization every comparison uses: trim, strip ONE leading
// '@' (the UI autocomplete spelling), lowercase. Case-insensitive by
// design — GitHub logins are case-preserving but case-insensitive to
// match, and a whitelist that misses on case is a support ticket.
function normalizeLogin(login) {
    var l = String(login == null ? '' : login).trim();
    if (l.charAt(0) === '@') l = l.substring(1);
    return l.toLowerCase();
}

// ── Knob parsing (AC1/UT-1) ──────────────────────────────────────────────

// ONE knob value → {actors: [normalized logins], error: null} when it
// parses to at least one entry; {actors: [], error: <reason>} when the
// value is SET but unusable (fail closed); null when the value is
// unset/blank (the caller applies its own default). Strings parse as CSV
// or JSON; arrays normalize entry-by-entry.
function parseTrustedActorsValue(raw) {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'string') return parseStringActors(raw);
    if (!Array.isArray(raw)) {
        return { actors: [], error: 'unsupported type ' + typeof raw };
    }
    return finishEntries(raw, 'array');
}

// A SET string value: blank reads unset (null); JSON-headed parses as
// JSON; everything else parses as CSV.
function parseStringActors(raw) {
    if (!raw.trim()) return null;
    var head = raw.trim().charAt(0);
    if (head === '[' || head === '{') return parseJsonActors(raw);
    return finishEntries(String(raw).split(','), 'CSV');
}

// A JSON-headed string value: the parse failure and the non-array value
// are both hard [] (fail closed).
function parseJsonActors(raw) {
    var parsed = null;
    try { parsed = JSON.parse(raw); } catch (e) {
        return { actors: [], error: 'malformed JSON (' + (e && e.message || e) + ')' };
    }
    if (!Array.isArray(parsed)) {
        return { actors: [], error: 'JSON value is not an array' };
    }
    return finishEntries(parsed, 'JSON array');
}

// Shared tail: keep the string entries, normalize, and refuse an EMPTY
// result (a set-but-empty knob trusts nobody — fail closed).
function finishEntries(entries, source) {
    var out = [];
    var list = Array.isArray(entries) ? entries : [];
    for (var i = 0; i < list.length; i++) {
        if (typeof list[i] === 'string' && list[i].trim()) {
            out.push(normalizeLogin(list[i]));
        }
    }
    if (!out.length) {
        return { actors: [], error: 'no usable entries in the ' + source + ' value' };
    }
    return { actors: out, error: null };
}

// ── Resolution (precedence chain) ────────────────────────────────────────

// Best-effort env read: dmtools Java bridge first, node harness fallback
// (the js/preCliDevelopmentSetup.js pattern — guarded, standalone-safe).
function readEnvVar(name) {
    try {
        var v = javaEnvVar(name);
        if (v !== null) return v;
    } catch (eJava) { /* no java bridge — node harness / standalone */ }
    try {
        var n = nodeEnvVar(name);
        if (n !== null) return n;
    } catch (eNode) { /* no process global */ }
    return null;
}

// The dmtools Java bridge env value ('' counts as SET — String(v)), or
// null when the bridge (or the variable) is absent.
function javaEnvVar(name) {
    if (typeof java === 'undefined' || !java || !java.lang || !java.lang.System) return null;
    return envValueOrNull(java.lang.System.getenv(name));
}

// The node process env value, or null when unset.
function nodeEnvVar(name) {
    if (typeof process === 'undefined' || !process.env || process.env[name] === undefined) return null;
    return String(process.env[name]);
}

function envValueOrNull(v) {
    return (v !== null && v !== undefined) ? String(v) : null;
}

// The error sink option → a callable or null.
function errorSinkOf(o) {
    return (typeof o.error === 'function') ? o.error : null;
}

// The env-read strategy: an explicit envReader wins, then a plain env
// map (tests / injected deployments), then the real best-effort read.
function envReaderOf(o) {
    if (typeof o.envReader === 'function') return o.envReader;
    if (o.env) {
        return function (name) {
            var v = o.env[name];
            return (v === undefined || v === null) ? null : String(v);
        };
    }
    return readEnvVar;
}

// The loud env-knob error line (names the knob that failed).
function envKnobError(err, knob, reason) {
    if (err) {
        err('trustedActors: env ' + knob + ' is unusable (' + reason +
            ') — trusting NOBODY (fail closed, gh-1636)');
    }
}

// The env-knob scan: the first SET knob wins (even when it parses to
// fail-closed [] — a broken top knob must not silently fall through to
// the lower ones). Returns {actors: [...]} or null when no knob is set.
function resolveEnvKnobs(read, err) {
    for (var i = 0; i < ENV_KNOBS.length; i++) {
        var raw = read(ENV_KNOBS[i]);
        if (raw === null || raw === undefined || !String(raw).trim()) continue;
        var parsed = parseTrustedActorsValue(raw);
        if (parsed.error) {
            envKnobError(err, ENV_KNOBS[i], parsed.error);
            return { actors: [] };
        }
        return { actors: parsed.actors.slice() };
    }
    return null;
}

// The jobParams→config project-override chain: {actors} or null when
// neither knob is configured.
function resolveProjectChain(o, err) {
    var fromParams = parseConfiguredActors(o.jobParams && o.jobParams.trustedActors,
        'jobParams.trustedActors', err);
    if (fromParams !== null) return fromParams;
    return parseConfiguredActors(o.config && o.config.trustedActors,
        'config.trustedActors', err);
}

// Resolve the trusted-actor list for a deployment. `opts`:
//   env        plain object map (tests / injected deployments)
//   envReader  function(name) → string|null (overrides env entirely)
//   jobParams  job params carrying optional trustedActors
//   config     project config carrying optional trustedActors
//   owner      repo owner login (the default trusted actor)
//   error      function(message) — the loud-error sink (optional)
// Returns the normalized login list ([] when trust nobody applies).
function resolveTrustedActors(opts) {
    var o = opts || {};
    var err = errorSinkOf(o);
    var envHit = resolveEnvKnobs(envReaderOf(o), err);
    if (envHit) return envHit.actors;
    var configured = resolveProjectChain(o, err);
    if (configured !== null) return configured;
    return o.owner ? [normalizeLogin(o.owner)] : [];
}

// The shared tail of a configured-knob parse: the actors on success, a
// loud fail-closed [] on an unusable value.
function appliedActors(parsed, knob, err) {
    if (!parsed.error) return parsed.actors.slice();
    if (err) {
        err('trustedActors: ' + knob + ' is unusable (' + parsed.error +
            ') — trusting NOBODY (fail closed, gh-1636)');
    }
    return [];
}

function parseConfiguredActors(value, knob, err) {
    if (value === undefined || value === null) return null;
    if (Array.isArray(value) && !value.length) return null; // absent-array ≡ unset
    var parsed = Array.isArray(value)
        ? finishEntries(value, 'array')
        : parseTrustedActorsValue(value);
    if (!parsed) return null;
    return appliedActors(parsed, knob, err);
}

// The CONFIGURED-ONLY resolution: the same precedence chain, but an
// UNCONFIGURED deployment resolves to null instead of [owner]. The
// legacy human-keyed gates (e.g. the guest manual ai_validating merge
// arm) call this so an unconfigured deployment keeps its historical
// any-human behavior, while ANY configured knob (even a hard fail-closed
// []) is enforced strictly.
function resolveConfiguredTrustedActors(opts) {
    var o = opts || {};
    var err = errorSinkOf(o);
    var envHit = resolveEnvKnobs(envReaderOf(o), err);
    if (envHit) return envHit.actors;
    // Unconfigured → null (the caller keeps its historical behavior);
    // ANY configured knob (even a hard fail-closed []) is enforced.
    return resolveProjectChain(o, err);
}

// ── Membership predicates (AC1) ──────────────────────────────────────────

function isTrustedActor(login, trustedActors) {
    var l = normalizeLogin(login);
    if (!l) return false;
    var list = Array.isArray(trustedActors) ? trustedActors : [];
    for (var i = 0; i < list.length; i++) {
        if (normalizeLogin(list[i]) === l) return true;
    }
    return false;
}

// The HUMAN voucher test the arm gates use: on the trusted list AND not
// a machineAuthor login (the machine allowlist vouches machine actions,
// never human ones — a machine login under trustedActors does not
// human-arm the factory).
function isTrustedHumanActor(login, trustedActors, machineAuthor) {
    if (!isTrustedActor(login, trustedActors)) return false;
    return !machineAuthorModule.isMachineLogin(login, machineAuthor);
}

// ── Timeline replay (AC2/UT-2) ───────────────────────────────────────────

// The feed's actor login, or null when the event omits it.
function _eventActorLogin(ev) {
    return (ev && ev.actor && ev.actor.login) ? String(ev.actor.login) : null;
}

// ONE feed event's label name — both the {name} object and the plain
// string spellings (guestTransplant parity).
function _eventLabelName(ev) {
    if (!ev || !ev.label) return null;
    return (typeof ev.label === 'object') ? ev.label.name : ev.label;
}

// The feed's label events, or null when the payload is unusable (JSON
// text, a parsed array, or nothing — fail closed).
function _parseEventList(raw) {
    var obj = null;
    try { obj = (typeof raw === 'string') ? JSON.parse(raw) : raw; } catch (e) { obj = null; }
    return Array.isArray(obj) ? obj : null;
}

// Does the event's label match ANY of the wanted trigger labels?
function _matchesWanted(name, wanted) {
    for (var w = 0; w < wanted.length; w++) {
        if (String(name) === String(wanted[w])) return true;
    }
    return false;
}

// ONE feed event → the replay record ({kind, login, createdAt, label}),
// or null when the event is not a labeled/unlabeled hit for `wanted`.
function _labelEventOf(ev, wanted) {
    var name = _eventLabelName(ev);
    if (!_matchesWanted(name, wanted)) return null;
    var kind = (ev && ev.event) || null;
    if (kind !== 'labeled' && kind !== 'unlabeled') return null;
    return { kind: kind, login: _eventActorLogin(ev),
             createdAt: ev.created_at || null, label: name };
}

// The arm verdict over the newest hit: only a LABELED event with a
// readable actor arms the lane.
function _armEventVerdict(newest) {
    if (!newest || newest.kind !== 'labeled' || !newest.login) return null;
    return { login: newest.login, createdAt: newest.createdAt, label: newest.label };
}

// The newest event among labeled/unlabeled for ANY of `labels` from an
// events feed (JSON text or a parsed array; chronological — the last
// match wins, the API's own order). Returns
//   {login, createdAt, label}  — the arm: the newest event is a LABELED
//                                one (login is its actor; a labeled event
//                                with no readable actor refuses → null);
//   null                       — not armed: no matching event, the
//                                newest match is an UNLABELED one, or
//                                the feed is unusable (fail closed).
// The replay answers AC2 exactly: trusted → unlabeled → untrusted
// re-label surfaces the UNTRUSTED actor; unlabeled-last reads not armed.
function latestLabelArmEvent(raw, labels) {
    var list = _parseEventList(raw);
    if (!list) return null;
    var wanted = Array.isArray(labels) ? labels : [];
    if (!wanted.length) return null;
    var newest = null;
    for (var i = 0; i < list.length; i++) {
        var ev = _labelEventOf(list[i], wanted);
        if (ev) newest = ev;
    }
    return _armEventVerdict(newest);
}

// ── Workflow assigned gate (AC5/UT-4) ────────────────────────────────────

// The gate decision behind ai-teammate.yml / factory-teammate.yml: on
// the `issues: assigned` path the ACTOR (who performed the assignment)
// must be a trusted actor or a machine identity; everyone else is
// ignored BEFORE any leg (and therefore any secret) is exposed.
//   input: {eventName, action, actor, trustedActorsRaw, machineIdentitiesRaw,
//           agentHandle, owner}
//   → {proceed: bool, notice: string|null} — the notice carries the
//     `::notice::untrusted actor — ignored` audit text the workflows
//     print (the caller prefixes `::notice::` where the medium needs it).
// Non-assigned events are NOT gated here (workflow_dispatch rides the
// SM-side dedup, arming labels ride the SM tick) — proceed. Malformed
// or empty trusted-actor config degrades to the [owner] default ONLY
// when unset; a MALFORMED set value refuses even a trusted-named actor
// (fail closed).
// The two gate-decision shapes.
function _gateProceed() { return { proceed: true, notice: null }; }
function _gateRefuse(notice) { return { proceed: false, notice: notice }; }

// The machine/agent acceptance: a configured machineAuthor login or the
// agent handle itself (the assignment TO the machine by the machine).
function _machineOrAgentActor(input, actor) {
    if (machineAuthorModule.isMachineLogin(actor, String(input.machineIdentitiesRaw || ''))) return true;
    var agentHandle = normalizeLogin(input.agentHandle || '');
    return !!agentHandle && actor === agentHandle;
}

// The audit notices, verbatim (the workflows print them as-is).
function _malformedConfigNotice(input) {
    return 'untrusted actor "' + String(input.actor || '') +
        '" — ignored (trusted-actor config malformed; fail closed)';
}
function _noActorNotice() {
    return 'untrusted actor — ignored (no readable event actor; fail closed)';
}
function _untrustedActorNotice(input) {
    return 'untrusted actor "' + String(input.actor) +
        '" — ignored (not in TRUSTED_ACTORS ∪ machineAuthor; gh-1636)';
}

// The gate's trusted-actor resolution over the raw workflow var + the
// malformed flag (a SET but unusable knob resolves to [] AND flags).
function _trustedActorsForGate(input) {
    var errors = [];
    var raw = String(input.trustedActorsRaw || '');
    var trusted = resolveTrustedActors({
        env: { FACTORY_TRUSTED_ACTORS: raw },
        owner: input.owner,
        error: function (m) { errors.push(m); }
    });
    return { actors: trusted, malformed: !!raw.trim() && errors.length > 0 };
}

// The gate decision behind ai-teammate.yml / factory-teammate.yml: on
// the `issues: assigned` path the ACTOR (who performed the assignment)
// must be a trusted actor or a machine identity; everyone else is
// ignored BEFORE any leg (and therefore any secret) is exposed.
//   input: {eventName, action, actor, trustedActorsRaw, machineIdentitiesRaw,
//           agentHandle, owner}
//   → {proceed: bool, notice: string|null} — the notice carries the
//     `::notice::untrusted actor` audit text the workflows
//     print (the caller prefixes `::notice::` where the medium needs it).
// Non-assigned events are NOT gated here (workflow_dispatch rides the
// SM-side dedup, arming labels ride the SM tick) — proceed. Malformed
// or empty trusted-actor config degrades to the [owner] default ONLY
// when unset; a MALFORMED set value refuses even a trusted-named actor
// (fail closed).
function decideTrustedActorGate(input) {
    var i = input || {};
    if (i.eventName !== 'issues' || i.action !== 'assigned') {
        return _gateProceed();
    }
    var trusted = _trustedActorsForGate(i);
    if (trusted.malformed) {
        // A SET but malformed knob already resolved to [] above.
        return _gateRefuse(_malformedConfigNotice(i));
    }
    var actor = normalizeLogin(i.actor);
    if (!actor) {
        return _gateRefuse(_noActorNotice());
    }
    if (_machineOrAgentActor(i, actor)) {
        return _gateProceed();
    }
    if (!isTrustedActor(actor, trusted.actors)) {
        return _gateRefuse(_untrustedActorNotice(i));
    }
    return _gateProceed();
}

// ── Exports ──────────────────────────────────────────────────────────────

module.exports = {
    TRIGGER_LABEL_DOC: TRIGGER_LABEL_DOC,
    ENV_KNOBS: ENV_KNOBS,
    normalizeLogin: normalizeLogin,
    parseTrustedActorsValue: parseTrustedActorsValue,
    resolveTrustedActors: resolveTrustedActors,
    isTrustedActor: isTrustedActor,
    isTrustedHumanActor: isTrustedHumanActor,
    resolveConfiguredTrustedActors: resolveConfiguredTrustedActors,
    latestLabelArmEvent: latestLabelArmEvent,
    decideTrustedActorGate: decideTrustedActorGate,
    readEnvVar: readEnvVar
};
