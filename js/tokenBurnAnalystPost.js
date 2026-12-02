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

// ── customParams / response resolution (ciAnalystPost parity) ────────────────

/** Delegates to the shared module; passes this realm's injected global. */
function resolveCustomParams(params) {
    return ciAnalystParams.resolveCustomParams(params, typeof customParams !== 'undefined' ? customParams : undefined);
}

/** The pack's knob block (kit-lane contract: the workflow's canonical call
 *  shape and the per-agent patch route both land here — context parity). */
function analystBlock(custom) {
    var block = custom && custom.tokenBurnAnalyst;
    return (block && typeof block === 'object') ? block : {};
}

function resolveResponseText(params) {
    if (params && params.jobParams && params.jobParams.response) return String(params.jobParams.response);
    if (params && params.response) return String(params.response);
    if (typeof response !== 'undefined' && response) return String(response);
    return '';
}

/** Delegates to the shared module (identical normalization in the context pre-action). */
function normalizeDryRun(value) {
    return ciAnalystParams.normalizeDryRun(value);
}

/** dryRun: the knob block wins, legacy top-level falls back; NOTHING set
 *  defaults to true (context resolveDryRun parity — the safe direction). */
function resolveDryRun(custom) {
    var block = analystBlock(custom);
    if (block && block.dryRun !== undefined && block.dryRun !== null && block.dryRun !== '') {
        return normalizeDryRun(block.dryRun);
    }
    if (custom && custom.dryRun !== undefined && custom.dryRun !== null && custom.dryRun !== '') {
        return normalizeDryRun(custom.dryRun);
    }
    return true;
}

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

/** machineAuthor: the workflow passes it on jobParams (the arming act's
 *  login); block / legacy customParams fall back (context parity). */
function resolveMachineAuthor(params, custom) {
    var p = (params && params.jobParams) || params || {};
    if (p.machineAuthor !== undefined && p.machineAuthor !== null && String(p.machineAuthor) !== '') {
        return String(p.machineAuthor).trim();
    }
    var block = analystBlock(custom);
    if (block && block.machineAuthor) return String(block.machineAuthor).trim();
    return custom && custom.machineAuthor ? String(custom.machineAuthor).trim() : '';
}

/** "owner/repo" | {repository|repo|full_name:"owner/repo"} | "" -> {owner, repo} (either may stay null). */
function resolveOwnerRepo(targetRepository) {
    /** Pull the "owner/repo" text out of a string or object form. */
    function repoTextFrom(raw) {
        if (raw && typeof raw === 'object') {
            return String(raw.repository || raw.repo || raw.full_name || '').trim();
        }
        return raw ? String(raw).trim() : '';
    }
    /** Split on the first inner slash; either side may stay null. */
    function splitOwnerRepo(text) {
        var slash = text.indexOf('/');
        if (slash <= 0 || slash >= text.length - 1) return { owner: null, repo: null };
        return { owner: text.slice(0, slash), repo: text.slice(slash + 1) };
    }
    return splitOwnerRepo(repoTextFrom(targetRepository));
}

/** owner/repo for the writes: jobParams.repo ('owner/name', the workflow
 *  contract) wins over the legacy targetRepository customParam; absent ->
 *  unbound calls and the runtime's configured repo applies (ciAnalystPost
 *  parity; context resolveRepoCfg copy). */
function resolveRepoCfg(params, custom) {
    var p = (params && params.jobParams) || params || {};
    if (p.repo && String(p.repo).indexOf('/') > 0) {
        var parts = String(p.repo).split('/');
        return { owner: parts[0], repo: parts.slice(1).join('/'), repository: String(p.repo) };
    }
    var fromCustom = resolveOwnerRepo(custom ? custom.targetRepository : '');
    return {
        owner: fromCustom.owner || '',
        repo: fromCustom.repo || '',
        repository: fromCustom.owner && fromCustom.repo ? fromCustom.owner + '/' + fromCustom.repo : ''
    };
}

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
function normalizeShape(raw) {
    var shape = raw && typeof raw === 'object' ? raw : {};
    var cause = String(shape.cause || '').trim();
    var keys = Object.prototype.toString.call(shape.keys) === '[object Array]' ? shape.keys : [];
    var keyNames = [];
    for (var i = 0; i < keys.length; i++) {
        var k = String(keys[i] || '').trim();
        if (k && keyNames.indexOf(k) === -1) keyNames.push(k);
    }
    return {
        shape: String(shape.shape || '').trim(),
        keys: keyNames,
        cause: CAUSE_CLASSES.indexOf(cause) !== -1 ? cause : 'unknown',
        evidence: String(shape.evidence || '').trim()
    };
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
    /** Build the verdict object from a parsed strict-JSON line (null if no contract class). */
    function verdictFromParsed(parsed, lineNumber) {
        var verdictClass = resolveVerdictClass(parsed);
        if (verdictClass === null) return null;
        var shapes = Object.prototype.toString.call(parsed.shapes) === '[object Array]' ? parsed.shapes : [];
        var stopActions = Object.prototype.toString.call(parsed.stopActions) === '[object Array]' ? parsed.stopActions : [];
        var actions = [];
        for (var a = 0; a < stopActions.length; a++) {
            var action = String(stopActions[a] || '').trim();
            if (action) actions.push(action);
        }
        var normalized = [];
        for (var s = 0; s < shapes.length; s++) normalized.push(normalizeShape(shapes[s]));
        var spend = (parsed.spend && typeof parsed.spend === 'object' &&
            Object.prototype.toString.call(parsed.spend) !== '[object Array]') ? parsed.spend : {};
        return {
            verdict: verdictClass,
            shapes: normalized,
            spend: spend,
            stopActions: actions,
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

/** Parse the staged dossier JSON (best effort — a broken context degrades to
 *  an empty one: the report then embeds in the result record instead of a
 *  comment target that does not exist). */
function parseContext(contextPath) {
    var empty = { filedIssues: [], agentSkipOnAnchor: {}, anchorPr: {}, keys: [] };
    if (!contextPath) return empty;
    var raw;
    try {
        raw = file_read({ path: contextPath });
    } catch (readErr) {
        console.error('token_burn_analyst: dossier read failed (' + readErr + ') — no comment targets');
        return empty;
    }
    if (!raw) return empty;
    var parsed;
    try {
        parsed = JSON.parse(String(raw));
    } catch (e) {
        console.error('token_burn_analyst: dossier is not parsable JSON — no comment targets');
        return empty;
    }
    if (!parsed || typeof parsed !== 'object') return empty;
    var containment = (parsed.containment && typeof parsed.containment === 'object') ? parsed.containment : {};
    var filed = Object.prototype.toString.call(containment.filedIssues) === '[object Array]'
        ? containment.filedIssues : [];
    var keys = Object.prototype.toString.call(parsed.strikeFamily) === '[object Array]' ? []
        : (parsed.strikeFamily && parsed.strikeFamily.keys &&
            Object.prototype.toString.call(parsed.strikeFamily.keys) === '[object Array]')
            ? parsed.strikeFamily.keys : [];
    return {
        filedIssues: filed,
        agentSkipOnAnchor: (containment.agentSkipOnAnchor && typeof containment.agentSkipOnAnchor === 'object')
            ? containment.agentSkipOnAnchor : {},
        anchorPr: (containment.anchorPr && typeof containment.anchorPr === 'object') ? containment.anchorPr : {},
        keys: keys
    };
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

/**
 * Suppression anchors for an active-burn verdict: every anchor named in
 * stopActions ('gh-999 — agent:skip on anchor #999'); when stopActions name
 * none, fall back to the family's own key anchors (an uncontained family
 * needs its stamps regardless of phrasing). Capped at MAX_ANCHORS.
 */
function anchorNumbersFor(verdict, context) {
    var numbers = [];
    function push(number) {
        if (number === null || number === undefined) return;
        if (isNaN(number) || numbers.indexOf(number) !== -1) return;
        if (numbers.length >= MAX_ANCHORS) return;
        numbers.push(number);
    }
    for (var a = 0; a < verdict.stopActions.length; a++) {
        push(anchorNumberFromAction(verdict.stopActions[a]));
    }
    if (numbers.length === 0) {
        var keySources = (context && context.keys ? context.keys : []).slice(0);
        for (var s = 0; s < verdict.shapes.length; s++) {
            var keys = verdict.shapes[s].keys;
            for (var k = 0; k < keys.length; k++) {
                if (keySources.indexOf(keys[k]) === -1) keySources.push(keys[k]);
            }
        }
        for (var i = 0; i < keySources.length; i++) push(anchorNumberFromKey(keySources[i]));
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

/** Comment body: dedup marker + verdict header + shapes + the full report. */
function buildCommentBody(verdict, responseText) {
    var lines = [];
    lines.push(MARKER_PREFIX + verdictHash(JSON.stringify(verdict)) + MARKER_SUFFIX);
    lines.push('## Token-burn analyst verdict: `' + verdict.verdict + '`');
    lines.push('');
    if (verdict.summary) {
        lines.push(verdict.summary);
        lines.push('');
    }
    for (var s = 0; s < verdict.shapes.length; s++) {
        var shape = verdict.shapes[s];
        lines.push('- **' + (shape.shape || 'unshaped') + '** (' + shape.cause + '): ' +
            shape.keys.join(', ') + (shape.evidence ? ' — ' + shape.evidence : ''));
    }
    if (verdict.shapes.length > 0) lines.push('');
    if (verdict.verdict === 'clean') {
        lines.push('_Noise verdict — closing rationale for the humans. This issue is NOT closed by the analyst; humans close._');
        lines.push('');
    }
    if (verdict.verdict === 'contained') {
        lines.push('_The machinery already tripped; this report routes the triage (repair vs escalation vs close)._');
        lines.push('');
    }
    var report = reportBelowVerdict(responseText);
    if (report) {
        lines.push('---');
        lines.push('');
        lines.push(report);
        lines.push('');
    }
    lines.push('---');
    lines.push('<sub>Posted by the token_burn_analyst agent leg. The analyst never assigns and never closes.</sub>');
    return lines.join('\n');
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
        var list = [];
        if (Object.prototype.toString.call(res) === '[object Array]') {
            list = res;
        } else if (res && typeof res === 'object') {
            list = mcpCommentList(res);
        }
        for (var i = 0; i < list.length; i++) {
            var comment = list[i] || {};
            var text = String(comment.body || comment.text || '');
            if (text.indexOf(marker) !== -1) return true;
        }
        return false;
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
    if (verdict) {
        result.summary = verdict.summary;
        result.spend = verdict.spend;
    }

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

    // LOUD guard: the arming route (contained + tracked-file) with no
    // machineAuthor would strand a repairable family — fail BEFORE any call.
    var machineAuthor = resolveMachineAuthor(params, custom);
    if (arming) {
        result.machineAuthor = machineAuthor;
        if (machineAuthor === '') {
            result.success = false;
            result.machineAuthorMissing = true;
            result.error = 'arming route (contained + tracked-file) requires customParams.machineAuthor — assignment is the repair-leg arming act; refusing a silent unarmable route';
            console.error('token_burn_analyst: ' + result.error);
            writeResult();
            throw new Error('token_burn_analyst: ' + result.error);
        }
    }

    if (verdictClass === 'active-burn') {
        var anchors = anchorNumbersFor(verdict, context);
        result.stopAnchors = anchors;
        for (var a = 0; a < anchors.length; a++) {
            labelAnchorWithSkip(ownerRepo, anchors[a], result);
        }
    }

    var targets = filedIssueNumbers(context);
    if (targets.length === 0) {
        result.reportEmbedded = true;
        console.log('token_burn_analyst: no filed issue in the dossier — report kept in the result record');
    }
    var body = buildCommentBody(verdict, responseText);
    for (var t = 0; t < targets.length; t++) {
        var number = targets[t];
        var marker = MARKER_PREFIX + verdictHash(JSON.stringify(verdict)) + MARKER_SUFFIX;
        if (commentAlreadyPosted(ownerRepo, number, marker)) {
            result.commentSkippedDuplicates.push(number);
            continue;
        }
        var args = {};
        if (ownerRepo.owner) args.owner = ownerRepo.owner;
        if (ownerRepo.repo) args.repo = ownerRepo.repo;
        args.pullRequestId = String(number);
        args.body = body;
        var posted = postIssueComment(args);
        if (posted.via === null) {
            result.commentErrors.push('#' + number + ': ' + posted.error);
            console.error('token_burn_analyst: all comment candidates failed for #' + number + ' (' + posted.error + ')');
        } else {
            result.commentsPosted.push(number);
            result.commentVia = posted.via;
            console.log('token_burn_analyst: report commented onto #' + number + ' (verdict ' + verdictClass + ', via ' + posted.via + ')');
        }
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
        reportBelowVerdict: reportBelowVerdict,
        ANALYST_RESULT_TARGET: ANALYST_RESULT_TARGET,
        ANALYST_CONTEXT_TARGET: ANALYST_CONTEXT_TARGET,
        SKIP_LABEL: SKIP_LABEL,
        VERDICT_CLASSES: VERDICT_CLASSES,
        ARMING_CAUSE: ARMING_CAUSE
    };
}
