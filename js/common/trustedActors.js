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
    var isString = typeof raw === 'string';
    if (isString && !raw.trim()) return null;
    if (!isString && !Array.isArray(raw)) {
        return { actors: [], error: 'unsupported type ' + typeof raw };
    }
    var head = isString ? raw.trim().charAt(0) : '';
    if (isString && (head === '[' || head === '{')) {
        var parsed = null;
        try { parsed = JSON.parse(raw); } catch (e) {
            return { actors: [], error: 'malformed JSON (' + (e && e.message || e) + ')' };
        }
        if (!Array.isArray(parsed)) {
            return { actors: [], error: 'JSON value is not an array' };
        }
        return finishEntries(parsed, 'JSON array');
    }
    if (Array.isArray(raw)) return finishEntries(raw, 'array');
    return finishEntries(String(raw).split(','), 'CSV');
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
        if (typeof java !== 'undefined' && java && java.lang && java.lang.System) {
            var v = java.lang.System.getenv(name);
            if (v !== null && v !== undefined) return String(v);
        }
    } catch (eJava) { /* no java bridge — node harness / standalone */ }
    try {
        if (typeof process !== 'undefined' && process.env && process.env[name] !== undefined) {
            return String(process.env[name]);
        }
    } catch (eNode) { /* no process global */ }
    return null;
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
    var err = (typeof o.error === 'function') ? o.error : null;
    var read = typeof o.envReader === 'function'
        ? o.envReader
        : (o.env
            ? function (name) {
                var v = o.env[name];
                return (v === undefined || v === null) ? null : String(v);
            }
            : readEnvVar);

    // 1. Env knobs, in precedence order; the first SET knob wins (even
    //    when it parses to fail-closed [] — a broken top knob must not
    //    silently fall through to the lower ones).
    for (var i = 0; i < ENV_KNOBS.length; i++) {
        var raw = read(ENV_KNOBS[i]);
        if (raw !== null && raw !== undefined && String(raw).trim()) {
            var parsed = parseTrustedActorsValue(raw);
            if (parsed.error) {
                if (err) {
                    err('trustedActors: env ' + ENV_KNOBS[i] + ' is unusable (' +
                        parsed.error + ') — trusting NOBODY (fail closed, gh-1636)');
                }
                return [];
            }
            return parsed.actors.slice();
        }
    }

    // 2. jobParams, then config (the same project-override order every
    //    deployment knob uses). Arrays normalize; strings parse as
    //    CSV/JSON; an unusable value fails closed with a loud error.
    var fromParams = parseConfiguredActors(o.jobParams && o.jobParams.trustedActors,
        'jobParams.trustedActors', err);
    if (fromParams !== null) return fromParams;
    var fromConfig = parseConfiguredActors(o.config && o.config.trustedActors,
        'config.trustedActors', err);
    if (fromConfig !== null) return fromConfig;

    // 3. Default: ONLY the repository owner.
    return o.owner ? [normalizeLogin(o.owner)] : [];
}

function parseConfiguredActors(value, knob, err) {
    if (value === undefined || value === null) return null;
    if (Array.isArray(value) && !value.length) return null; // absent-array ≡ unset
    var parsed = Array.isArray(value)
        ? finishEntries(value, 'array')
        : parseTrustedActorsValue(value);
    if (!parsed) return null;
    if (parsed.error) {
        if (err) {
            err('trustedActors: ' + knob + ' is unusable (' + parsed.error +
                ') — trusting NOBODY (fail closed, gh-1636)');
        }
        return [];
    }
    return parsed.actors.slice();
}

// The CONFIGURED-ONLY resolution: the same precedence chain, but an
// UNCONFIGURED deployment resolves to null instead of [owner]. The
// legacy human-keyed gates (e.g. the guest manual ai_validating merge
// arm) call this so an unconfigured deployment keeps its historical
// any-human behavior, while ANY configured knob (even a hard fail-closed
// []) is enforced strictly.
function resolveConfiguredTrustedActors(opts) {
    var o = opts || {};
    var err = (typeof o.error === 'function') ? o.error : null;
    var read = typeof o.envReader === 'function'
        ? o.envReader
        : (o.env
            ? function (name) {
                var v = o.env[name];
                return (v === undefined || v === null) ? null : String(v);
            }
            : readEnvVar);
    for (var i = 0; i < ENV_KNOBS.length; i++) {
        var raw = read(ENV_KNOBS[i]);
        if (raw !== null && raw !== undefined && String(raw).trim()) {
            var parsed = parseTrustedActorsValue(raw);
            if (parsed.error) {
                if (err) {
                    err('trustedActors: env ' + ENV_KNOBS[i] + ' is unusable (' +
                        parsed.error + ') — trusting NOBODY (fail closed, gh-1636)');
                }
                return [];
            }
            return parsed.actors.slice();
        }
    }
    var fromParams = parseConfiguredActors(o.jobParams && o.jobParams.trustedActors,
        'jobParams.trustedActors', err);
    if (fromParams !== null) return fromParams;
    var fromConfig = parseConfiguredActors(o.config && o.config.trustedActors,
        'config.trustedActors', err);
    if (fromConfig !== null) return fromConfig;
    return null;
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
    var list = null;
    try {
        var obj = (typeof raw === 'string') ? JSON.parse(raw) : raw;
        list = Array.isArray(obj) ? obj : null;
    } catch (e) { list = null; }
    if (!list) return null;
    var wanted = Array.isArray(labels) ? labels : [];
    if (!wanted.length) return null;
    var newest = null;
    for (var i = 0; i < list.length; i++) {
        var ev = list[i];
        var name = _eventLabelName(ev);
        var hit = false;
        for (var w = 0; w < wanted.length; w++) {
            if (String(name) === String(wanted[w])) { hit = true; break; }
        }
        if (!hit) continue;
        var kind = (ev && ev.event) || null;
        if (kind !== 'labeled' && kind !== 'unlabeled') continue;
        newest = { kind: kind, login: _eventActorLogin(ev),
                   createdAt: ev.created_at || null, label: name };
    }
    if (!newest || newest.kind !== 'labeled' || !newest.login) return null;
    return { login: newest.login, createdAt: newest.createdAt, label: newest.label };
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
function decideTrustedActorGate(input) {
    var i = input || {};
    if (i.eventName !== 'issues' || i.action !== 'assigned') {
        return { proceed: true, notice: null };
    }
    var errors = [];
    var trusted = resolveTrustedActors({
        env: { FACTORY_TRUSTED_ACTORS: String(i.trustedActorsRaw || '') },
        owner: i.owner,
        error: function (m) { errors.push(m); }
    });
    if (String(i.trustedActorsRaw || '').trim() && errors.length) {
        // A SET but malformed knob already resolved to [] above.
        return {
            proceed: false,
            notice: 'untrusted actor "' + String(i.actor || '') +
                '" — ignored (trusted-actor config malformed; fail closed)'
        };
    }
    var machineRaw = String(i.machineIdentitiesRaw || '');
    var agentHandle = normalizeLogin(i.agentHandle || '');
    var actor = normalizeLogin(i.actor);
    if (!actor) {
        return {
            proceed: false,
            notice: 'untrusted actor — ignored (no readable event actor; fail closed)'
        };
    }
    if (machineAuthorModule.isMachineLogin(actor, machineRaw) ||
        (agentHandle && actor === agentHandle)) {
        return { proceed: true, notice: null };
    }
    if (!isTrustedActor(actor, trusted)) {
        return {
            proceed: false,
            notice: 'untrusted actor "' + String(i.actor) +
                '" — ignored (not in TRUSTED_ACTORS ∪ machineAuthor; gh-1636)'
        };
    }
    return { proceed: true, notice: null };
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
