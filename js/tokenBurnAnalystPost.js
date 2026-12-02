/**
 * Token-Burn Analyst — postJSAction: parse the strict verdict line, route the report.
 *
 * Runs AFTER the CLI agent. The agent wrote outputs/response.md whose FIRST
 * line is the strict verdict JSON (prompt Step 4, v0.2.1):
 *   {"verdict": "active-burn"|"contained"|"clean", "shapes": [{"shape", "keys",
 *    "cause": "tracked-file"|"provider"|"human-owned"|"unknown", "evidence"}],
 *    "spend": {"requests", "tokens"}, "stopActions": ["<key — suppression>"],
 *    "summary": "..."}
 *
 * Routing (prompt Step 6 — the loop acts, the analyst never did):
 *   active-burn -> `agent:skip` stamped on each anchor named in stopActions
 *     (github_add_labels with OWNER/REPO naming — the tokenBurnIo round-4
 *     write-bridge contract; workspace/repository dies on writes), then the
 *     full report commented onto the family's filed [token-burn] issues.
 *   contained  -> report commented onto the filed issues for triage; no labels
 *     change. contained + a `tracked-file` shape is the ARMING route: the loop
 *     may arm a repair leg on the anchor, so an empty machineAuthor is a LOUD
 *     business failure BEFORE any GitHub call (ciAnalystPost parity).
 *   clean      -> the noise verdict commented onto the filed issue as closing
 *     rationale; the issue is NEVER closed/edited/reopened by this pack
 *     (humans close) — no github_assign_issue / *_issue-close/update call
 *     exists anywhere in this file.
 *   dryRun     -> zero GitHub calls (the verdict + result record only).
 *   disabled   -> ZERO io at all (no result record either): the pack is
 *     structurally inert unless customParams.enabled is true (owner gate).
 *
 * Comments are deduped best-effort by a `<!-- token-burn-analyst: <hash> -->`
 * marker (hash of the verdict line) matched against the issue's existing
 * comments. Never assigns: the filed issues stay unassigned by contract.
 *
 * GraalJS-compatible: var declarations, plain functions, no arrow functions,
 * no template literals, no Node APIs.
 */

'use strict';

var ANALYST_RESULT_TARGET = 'outputs/token_burn_analyst_result.json';
var ANALYST_CONTEXT_TARGET = 'input/token_burn_analyst_context.md';
var SKIP_LABEL = 'agent:skip';
var VERDICT_CLASSES = ['active-burn', 'contained', 'clean'];
var CAUSE_CLASSES = ['tracked-file', 'provider', 'human-owned', 'unknown'];
var ARMING_VERDICT = 'contained';
var ARMING_CAUSE = 'tracked-file';
var MARKER_PREFIX = '<!-- token-burn-analyst: ';
var MARKER_SUFFIX = ' -->';
// Comment bridges differ across dmtools builds and a typeof check cannot be
// trusted (proxied globals report 'function' for unknown names) — candidates
// are TRIED IN ORDER (ciAnalystPost linkToOpenIncident parity).
// Comment bridge NAMES, in try order (dmtools builds differ; see postIssueComment).
var MAX_ANCHORS = 25;
var MAX_REPORT_CHARS = 60000;

var ciAnalystParams = require('./common/ciAnalystParams.js');
// The four customParams/flag resolvers are DEDUPED here (identical copies in
// the context pre-action and this post action — one canonical module).
var tokenBurnAnalystResolve = require('./common/tokenBurnAnalystResolve.js');

// ── customParams / response resolution (ciAnalystPost parity) ────────────────

/** Delegates to the shared module; passes this realm's injected global. */
function resolveCustomParams(params) {
    return ciAnalystParams.resolveCustomParams(params, typeof customParams !== 'undefined' ? customParams : undefined);
}

/** The pack's knob block — the shared module's (both analyst packs resolve
 *  their knobs through one canonical block reader). */
function analystBlock(custom) {
    return tokenBurnAnalystResolve.analystBlock(custom);
}

/** jobParams.response — the JSRunner workflow call shape. */
function jobParamsResponseText(params) {
    if (params && params.jobParams && params.jobParams.response) return String(params.jobParams.response);
    return '';
}

/** params.response — the flat call shape. */
function paramsResponseText(params) {
    if (params && params.response) return String(params.response);
    return '';
}

/** The injected `response` global (CliAgent realm). */
function globalResponseText() {
    if (typeof response !== 'undefined' && response) return String(response);
    return '';
}

/** The strict-verdict carrier text: jobParams.response | params.response |
 *  the injected `response` global | '' (first meaningful source wins). */
function resolveResponseText(params) {
    var fromJobParams = jobParamsResponseText(params);
    if (fromJobParams) return fromJobParams;
    var fromParams = paramsResponseText(params);
    if (fromParams) return fromParams;
    return globalResponseText();
}

/** Delegates to the shared module (identical normalization in the context pre-action). */
function normalizeDryRun(value) {
    return ciAnalystParams.normalizeDryRun(value);
}

/** dryRun resolution: the shared module (knob block wins, legacy falls back,
 *  NOTHING set defaults to true — the safe direction). */
var resolveDryRun = tokenBurnAnalystResolve.resolveDryRun;

/** Owner gate — pack-local copy (normalizeEnabled, context pre-action parity;
 *  kept out of the shared ciAnalystParams module so the ci_analyst pack's
 *  dependency surface stays untouched). Absent/falsy/junk = disabled. */
function normalizeEnabled(value) {
    if (value === true) return true;
    if (value === false || value === null || value === undefined || value === '') return false;
    return String(value).toLowerCase() === 'true';
}

function resolveEnabled(custom) {
    var block = analystBlock(custom);
    if (block && block.enabled !== undefined) return normalizeEnabled(block.enabled);
    return normalizeEnabled(custom ? custom.enabled : undefined);
}

/** machineAuthor resolution: the shared module (jobParams win, block /
 *  legacy customParams fall back — either may be absent -> ''). */
var resolveMachineAuthor = tokenBurnAnalystResolve.resolveMachineAuthor;

/** owner/repo from the legacy targetRepository customParam — the shared module. */
var resolveOwnerRepo = tokenBurnAnalystResolve.resolveOwnerRepo;

/** owner/repo for the writes: the shared module (jobParams.repo wins over
 *  the legacy targetRepository customParam; absent -> unbound calls and the
 *  runtime's configured repo applies). */
var resolveRepoCfg = tokenBurnAnalystResolve.resolveRepoCfg;

// ── verdict parsing (tolerant; ciAnalystPost scan pattern, analyst contract) ──

/** Route a parsed verdict object to its class; null when it matches no contract. */
function resolveVerdictClass(parsed) {
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.verdict === 'string' && VERDICT_CLASSES.indexOf(parsed.verdict) !== -1) {
        return parsed.verdict;
    }
    return null;
}

/** Normalized shape row: cause off-vocabulary degrades to 'unknown' (never dropped). */
/** The reliable array check (no Node APIs; cross-realm safe). */
function isArrayValue(value) {
    return Object.prototype.toString.call(value) === '[object Array]';
}

/** Raw shapes[].keys -> trimmed, deduped, first-seen key names. */
function shapeKeyNames(shape) {
    var keys = isArrayValue(shape.keys) ? shape.keys : [];
    var keyNames = [];
    for (var i = 0; i < keys.length; i++) {
        var k = String(keys[i] || '').trim();
        if (k && keyNames.indexOf(k) === -1) keyNames.push(k);
    }
    return keyNames;
}

/** The cause class; anything outside the contract degrades to 'unknown'. */
function shapeCauseClass(shape) {
    var cause = String(shape.cause || '').trim();
    return CAUSE_CLASSES.indexOf(cause) !== -1 ? cause : 'unknown';
}

function normalizeShape(raw) {
    var shape = raw && typeof raw === 'object' ? raw : {};
    return {
        shape: String(shape.shape || '').trim(),
        keys: shapeKeyNames(shape),
        cause: shapeCauseClass(shape),
        evidence: String(shape.evidence || '').trim()
    };
}

/** Raw parsed.shapes -> normalizeShape per entry ([] when absent/not an array). */
function arrayOfNormalized(parsed) {
    var shapes = isArrayValue(parsed && parsed.shapes) ? parsed.shapes : [];
    var normalized = [];
    for (var s = 0; s < shapes.length; s++) normalized.push(normalizeShape(shapes[s]));
    return normalized;
}

/** Raw parsed.stopActions -> trimmed non-empty strings (order preserved). */
function trimmedStopActions(parsed) {
    var stopActions = isArrayValue(parsed && parsed.stopActions) ? parsed.stopActions : [];
    var actions = [];
    for (var a = 0; a < stopActions.length; a++) {
        var action = String(stopActions[a] || '').trim();
        if (action) actions.push(action);
    }
    return actions;
}

/** First single-line strict JSON object in the response that carries an
 *  analyst verdict class. Tolerates fence markers, leading whitespace and
 *  noise lines before/after (the FIRST contract line still wins). */
function parseVerdict(responseText) {
    /** Cheap shape filter before JSON.parse: '{'-wrapped line mentioning "verdict". */
    function looksLikeVerdictLine(line) {
        if (line.length < 2 || line.charAt(0) !== '{' || line.charAt(line.length - 1) !== '}') return false;
        return line.indexOf('"verdict"') !== -1;
    }
    /** Strip a markdown fence prefix ("```json") if the agent wrapped the line. */
    function stripFence(line) {
        var stripped = line;
        while (stripped.charAt(0) === '`') {
            var nl = stripped.indexOf('\n');
            if (nl === -1) return '';
            stripped = stripped.substring(nl + 1);
        }
        return stripped;
    }
    /** Verdict object from a parsed strict-JSON line (null if no contract class). */
    function verdictFromParsed(parsed, lineNumber) {
        var verdictClass = resolveVerdictClass(parsed);
        if (verdictClass === null) return null;
        var spend = (parsed.spend && typeof parsed.spend === 'object' &&
            !isArrayValue(parsed.spend)) ? parsed.spend : {};
        return {
            verdict: verdictClass,
            shapes: arrayOfNormalized(parsed),
            spend: spend,
            stopActions: trimmedStopActions(parsed),
            summary: typeof parsed.summary === 'string' ? parsed.summary : '',
            line: lineNumber
        };
    }
    if (!responseText) return null;
    var lines = String(responseText).split('\n');
    for (var i = 0; i < lines.length; i++) {
        var line = stripFence(lines[i]).trim();
        if (!looksLikeVerdictLine(line)) continue;
        try {
            var verdict = verdictFromParsed(JSON.parse(line), i + 1);
            if (verdict) return verdict;
        } catch (e) {
            // not JSON — keep scanning
        }
    }
    return null;
}

// ── staged context (the preJS dossier — filed issues + containment) ──────────

/** The empty dossier (broken/absent context degrades to it: the report then
 *  embeds in the result record instead of a comment target that does not exist). */
function emptyContext() {
    return { filedIssues: [], agentSkipOnAnchor: {}, anchorPr: {}, keys: [] };
}

/** file_read wrapper: '' on absence AND on throw (best effort, loud reason). */
function tryReadContext(contextPath) {
    try {
        var raw = file_read({ path: contextPath });
        return raw ? String(raw) : '';
    } catch (readErr) {
        console.error('token_burn_analyst: dossier read failed (' + readErr + ') — no comment targets');
        return '';
    }
}

/** The containment block; {} when absent/malformed. */
function containmentOf(parsed) {
    return (parsed.containment && typeof parsed.containment === 'object') ? parsed.containment : {};
}

/** A containment map field (agentSkipOnAnchor / anchorPr); {} when malformed. */
function containmentField(containment, name) {
    var value = containment ? containment[name] : undefined;
    return (value && typeof value === 'object') ? value : {};
}

/** filedIssues from the containment block ([] when absent/not an array). */
function contextFiledIssues(containment) {
    return isArrayValue(containment.filedIssues) ? containment.filedIssues : [];
}

/** struck keys from the dossier's strikeFamily ([] for array/garbage forms). */
function contextKeys(parsed) {
    var family = (parsed || {}).strikeFamily;
    if (!family || isArrayValue(family)) return [];
    return isArrayValue(family.keys) ? family.keys : [];
}

/** The dossier shape from parsed JSON (garbage-tolerant). */
function contextFromParsed(parsed) {
    if (!parsed || typeof parsed !== 'object') return emptyContext();
    var containment = containmentOf(parsed);
    return {
        filedIssues: contextFiledIssues(containment),
        agentSkipOnAnchor: containmentField(containment, 'agentSkipOnAnchor'),
        anchorPr: containmentField(containment, 'anchorPr'),
        keys: contextKeys(parsed)
    };
}

/** Parse the staged dossier JSON (best effort — see emptyContext). */
function parseContext(contextPath) {
    if (!contextPath) return emptyContext();
    var raw = tryReadContext(contextPath);
    if (!raw) return emptyContext();
    var parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (e) {
        console.error('token_burn_analyst: dossier is not parsable JSON — no comment targets');
        return emptyContext();
    }
    return contextFromParsed(parsed);
}

/** Filed [token-burn] issue numbers from the staged dossier (numeric only). */
function filedIssueNumbers(context) {
    var numbers = [];
    var filed = (context && context.filedIssues) || [];
    for (var i = 0; i < filed.length; i++) {
        var number = parseInt((filed[i] || {}).number, 10);
        if (!isNaN(number) && numbers.indexOf(number) === -1) numbers.push(number);
    }
    return numbers;
}

/** Anchor number out of one stopAction string: '#N' first, else the gh-N/pr-N key tail. */
function anchorNumberFromAction(action) {
    var text = String(action || '');
    var hash = /#(\d+)/.exec(text);
    if (hash) return parseInt(hash[1], 10);
    var key = /\b(?:gh|pr)-(\d+)\b/.exec(text);
    return key ? parseInt(key[1], 10) : null;
}

/** 'gh-154' / 'pr-45' -> 154 (tokenBurnReaction.anchorNumberFromKey parity); null otherwise. */
function anchorNumberFromKey(key) {
    var m = /^(?:gh|pr)-(\d+)$/.exec(String(key || ''));
    return m ? parseInt(m[1], 10) : null;
}

/** One candidate anchor into the list: null/NaN/dupes skipped, cap enforced. */
function pushAnchorNumber(numbers, number) {
    if (number === null || number === undefined) return;
    if (isNaN(number) || numbers.indexOf(number) !== -1) return;
    if (numbers.length >= MAX_ANCHORS) return;
    numbers.push(number);
}

/** The family's key anchors + every verdict shape key (first-seen order). */
function shapeKeySources(verdict, context) {
    var keySources = (context && context.keys ? context.keys : []).slice(0);
    for (var s = 0; s < verdict.shapes.length; s++) {
        var keys = verdict.shapes[s].keys;
        for (var k = 0; k < keys.length; k++) {
            if (keySources.indexOf(keys[k]) === -1) keySources.push(keys[k]);
        }
    }
    return keySources;
}

/**
 * Suppression anchors for an active-burn verdict: every anchor named in
 * stopActions ('gh-999 — agent:skip on anchor #999'); when stopActions name
 * none, fall back to the family's own key anchors (an uncontained family
 * needs its stamps regardless of phrasing). Capped at MAX_ANCHORS.
 */
function anchorNumbersFor(verdict, context) {
    var numbers = [];
    for (var a = 0; a < verdict.stopActions.length; a++) {
        pushAnchorNumber(numbers, anchorNumberFromAction(verdict.stopActions[a]));
    }
    if (numbers.length === 0) {
        var keySources = shapeKeySources(verdict, context);
        for (var i = 0; i < keySources.length; i++) {
            pushAnchorNumber(numbers, anchorNumberFromKey(keySources[i]));
        }
    }
    return numbers;
}

// ── arming route (prompt Step 6: contained + tracked-file -> loop may arm) ───

/** True when the verdict routes arming: contained AND any shape owned by a
 *  tracked file (a pull request can repair it — machineAuthor arms the leg). */
function routesArming(verdict) {
    if (!verdict || verdict.verdict !== ARMING_VERDICT) return false;
    for (var i = 0; i < verdict.shapes.length; i++) {
        if (verdict.shapes[i].cause === ARMING_CAUSE) return true;
    }
    return false;
}

// ── comment assembly + dedup ─────────────────────────────────────────────────

/** FNV-1a 32-bit, hex 8 chars (no Node crypto in GraalJS). */
function verdictHash(text) {
    var hash = 0x811c9dc5;
    for (var i = 0; i < text.length; i++) {
        hash = hash ^ (text.charCodeAt(i) & 0xff);
        hash = (hash * 0x01000193) & 0xffffffff;
    }
    var hex = (hash >>> 0).toString(16);
    while (hex.length < 8) hex = '0' + hex;
    return hex;
}

/** The response below the verdict line (the report the prompt wrote). */
function reportBelowVerdict(responseText) {
    var lines = String(responseText || '').split('\n');
    var start = 0;
    for (var i = 0; i < lines.length; i++) {
        if (lines[i].indexOf('"verdict"') !== -1) {
            start = i + 1;
            break;
        }
    }
    var report = lines.slice(start).join('\n').trim();
    if (report.length > MAX_REPORT_CHARS) {
        report = report.substring(0, MAX_REPORT_CHARS) + '\n... (truncated)';
    }
    return report;
}

/** Comment body pieces: dedup marker + verdict header + summary block. */
function verdictHeaderLines(verdict) {
    var lines = [];
    lines.push(MARKER_PREFIX + verdictHash(JSON.stringify(verdict)) + MARKER_SUFFIX);
    lines.push('## Token-burn analyst verdict: `' + verdict.verdict + '`');
    lines.push('');
    if (verdict.summary) {
        lines.push(verdict.summary);
        lines.push('');
    }
    return lines;
}

/** One bullet per verdict shape, then a blank line when any were written. */
function verdictShapeLines(verdict) {
    var lines = [];
    for (var s = 0; s < verdict.shapes.length; s++) {
        var shape = verdict.shapes[s];
        lines.push('- **' + (shape.shape || 'unshaped') + '** (' + shape.cause + '): ' +
            shape.keys.join(', ') + (shape.evidence ? ' — ' + shape.evidence : ''));
    }
    if (verdict.shapes.length > 0) lines.push('');
    return lines;
}

/** The per-verdict-class notice lines (clean = closing rationale, contained
 *  = triage routing). */
function verdictNoticeLines(verdict) {
    var lines = [];
    if (verdict.verdict === 'clean') {
        lines.push('_Noise verdict — closing rationale for the humans. This issue is NOT closed by the analyst; humans close._');
        lines.push('');
    }
    if (verdict.verdict === 'contained') {
        lines.push('_The machinery already tripped; this report routes the triage (repair vs escalation vs close)._');
        lines.push('');
    }
    return lines;
}

/** The report below the verdict line, fenced (absent report -> no block). */
function reportLines(responseText) {
    var lines = [];
    var report = reportBelowVerdict(responseText);
    if (report) {
        lines.push('---');
        lines.push('');
        lines.push(report);
        lines.push('');
    }
    return lines;
}

/** Comment body: dedup marker + verdict header + shapes + the full report. */
function buildCommentBody(verdict, responseText) {
    var lines = verdictHeaderLines(verdict);
    lines = lines.concat(verdictShapeLines(verdict));
    lines = lines.concat(verdictNoticeLines(verdict));
    lines = lines.concat(reportLines(responseText));
    lines.push('---');
    lines.push('<sub>Posted by the token_burn_analyst agent leg. The analyst never assigns and never closes.</sub>');
    return lines.join('\n');
}

/** True when one existing comment carries the marker. */
function commentCarriesMarker(comment, marker) {
    var text = String((comment || {}).body || (comment || {}).text || '');
    return text.indexOf(marker) !== -1;
}

/** First comment in the list carrying the marker (order preserved). */
function markerInComments(list, marker) {
    for (var i = 0; i < list.length; i++) {
        if (commentCarriesMarker(list[i], marker)) return true;
    }
    return false;
}

/** Comment list out of the read payload: an array as-is, an object through
 *  mcpCommentList ({items} / {comments} shapes), anything else []. */
function commentListFromPayload(res) {
    if (isArrayValue(res)) return res;
    if (res && typeof res === 'object') return mcpCommentList(res);
    return [];
}

/** True when a comment carrying the same verdict marker already sits on the
 *  issue (best effort: a failed read posts anyway — duplicate beats silence).
 *  Read bridge: workspace/repository naming tolerated (tokenBurnIo parity). */
function commentAlreadyPosted(ownerRepo, number, marker) {
    if (typeof github_get_pr_comments !== 'function') return false;
    try {
        var res = github_get_pr_comments({
            workspace: ownerRepo.owner || '',
            repository: ownerRepo.repo || '',
            pullRequestId: String(number)
        });
        return markerInComments(commentListFromPayload(res), marker);
    } catch (e) {
        console.error('token_burn_analyst: dedup read failed for #' + number + ' (' + e + ') — posting anyway');
        return false;
    }
}

/** mcpParse-lite: pull the comment array out of a bridge payload shape. */
function mcpCommentList(res) {
    if (!res) return [];
    if (Object.prototype.toString.call(res.items) === '[object Array]') return res.items;
    if (Object.prototype.toString.call(res.comments) === '[object Array]') return res.comments;
    return [];
}

/** Try the runtime's comment globals in order; returns {via, error} — exactly one is set.
 *  (ciAnalystPost parity: typeof-gated module-realm references, tried in order.) */
function postIssueComment(args) {
    var candidates = [];
    if (typeof github_create_comment === 'function') candidates.push(['github_create_comment', github_create_comment]);
    if (typeof github_add_issue_comment === 'function') candidates.push(['github_add_issue_comment', github_add_issue_comment]);
    if (typeof github_add_pr_comment === 'function') candidates.push(['github_add_pr_comment', github_add_pr_comment]);
    var lastError = null;
    for (var cand = 0; cand < candidates.length; cand++) {
        var name = candidates[cand][0];
        var fn = candidates[cand][1];
        try {
            fn(args);
            return { via: name, error: null };
        } catch (candErr) {
            lastError = name + ': ' + candErr;
            console.error('token_burn_analyst: comment via ' + name + ' failed (' + candErr + ') — trying next candidate');
        }
    }
    return { via: null, error: lastError };
}

// ── GitHub writes (OWNER/REPO naming — tokenBurnIo round-4 write contract) ──

/** Stamp agent:skip on ONE anchor. Write bridge: owner/repo + number + labels;
 *  workspace/repository is tolerated by reads only and DIES on writes. */
function labelAnchorWithSkip(ownerRepo, number, result) {
    if (typeof github_add_labels !== 'function') {
        result.anchorLabelErrors.push('github_add_labels unavailable — anchor #' + number + ' stays unstamped');
        return false;
    }
    try {
        var args = {};
        if (ownerRepo.owner) args.owner = ownerRepo.owner;
        if (ownerRepo.repo) args.repo = ownerRepo.repo;
        args.number = number;
        args.labels = [SKIP_LABEL];
        github_add_labels(args);
        result.anchorsLabeled.push(number);
        return true;
    } catch (labelErr) {
        // Non-fatal: the report must still land; the error is recorded loudly.
        result.anchorLabelErrors.push('#' + number + ': ' + String(labelErr));
        console.error('token_burn_analyst: agent:skip on anchor #' + number + ' failed (' + labelErr + ')');
        return false;
    }
}

// ── action ───────────────────────────────────────────────────────────────────

/** The verdict summary/spend ride on the result record (parsed verdicts only). */
function applyVerdictSummary(result, verdict) {
    if (!verdict) return;
    result.summary = verdict.summary;
    result.spend = verdict.spend;
}

/** OWNER/REPO comment args (workspace/repository naming dies on writes). */
function commentArgs(ownerRepo, number, body) {
    var args = {};
    if (ownerRepo.owner) args.owner = ownerRepo.owner;
    if (ownerRepo.repo) args.repo = ownerRepo.repo;
    args.pullRequestId = String(number);
    args.body = body;
    return args;
}

/** Report onto ONE filed issue: marker dedup first, then the candidate
 *  comment chain; every outcome is recorded on the result record. */
function postReportToOneTarget(ownerRepo, number, verdict, verdictClass, body, result) {
    var marker = MARKER_PREFIX + verdictHash(JSON.stringify(verdict)) + MARKER_SUFFIX;
    if (commentAlreadyPosted(ownerRepo, number, marker)) {
        result.commentSkippedDuplicates.push(number);
        return;
    }
    var posted = postIssueComment(commentArgs(ownerRepo, number, body));
    if (posted.via === null) {
        result.commentErrors.push('#' + number + ': ' + posted.error);
        console.error('token_burn_analyst: all comment candidates failed for #' + number + ' (' + posted.error + ')');
    } else {
        result.commentsPosted.push(number);
        result.commentVia = posted.via;
        console.log('token_burn_analyst: report commented onto #' + number + ' (verdict ' + verdictClass + ', via ' + posted.via + ')');
    }
}

/** agent:skip stamped on every active-burn anchor (verdict -> stopActions). */
function stampActiveBurnAnchors(ownerRepo, verdict, context, result) {
    if (verdict.verdict !== 'active-burn') return;
    var anchors = anchorNumbersFor(verdict, context);
    result.stopAnchors = anchors;
    for (var a = 0; a < anchors.length; a++) {
        labelAnchorWithSkip(ownerRepo, anchors[a], result);
    }
}

/** LOUD arming guard: the arming route (contained + tracked-file) with no
 *  machineAuthor would strand a repairable family — fail BEFORE any call. */
function guardArmingMachineAuthor(arming, machineAuthor, result, writeResult) {
    if (!arming) return;
    result.machineAuthor = machineAuthor;
    if (machineAuthor !== '') return;
    result.success = false;
    result.machineAuthorMissing = true;
    result.error = 'arming route (contained + tracked-file) requires customParams.machineAuthor — assignment is the repair-leg arming act; refusing a silent unarmable route';
    console.error('token_burn_analyst: ' + result.error);
    writeResult();
    throw new Error('token_burn_analyst: ' + result.error);
}

function action(params) {
    var custom = resolveCustomParams(params);
    var responseText = resolveResponseText(params);
    var dryRun = resolveDryRun(custom);
    var repoCfg = resolveRepoCfg(params, custom);
    var ownerRepo = { owner: repoCfg.owner, repo: repoCfg.repo };

    // OWNER GATE — the pack is structurally inert: ZERO io (no result record,
    // no GitHub call) unless enabled is true. The workflow gate is the primary
    // guard; this is the in-pack backstop.
    if (!resolveEnabled(custom)) {
        console.log('token_burn_analyst: disabled (enabled!=true) — post action inert, nothing read, nothing written');
        return true;
    }

    var verdict = parseVerdict(responseText);
    var context = parseContext(ANALYST_CONTEXT_TARGET);
    var verdictClass = verdict ? verdict.verdict : null;
    var arming = routesArming(verdict);
    var result = {
        dryRun: dryRun,
        verdictParsed: verdict !== null,
        verdict: verdictClass,
        routesArming: arming,
        anchorsLabeled: [],
        anchorLabelErrors: [],
        commentsPosted: [],
        commentSkippedDuplicates: [],
        commentErrors: [],
        reportEmbedded: false
    };
    applyVerdictSummary(result, verdict);

    function writeResult() {
        file_write({ path: ANALYST_RESULT_TARGET, content: JSON.stringify(result, null, 2) + '\n' });
    }

    if (!verdict) {
        console.error('token_burn_analyst: no strict verdict JSON line found in outputs/response.md — nothing routed');
        result.error = 'no verdict JSON line in response';
        writeResult();
        return true;
    }
    if (dryRun) {
        console.log('token_burn_analyst: dryRun=true — verdict recorded, NO GitHub call made');
        writeResult();
        return true;
    }

    var machineAuthor = resolveMachineAuthor(params, custom);
    guardArmingMachineAuthor(arming, machineAuthor, result, writeResult);

    stampActiveBurnAnchors(ownerRepo, verdict, context, result);

    var targets = filedIssueNumbers(context);
    if (targets.length === 0) {
        result.reportEmbedded = true;
        console.log('token_burn_analyst: no filed issue in the dossier — report kept in the result record');
    }
    var body = buildCommentBody(verdict, responseText);
    for (var t = 0; t < targets.length; t++) {
        postReportToOneTarget(ownerRepo, targets[t], verdict, verdictClass, body, result);
    }

    writeResult();
    return true;
}

// ── exports ──────────────────────────────────────────────────────────────────

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        action: action,
        parseVerdict: parseVerdict,
        resolveVerdictClass: resolveVerdictClass,
        normalizeShape: normalizeShape,
        normalizeDryRun: normalizeDryRun,
        resolveDryRun: resolveDryRun,
        normalizeEnabled: normalizeEnabled,
        resolveEnabled: resolveEnabled,
        analystBlock: analystBlock,
        resolveCustomParams: resolveCustomParams,
        resolveResponseText: resolveResponseText,
        resolveMachineAuthor: resolveMachineAuthor,
        resolveRepoCfg: resolveRepoCfg,
        resolveOwnerRepo: resolveOwnerRepo,
        parseContext: parseContext,
        filedIssueNumbers: filedIssueNumbers,
        anchorNumbersFor: anchorNumbersFor,
        anchorNumberFromAction: anchorNumberFromAction,
        anchorNumberFromKey: anchorNumberFromKey,
        routesArming: routesArming,
        verdictHash: verdictHash,
        buildCommentBody: buildCommentBody,
        commentAlreadyPosted: commentAlreadyPosted,
        reportBelowVerdict: reportBelowVerdict,
        ANALYST_RESULT_TARGET: ANALYST_RESULT_TARGET,
        ANALYST_CONTEXT_TARGET: ANALYST_CONTEXT_TARGET,
        SKIP_LABEL: SKIP_LABEL,
        VERDICT_CLASSES: VERDICT_CLASSES,
        ARMING_CAUSE: ARMING_CAUSE
    };
}
