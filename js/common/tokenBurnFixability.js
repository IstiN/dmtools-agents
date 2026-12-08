/**
 * tokenBurnFixability — the defender v2 two-class fixability classifier
 * (extracted from tokenBurnReaction.js: the module-size ratchet owns one
 * classifier module; the reaction file aliases fixabilityForStrike in and
 * re-exports it, call sites unchanged).
 *
 * The owner health-observer vision: a future ci-heal-cousin observer will
 * attempt to FIX burns, so the defender CLASSIFIES each strike instead of
 * blind-stamping needs-human everywhere:
 *   - GREEN-no-artifact predicates (P1 dev, P2 review, P3 rework — the agent
 *     finished green deciding it was done; a machine cannot judge why the
 *     artifact is missing) → `human` (reaction issue + anchor carry BOTH
 *     needs-human and agent:skip);
 *   - RED predicates (P5 leg red after spend, P6 postJS death) →
 *     `separable` (a red leg is plausibly a small breakage fixable in a
 *     separate change) — refined to `human` when the strike carries failure
 *     text matching the auth/quota/billing signatures.
 * The observer queue is machine-readable: reaction issues labeled
 * `token-burn` + `agent:skip` WITHOUT `needs-human`; needs-human presence
 * means "human required" consistently on the anchor and the issue. The
 * defender never removes labels — the future health observer is the only
 * remover.
 *
 * The shipped factory-data row contract (tokenBurnEvalRows.normalizeRow:
 * request counts + source only) and the run evidence (conclusion/timing
 * only) expose NO failure text today — the quota refinement is WIRED but
 * INERT until the reporter adds a field (the classifier reads
 * record.failureText, then any run's failureMessage/failureText/
 * errorMessage). Config: tokenBurnDefender.fixability {forceHuman,
 * forceSeparable, quotaPatterns} — project tuning lives in the consuming
 * repo's .dmtools/config.js; this repo ships the generic defaults.
 *
 * GraalJS-compatible: var/plain functions, JSON-safe data, no globals.
 */

'use strict';

/** The green-no-artifact predicates (the agent finished green deciding it
 *  was done — a machine cannot judge why the landing artifact is missing). */
var FIXABILITY_GREEN_PREDICATES = ['P1', 'P2', 'P3'];

/** The red predicates (a red leg is plausibly a small breakage fixable in
 *  a separate change — the health-observer queue). */
var FIXABILITY_RED_PREDICATES = ['P5', 'P6'];

/** The default auth/quota/billing signatures (substring, case-insensitive;
 *  the /401|403|429|quota|billing|subscription/i contract). */
var DEFAULT_QUOTA_PATTERNS = ['401', '403', '429', 'quota', 'billing', 'subscription'];

/** One run's failure-text field, or null (single-caller helper — CC ratchet). */
function runFailureTextOf(run) {
    var r = run || {};
    var fields = [r.failureMessage, r.failureText, r.errorMessage];
    for (var f = 0; f < fields.length; f++) {
        if (typeof fields[f] === 'string' && fields[f]) return fields[f];
    }
    return null;
}

/** The strike's failure text, or null. The shipped factory-data contract
 *  (tokenBurnStrikeBuild.makeStrike: runs carry url/conclusion/timing
 *  only; rows carry request counts + source) exposes NO failure text —
 *  this probe reads the natural extension points (record.failureText,
 *  then any run's failureMessage/failureText/errorMessage) so the quota
 *  refinement lights up without another code change when the reporter
 *  adds the field. */
function failureTextOf(record) {
    if (typeof (record && record.failureText) === 'string' && record.failureText) {
        return record.failureText;
    }
    var runs = (record && record.runs) || [];
    for (var i = 0; i < runs.length; i++) {
        var text = runFailureTextOf(runs[i]);
        if (text !== null) return text;
    }
    return null;
}

/** The quota/auth/billing signature match (literal substrings,
 *  case-insensitive; cfg.fixability.quotaPatterns replaces the
 *  default /401|403|429|quota|billing|subscription/i set). */
function matchesQuotaPattern(cfg, text) {
    var patterns = ((cfg && cfg.fixability) || {}).quotaPatterns;
    if (!Array.isArray(patterns)) patterns = DEFAULT_QUOTA_PATTERNS;
    var hay = String(text).toLowerCase();
    for (var i = 0; i < patterns.length; i++) {
        if (hay.indexOf(String(patterns[i]).toLowerCase()) !== -1) return true;
    }
    return false;
}

/** The red verdict with the quota refinement (inner single-caller — CC
 *  ratchet): matching failure text flips the class to human. */
function redVerdict(cfg, record, predicate) {
    var text = failureTextOf(record);
    if (text !== null && matchesQuotaPattern(cfg, text)) {
        return { klass: 'human',
            reason: predicate + ' failure text matches the auth/quota/billing ' +
                'signatures — dead quota/subscription needs a human' };
    }
    return { klass: 'separable',
        reason: predicate + ' red-after-spend burn — a red leg is plausibly a ' +
            'small breakage fixable in a separate change (health-observer queue)' };
}

/** fixabilityForStrike — the defender v2 two-class decision for ONE strike
 *  record (the PRIMARY strike of a family drives the family's labels):
 *   - P1/P2/P3 (green but no artifact) → `human`;
 *   - P5/P6 (red after spend) → `separable`, refined to `human` when the
 *     strike carries failure text matching the quota/auth/billing
 *     signatures (cfg.fixability.quotaPatterns — inert in production today:
 *     the factory-data row contract exposes no failure text, see the module
 *     header);
 *   - cfg.fixability.forceHuman / forceSeparable overrides win;
 *   - P4a/P4b and unknown predicates default to `human` (conservative —
 *     no machine-judgeable red leg; a repo can tune via forceSeparable).
 *  Returns { klass: 'human'|'separable', reason: string } — the reason
 *  names the deciding predicate and lands verbatim in the verdict. */
function fixabilityForStrike(cfg, record) {
    /** The explicit override for the predicate, or null — forceHuman wins
     *  when a predicate sits in BOTH lists (the fuller label set is the
     *  conservative read). */
    function forcedFixabilityClass(predicate) {
        var fixCfg = (cfg && cfg.fixability) || {};
        if ((fixCfg.forceHuman || []).indexOf(predicate) !== -1) return 'human';
        if ((fixCfg.forceSeparable || []).indexOf(predicate) !== -1) return 'separable';
        return null;
    }

    var predicate = String((record && record.predicate) || '');
    var forced = forcedFixabilityClass(predicate);
    if (forced) {
        return { klass: forced,
            reason: 'config override fixability.' +
                (forced === 'human' ? 'forceHuman' : 'forceSeparable') +
                ' includes ' + predicate };
    }
    if (FIXABILITY_GREEN_PREDICATES.indexOf(predicate) !== -1) {
        return { klass: 'human',
            reason: predicate + ' green-no-artifact burn — the agent finished green ' +
                'deciding it was done; a machine cannot judge why the landing ' +
                'artifact is missing (human triage)' };
    }
    if (FIXABILITY_RED_PREDICATES.indexOf(predicate) !== -1) {
        return redVerdict(cfg, record, predicate);
    }
    return { klass: 'human',
        reason: predicate + ' exposes no red leg to fix — defaulting to human triage' };
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        FIXABILITY_GREEN_PREDICATES: FIXABILITY_GREEN_PREDICATES,
        FIXABILITY_RED_PREDICATES: FIXABILITY_RED_PREDICATES,
        DEFAULT_QUOTA_PATTERNS: DEFAULT_QUOTA_PATTERNS,
        fixabilityForStrike: fixabilityForStrike
    };
}
