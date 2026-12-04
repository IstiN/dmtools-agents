/**
 * Dev-leg response contract (stage-0 slice) — machine-only gate on the PR
 * body source BEFORE createPullRequest runs in the dev post-actions.
 *
 * The problem (gh-742's blind spot): the AI CLI can die SILENTLY — provider
 * outage, OOM, context overflow, harness kill — without the interrupted
 * marker and without writing outputs/response.md. gh-742 fires only when the
 * interrupted comment exists; a leg that died earlier (or wrote a stub) used
 * to sail through: the post-action committed whatever partial diff existed
 * and createPullRequest fell back to the 'Development changes.' default body
 * (js/common/pullRequest.js resolveBodyContent). The wrapper saw success +
 * PR and armed agent:review on a placeholder PR — pure token waste, and the
 * garbage could land on main.
 *
 * This module is the conservative, per-repo-tunable contract for the PR body
 * source. Stage-0 rules (semantic checks wait for shadow-mode data):
 *   1. absent / empty / whitespace-only  → 'response.md missing or empty';
 *   2. trimmed length < minBodyChars     → 'response below minimum length'
 *                                          (default 200 chars);
 *   3. equals the default placeholder    → 'default placeholder body'.
 *
 * Modes (customParams.legResponseContract, per-repo patchable — deepMerge
 * recursion means a repo config can flip just the mode):
 *   - 'shadow' (DEFAULT): the caller warns, counts and PROCEEDS — the leg
 *     stays green while shadow data accumulates (defender rollout pattern).
 *   - 'enforce': the caller fails the run gh-742-style (marked error) so the
 *     review leg never arms. NO auto-retry and NO new dispatch loops here —
 *     the existing zombie/park machinery stays the only re-dispatch path.
 *
 * Pure module: no requires, no injected globals, JSON-safe output. The dev
 * post-actions own all side effects (comment, warn, throw) so both this
 * contract and their behavior stay unit-testable without a tracker.
 */

// Stage-0 knobs — the config default mirrors these exactly.
var DEFAULT_MODE = 'shadow';
var DEFAULT_MIN_BODY_CHARS = 200;

// The pullRequest.js defaultBody fallback (developTicketAndCreatePR.js
// createPullRequest) — a body equal to this is a phantom-PR signature.
var DEFAULT_PLACEHOLDER_BODY = 'Development changes.';

// Greppable observability markers (log lines + action result / error
// message). Kept verbatim in one place so wiring and greps never drift.
var REJECTED_MARKER = 'RESPONSE-CONTRACT-REJECTED:';
var SHADOW_MARKER = 'RESPONSE-CONTRACT-SHADOW:';

// Normalize any input into the trimmed text + its trimmed char count.
function trimmedBodyOf(bodyContent) {
    var text = (bodyContent === null || bodyContent === undefined) ? '' : String(bodyContent);
    var trimmed = text.trim();
    return { trimmed: trimmed, chars: trimmed.length };
}

/**
 * Resolve the contract settings from the caller's customParams knob:
 *   legResponseContract: { mode: 'shadow'|'enforce', minBodyChars: <n> }
 * Anything unrecognized degrades to the safe default (shadow / 200) — a
 * config typo must never flip a leg into enforce by accident, and a missing
 * knob (consumer repos that predate this one) must never fail a leg.
 */
function contractSettingsOf(customParams) {
    var knob = customParams ? customParams.legResponseContract : null;
    return {
        mode: (knob && typeof knob.mode === 'string' && knob.mode) ? knob.mode : DEFAULT_MODE,
        minBodyChars: minBodyCharsOf(knob)
    };
}

// A knob value is trusted only when it is a finite non-negative number.
function minBodyCharsOf(knob) {
    return (knob && typeof knob.minBodyChars === 'number' &&
        isFinite(knob.minBodyChars) && knob.minBodyChars >= 0) ? knob.minBodyChars : DEFAULT_MIN_BODY_CHARS;
}

/**
 * Validate the PR body source. @param {string} bodyContent — the resolved
 * outputs/response.md content (the same string the caller hands to PR
 * creation). @param {Object} opts — { minBodyChars } (contractSettingsOf
 * output shape); minBodyChars is the minimum TRIMMED length.
 *
 * @returns {ok, reason, stats:{chars}} — ok=false carries a stable reason
 * string for the markers/comment; stats.chars is the trimmed char count.
 */
function validateResponseForPr(bodyContent, opts) {
    var min = (opts && typeof opts.minBodyChars === 'number' &&
        isFinite(opts.minBodyChars) && opts.minBodyChars >= 0) ? opts.minBodyChars : DEFAULT_MIN_BODY_CHARS;
    var body = trimmedBodyOf(bodyContent);
    if (!body.trimmed) {
        return { ok: false, reason: 'response.md missing or empty', stats: { chars: 0 } };
    }
    if (body.chars < min) {
        return { ok: false, reason: 'response below minimum length', stats: { chars: body.chars } };
    }
    if (body.trimmed === DEFAULT_PLACEHOLDER_BODY) {
        return { ok: false, reason: 'default placeholder body', stats: { chars: body.chars } };
    }
    return { ok: true, reason: '', stats: { chars: body.chars } };
}

/**
 * One call for the dev post-actions: validate + resolve the mode into the
 * decision the caller acts on. customParams is the leg's customParams object
 * (the knob lives at customParams.legResponseContract).
 *
 * @returns {ok, reason, stats, mode, enforce, shadow}
 *   enforce: !ok && mode === 'enforce' → the caller must fail the run;
 *   shadow:  !ok && any other mode    → the caller warns and proceeds.
 */
function legResponseDecision(bodyContent, customParams) {
    var settings = contractSettingsOf(customParams);
    var result = validateResponseForPr(bodyContent, settings);
    return {
        ok: result.ok,
        reason: result.reason,
        stats: result.stats,
        mode: settings.mode,
        enforce: !result.ok && settings.mode === 'enforce',
        shadow: !result.ok && settings.mode !== 'enforce'
    };
}


// ── Dev post-action seam ─────────────────────────────────────────────────────
// The behavior the dev post-actions need, with the realm-specific seams
// injected: the tracker/markup globals stay with the caller (hooks), the
// decision, warn, markers and the marked error live here. Keeps the pinned
// dev modules complexity-flat (module-size pins allow zero growth there).

/**
 * Best-effort violation comment body (same contract as the fatal-CLI comment:
 * the caller posts it inside its own try/catch).
 */
function rejectionCommentOf(markup, ticketKey, reason) {
    var m = markup.forTicket(ticketKey);
    return m.h(3, '❌ Dev-Leg Response Contract Violation') + '\n\n' +
        'The leg summary (outputs/response.md) does not satisfy the dev-leg response contract: ' +
        m.bold(REJECTED_MARKER + ' ' + reason) + '\n\n' +
        'No pull request was created — the run fails loudly instead of arming review on a placeholder or empty body. ' +
        'Re-run the development leg after the delivery issue is fixed.';
}

/**
 * The gate between PR-body resolution and PR creation.
 *
 * @param {string} bodyContent the resolved outputs/response.md content
 * @param {Object} customParams the leg's customParams (knob at
 *   customParams.legResponseContract)
 * @param {Object} hooks realm seams: { ticketKey, markup, postComment(body) } —
 *   markup/postComment are optional; a broken tracker must not mask the throw.
 *
 * @returns the shadow marker string when a shadow rejection let the leg
 *   proceed (the caller carries it on its action result), null when the body
 *   passed. Throws the marked legResponseInvalid error in enforce mode —
 *   gh-742 mechanism: the run goes RED, review never arms, NO retry loop.
 */
function gateResponseForPr(bodyContent, customParams, hooks) {
    var decision = legResponseDecision(bodyContent, customParams);
    if (decision.ok) return null;
    if (decision.enforce) {
        return enforceRejection(hooks, decision);
    }
    console.warn('::warning:: Leg response contract (shadow): ' + decision.reason +
        ' (' + decision.stats.chars + ' chars)');
    console.log(SHADOW_MARKER + ' ' + decision.reason + ' (' + decision.stats.chars + ' chars)');
    return SHADOW_MARKER + ' ' + decision.reason;
}

// Best-effort violation comment — a broken tracker seam must not mask the
// throw that follows (same contract as the fatal-CLI comment).
function postRejectionComment(hooks, reason) {
    if (!hooks || typeof hooks.postComment !== 'function') return;
    try {
        var body = (hooks.markup && typeof hooks.markup === 'object')
            ? rejectionCommentOf(hooks.markup, hooks.ticketKey, reason)
            : (REJECTED_MARKER + ' ' + reason);
        hooks.postComment(body);
    } catch (e) {
        console.error('Failed to post response-contract rejection comment:', e);
    }
}

// Never returns: posts the comment, logs the marker, throws the marked error
// (gh-742 mechanism — the run goes RED, review never arms, NO retry loop).
function enforceRejection(hooks, decision) {
    postRejectionComment(hooks, decision.reason);
    console.error(REJECTED_MARKER + ' ' + decision.reason);
    var err = new Error('Dev-leg response contract rejected the PR body for ' +
        ((hooks && hooks.ticketKey) || '') +
        ' — ' + REJECTED_MARKER + ' ' + decision.reason +
        ' — failing the run so review never arms on a placeholder PR (no auto-retry: the zombie/park machinery stays the only re-dispatch path)');
    err.legResponseInvalid = true;
    throw err;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        DEFAULT_MODE: DEFAULT_MODE,
        DEFAULT_MIN_BODY_CHARS: DEFAULT_MIN_BODY_CHARS,
        DEFAULT_PLACEHOLDER_BODY: DEFAULT_PLACEHOLDER_BODY,
        REJECTED_MARKER: REJECTED_MARKER,
        SHADOW_MARKER: SHADOW_MARKER,
        contractSettingsOf: contractSettingsOf,
        validateResponseForPr: validateResponseForPr,
        legResponseDecision: legResponseDecision,
        rejectionCommentOf: rejectionCommentOf,
        gateResponseForPr: gateResponseForPr,
        enforceRejection: enforceRejection,
        postRejectionComment: postRejectionComment,
        minBodyCharsOf: minBodyCharsOf
    };
}
