/**
 * CI Analyst — postJSAction: parse the verdict, create ONE GitHub issue.
 *
 * Runs AFTER the CLI agent. The agent wrote outputs/response.md whose FIRST
 * line is the strict verdict JSON (self-heal state machine v2.3):
 *   {"verdict": "repo-fixable"|"needs-human"|"noise", "classification": "<tag>",
 *    "reason": "...", "summary": "...", "suspected_cause": "..."}
 * Legacy verdicts are still accepted: the boolean "adequate" line (v0.0.1)
 * maps true -> "repo-fixable", false -> "noise"; the string verdict
 * "adequate" (v0.0.1..0.0.4) maps to "repo-fixable".
 *
 * Routing (v2.4): repo-fixable -> dedupe-search, create ONE issue
 * "[ci-heal] <wfs>: failing" (ci-heal + wf:<name> + agent:dev labels) and
 * ASSIGN machineAuthor — assignment IS the dev-leg arming act. An empty
 * machineAuthor or a failed assignment is a LOUD business failure (result
 * record + throw) — a silent unassigned issue would stall the loop.
 * needs-human -> ONE issue "[ci-heal] <wfs>: failing (needs-human)", NO
 * assignment, labels ci-heal + wf:<name> + needs-human + agent:skip;
 * machineAuthor NOT required. noise -> zero GitHub calls. dryRun -> no
 * mutation (verdict recorded only).
 *
 * NO reopen of previous issues, ever: follow-ups are NEW issues that
 * reference the predecessor in the body ("Follows up #N (closed at
 * <short sha>)" from the context's optional previousIncidents array) —
 * no reopen/update-issue API is ever called. Every outcome is recorded to
 * outputs/ci_analyst_result.json; an issue-creation failure throws (uncaught
 * => the run fails loudly), a missing/unparsable verdict is recorded and
 * returns true. GitHub owner/repo comes from customParams.targetRepository
 * ("owner/repo" string or an object carrying repository/full_name); when
 * absent the calls go unbound and the runtime's configured repo applies.
 *
 * GraalJS-compatible: var declarations, plain functions, no arrow functions,
 * no template literals, no Node APIs.
 */

var CI_RESULT_TARGET = 'outputs/ci_analyst_result.json';
var CI_HEAL_LABEL = 'ci-heal';
var DEV_LABEL = 'agent:dev';
var NEEDS_HUMAN_LABEL = 'needs-human';
var SKIP_LABEL = 'agent:skip';
var VERDICT_CLASSES = ['repo-fixable', 'needs-human', 'noise'];
var VERDICT_LEGACY_ALIASES = { 'adequate': 'repo-fixable' }; // v0.0.1..0.0.4 string verdict
var VERDICT_KEYS = ['verdict', 'classification', 'reason', 'summary', 'suspected_cause', 'suggestedFix', 'adequate'];

// ── customParams / response resolution (postBugCreation.js pattern) ──────────

function resolveCustomParams(params) {
    if (params && params.jobParams && params.jobParams.customParams) return params.jobParams.customParams;
    if (params && params.customParams) return params.customParams;
    if (typeof customParams !== 'undefined' && customParams) return customParams;
    return {};
}

function resolveResponseText(params) {
    if (params && params.jobParams && params.jobParams.response) return String(params.jobParams.response);
    if (params && params.response) return String(params.response);
    if (typeof response !== 'undefined' && response) return String(response);
    return '';
}

function normalizeDryRun(value) {
    if (value === true) return true;
    if (value === false || value === null || value === undefined || value === '') return false;
    return String(value).toLowerCase() === 'true';
}

/** "owner/repo" | {repository|repo|full_name:"owner/repo"} | "" -> {owner, repo} (either may stay null). */
function resolveOwnerRepo(targetRepository) {
    /** Pull the "owner/repo" text out of a string or object form. */
    function repoTextFrom(targetRepository) {
        var raw = targetRepository;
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

// ── verdict parsing ──────────────────────────────────────────────────────────

/** Route a parsed verdict object to its class; null when it matches no contract. */
function resolveVerdictClass(parsed) {
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.verdict === 'string') {
        if (VERDICT_CLASSES.indexOf(parsed.verdict) !== -1) return parsed.verdict;
        if (VERDICT_LEGACY_ALIASES[parsed.verdict]) return VERDICT_LEGACY_ALIASES[parsed.verdict];
    }
    if (typeof parsed.adequate === 'boolean') return parsed.adequate ? 'repo-fixable' : 'noise'; // legacy v0.0.1 boolean
    return null;
}

/** First single-line strict JSON object in the response that carries a verdict class. */
function parseVerdict(responseText) {
    /** Cheap shape filter before JSON.parse: '{'-wrapped line mentioning a verdict key. */
    function looksLikeVerdictLine(line) {
        if (line.length < 2 || line.charAt(0) !== '{' || line.charAt(line.length - 1) !== '}') return false;
        return line.indexOf('"verdict"') !== -1 || line.indexOf('"adequate"') !== -1 || line.indexOf('"repo-fixable"') !== -1;
    }
    /** Build the verdict object from a parsed strict-JSON line (null if it carries no verdict class). */
    function verdictFromParsed(parsed, lineNumber) {
        function copyVerdictKeys(verdict, parsed) {
            for (var k = 0; k < VERDICT_KEYS.length; k++) {
                var key = VERDICT_KEYS[k];
                if (key !== 'verdict' && key !== 'adequate' && key !== 'classification' && // 'adequate' = legacy key, still copied
                    typeof parsed[key] === 'string') verdict[key] = parsed[key];
            }
        }
        /** Numeric linksIssue (>0) lands on the verdict; absent/junk stays off. */
        function attachLinkedIssue(verdict, parsed) {
            var linked = parsed.linksIssue !== undefined && parsed.linksIssue !== null ? parseInt(parsed.linksIssue, 10) : NaN;
            if (!isNaN(linked) && linked > 0) verdict.linksIssue = linked;
        }
        var verdictClass = resolveVerdictClass(parsed);
        if (verdictClass === null) return null;
        var verdict = {
            verdict: verdictClass,
            classification: (typeof parsed.classification === 'string') ? parsed.classification : '',
            repoFixable: verdictClass === 'repo-fixable',
            line: lineNumber
        };
        copyVerdictKeys(verdict, parsed);
        attachLinkedIssue(verdict, parsed);
        return verdict;
    }
    if (!responseText) return null;
    var lines = String(responseText).split('\n');
    for (var i = 0; i < lines.length; i++) {
        var line = lines[i].trim();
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

/** Build the verdict object from a parsed strict-JSON line (null if it carries no verdict class). */

// ── context file (workflow names + log tails for the issue body) ─────────────

/** Parse the staged CI context JSON (best effort — a broken context still allows the issue). */
function parseContext(contextPath) {
    /** Cross-realm-safe array check for context fields. */
    function isArrayField(value) {
        return Object.prototype.toString.call(value) === '[object Array]';
    }
    /** Trimmed workflow names out of the monitoredWorkflows field. */
    function parseWorkflowsField(parsed) {
        var workflows = [];
        if (!isArrayField(parsed.monitoredWorkflows)) return workflows;
        for (var i = 0; i < parsed.monitoredWorkflows.length; i++) {
            var name = String(parsed.monitoredWorkflows[i] || '').trim();
            if (name) workflows.push(name);
        }
        return workflows;
    }
    /** Normalized failure runs + the first non-empty sha seen (newest). */
    function parseRunsField(parsed) {
        /** One run record with trimmed string fields. */
        function normalizedRun(run) {
            return {
                workflow: String(run.workflow || '').trim(),
                url: String(run.url || '').trim(),
                sha: String(run.sha || '').trim(),
                logTail: String(run.logTail || '')
            };
        }
        /** Push the run onto failingRuns when its conclusion reads 'failure'. */
        function pushIfFailing(failingRuns, run) {
            var conclusion = String(run.conclusion || '').toLowerCase();
            if (conclusion === 'failure') failingRuns.push(normalizedRun(run));
        }
        var failingRuns = [];
        var newestSha = null;
        if (!isArrayField(parsed.runs)) return { failingRuns: failingRuns, newestSha: newestSha };
        for (var j = 0; j < parsed.runs.length; j++) {
            var run = parsed.runs[j] || {};
            pushIfFailing(failingRuns, run);
            if (run.sha && !newestSha) newestSha = String(run.sha);
        }
        return { failingRuns: failingRuns, newestSha: newestSha };
    }
    /** Array fields (previousIncidents/openIncidents) pass through VERBATIM —
     * the kicker stages them; the analyst reasons over them. */
    function parseArrayField(parsed, field) {
        return isArrayField(parsed[field]) ? parsed[field] : [];
    }
    var empty = { workflows: [], failingRuns: [], newestSha: null, previousIncidents: [], openIncidents: [] };
    if (!contextPath) return empty;
    var raw;
    try {
        raw = file_read({ path: contextPath });
    } catch (readErr) {
        return empty; // best effort: an unreadable context still allows the issue
    }
    if (!raw) return empty;
    var parsed;
    try {
        parsed = JSON.parse(String(raw));
    } catch (e) {
        return empty;
    }
    if (!parsed || typeof parsed !== 'object') return empty;
    var runs = parseRunsField(parsed);
    return {
        workflows: parseWorkflowsField(parsed),
        failingRuns: runs.failingRuns,
        newestSha: runs.newestSha,
        previousIncidents: parseArrayField(parsed, 'previousIncidents'),
        openIncidents: parseArrayField(parsed, 'openIncidents')
    };
}

// ── issue assembly ───────────────────────────────────────────────────────────

/** Affected workflows: failing runs first, else the monitored set. */
function affectedWorkflows(context, verdict) {
    var names = [];
    var i;
    for (i = 0; i < context.failingRuns.length; i++) {
        var name = context.failingRuns[i].workflow;
        if (name && names.indexOf(name) === -1) names.push(name);
    }
    if (names.length === 0) {
        names = context.workflows.slice(0);
    }
    return names;
}

/** needs-human gets a distinct title suffix so title-dedupe never suppresses a fixable issue behind it. */
function buildIssueTitle(workflowNames, verdictClass) {
    var prefix = (!workflowNames || workflowNames.length === 0) ? 'ci' : workflowNames.join(',');
    if (verdictClass === 'needs-human') return '[ci-heal] ' + prefix + ': failing (needs-human)';
    return '[ci-heal] ' + prefix + ': failing';
}

function truncate(text, max) {
    var value = String(text || '');
    if (value.length <= max) return value;
    return value.slice(0, max) + '\n... (truncated)';
}

function shortSha(commit) {
    var value = String(commit || '').trim();
    return value.length > 7 ? value.slice(0, 7) : value;
}

/** staged-context array wins, else the customParams value (array or JSON string); junk -> []. */
function resolveIncidentArray(contextValue, raw) {
    if (contextValue && contextValue.length > 0) return contextValue;
    if (!raw) return [];
    if (typeof raw === 'string') {
        try { raw = JSON.parse(raw); } catch (e) { return []; }
    }
    if (Object.prototype.toString.call(raw) === '[object Array]') return raw;
    return [];
}

/** previousIncidents from the staged context (preferred) or customParams. */
function resolvePreviousIncidents(context, custom) {
    return resolveIncidentArray(context.previousIncidents, custom ? custom.previousIncidents : null);
}

/** openIncidents from the staged context (preferred) or customParams. */
function resolveOpenIncidents(context, custom) {
    return resolveIncidentArray(context.openIncidents, custom ? custom.openIncidents : null);
}

/** True when the linked issue number is among the staged OPEN incidents.
 *  A closed/unknown number falls back to normal filing: a re-broken cause
 *  after the linked fix merged is a NEW incident, not a comment. */
function isOpenIncident(openIncidents, number) {
    if (!openIncidents || number === null || number === undefined) return false;
    for (var i = 0; i < openIncidents.length; i++) {
        var item = openIncidents[i] || {};
        if (parseInt(item.number, 10) === number) return true;
    }
    return false;
}

function buildLinkedComment(verdict, context) {
    /** Failing-run evidence block for the linked comment. */
    function pushLinkedEvidence(lines, context) {
        if (!context.failingRuns || context.failingRuns.length === 0) return;
        lines.push('');
        lines.push('**New evidence — failing runs under this root:**');
        for (var i = 0; i < context.failingRuns.length; i++) {
            var run = context.failingRuns[i];
            var label = run.workflow || 'workflow';
            var sha = run.sha ? ' (sha `' + run.sha + '`)' : '';
            lines.push('- [' + label + '](' + run.url + ')' + sha);
        }
    }
    var lines = [];
    lines.push('## Analyst linkage (same root cause — no new issue filed)');
    lines.push('');
    lines.push(verdict.summary || '(no summary)');
    lines.push('');
    lines.push('**Suspected cause:** ' + (verdict.suspected_cause || '(unknown)'));
    lines.push('');
    lines.push('**Classification:** `' + (verdict.classification || 'unspecified') + '`' +
        (verdict.reason ? ' (`' + verdict.reason + '`)' : ''));
    pushLinkedEvidence(lines, context);
    lines.push('');
    lines.push('The fix continues under this issue; no duplicate was filed (v0.0.3 linkage).');
    return lines.join('\n');
}

function buildFollowUpLines(previousIncidents) {
    /** '- Follows up #N (closed at <sha>)' for one staged incident; '' when unusable. */
    function followUpLine(incident) {
        var item = incident || {};
        var issue = item.issue !== undefined && item.issue !== null ? String(item.issue) : '';
        if (!issue) return '';
        if (issue.charAt(0) !== '#') issue = '#' + issue;
        return '- Follows up ' + issue + ' (closed at ' + shortSha(item.closedByCommit) + ')';
    }
    var lines = [];
    if (!previousIncidents || previousIncidents.length === 0) return lines;
    lines.push('**Follow-ups:**');
    for (var i = 0; i < previousIncidents.length; i++) {
        var line = followUpLine(previousIncidents[i]);
        if (line) lines.push(line);
    }
    return lines;
}

/** Enumerated work list: every live failing run in the analyzed window, with its SHA. */
function buildWorkList(failingRuns) {
    var lines = [];
    if (!failingRuns || failingRuns.length === 0) return lines;
    lines.push('**Work list (live causes in the analyzed run window):**');
    lines.push('');
    for (var i = 0; i < failingRuns.length; i++) {
        var run = failingRuns[i];
        var link = run.url ? '[' + (run.workflow || 'workflow') + ' run](' + run.url + ')' : (run.workflow || 'workflow');
        lines.push((i + 1) + '. ' + link + ' @ `' + (run.sha || 'n/a') + '`');
    }
    return lines;
}

function buildEscalationParagraph(verdict) {
    var lines = [];
    lines.push('**Escalation — needs human:** a machine fix was NOT advisable for this failure' +
        ' (classification `' + (verdict.classification || 'unknown') + '`' +
        (verdict.reason ? ', reason `' + verdict.reason + '`' : '') + '):');
    lines.push('');
    lines.push('workflow-infrastructure, credential/token, or flaky-test causes cannot be' +
        ' closed by a dev-leg pull request — automating them would burn machine cycles' +
        ' without removing the failure. A human must triage this issue and close it' +
        ' manually; there is NO `Closes #N` fix protocol here and no dev leg is assigned.');
    return lines;
}

function buildIssueBody(verdict, context, targetRepository, previousIncidents) {
    /** Header: title, summary, suspected cause, optional Most likely fix. */
    function pushVerdictHeader(lines, verdict, verdictClass) {
        lines.push('## CI failure analysis (automated)');
        lines.push('');
        lines.push(verdict.summary || '(no summary)');
        lines.push('');
        lines.push('**Suspected cause:** ' + (verdict.suspected_cause || '(unknown)'));
        lines.push('');
        if (verdict.suggestedFix) lines.push('**Most likely fix** (reasoned from this window\'s evidence — verify against the code before executing): ' + verdict.suggestedFix);
        if (verdict.suggestedFix) lines.push('');
        lines.push('**Classification:** `' + (verdict.classification || 'unspecified') + '` — verdict **' + verdictClass + '**' +
            (verdict.reason ? ' (`' + verdict.reason + '`)' : ''));
        lines.push('');
    }
    /** Bulleted failing-run list + the enumerated work list. */
    function pushFailingRunsSection(lines, context) {
        if (context.failingRuns.length === 0) return;
        lines.push('**Failing runs:**');
        for (var i = 0; i < context.failingRuns.length; i++) {
            var run = context.failingRuns[i];
            var label = run.workflow || 'workflow';
            var sha = run.sha ? ' (sha `' + run.sha + '`)' : '';
            lines.push('- [' + label + '](' + run.url + ')' + sha);
        }
        lines.push('');
        var workList = buildWorkList(context.failingRuns);
        for (var w = 0; w < workList.length; w++) lines.push(workList[w]); // mutate the caller's array — concat would rebind the local
        lines.push('');
    }
    /** Collapsed per-run log excerpts. */
    function pushLogExcerpt(lines, context) {
        lines.push('<details><summary>Log excerpt (failed jobs)</summary>');
        lines.push('');
        for (var j = 0; j < context.failingRuns.length; j++) {
            var failing = context.failingRuns[j];
            if (!failing.logTail) continue;
            lines.push('**' + (failing.workflow || 'workflow') + '** — `' + (failing.sha || 'n/a') + '`:');
            lines.push('');
            lines.push('```text');
            lines.push(truncate(failing.logTail, 2000));
            lines.push('```');
            lines.push('');
        }
        lines.push('</details>');
        lines.push('');
    }
    var verdictClass = verdict.verdict || (verdict.repoFixable ? 'repo-fixable' : 'noise');
    var lines = [];
    pushVerdictHeader(lines, verdict, verdictClass);
    if (verdictClass === 'needs-human') {
        lines = lines.concat(buildEscalationParagraph(verdict));
        lines.push('');
    }
    pushFailingRunsSection(lines, context);
    var followUps = buildFollowUpLines(previousIncidents);
    if (followUps.length > 0) {
        lines = lines.concat(followUps);
        lines.push('');
    }
    if (targetRepository) lines.push('**Repository:** ' + targetRepository);
    lines.push('');
    pushLogExcerpt(lines, context);
    if (verdictClass === 'repo-fixable') {
        lines.push('**Fix protocol:** the PR that fixes this issue MUST close it natively — include' +
            ' `Closes #<this issue number>` in the PR description. The native close records the' +
            ' closure commit, which is the state anchor the CI kicker uses to treat older failing' +
            ' runs as that incident\'s history.');
        lines.push('');
    }
    lines.push('---');
    lines.push('<sub>Filed by the ci_analyst agent leg. Do not edit the title/labels.</sub>');
    return lines.join('\n');
}

/** repo-fixable -> [ci-heal, agent:dev, wf:*]; needs-human -> [ci-heal, needs-human, agent:skip, wf:*]. */
function buildLabels(workflowNames, verdictClass) {
    var labels = [CI_HEAL_LABEL];
    if (verdictClass === 'needs-human') {
        labels.push(NEEDS_HUMAN_LABEL, SKIP_LABEL);
    } else {
        labels.push(DEV_LABEL);
    }
    for (var i = 0; i < workflowNames.length; i++) {
        var wfLabel = 'wf:' + workflowNames[i];
        if (labels.indexOf(wfLabel) === -1) labels.push(wfLabel);
    }
    return labels;
}

function issueNumberOf(created) {
    /** Numeric tail of an '#N'-style issue key (null otherwise). */
    function numberFromKey(key) {
        if (!key) return null;
        var hash = String(key).indexOf('#');
        if (hash === -1) return null;
        var tail = String(key).slice(hash + 1);
        return /^\d+$/.test(tail) ? parseInt(tail, 10) : null;
    }
    if (!created) return null;
    if (typeof created.number === 'number' || typeof created.number === 'string') return created.number;
    if (typeof created.id === 'number' || typeof created.id === 'string') return created.id;
    return numberFromKey(created.key);
}

function issueUrlOf(created) {
    if (!created) return null;
    if (created.html_url) return created.html_url;
    if (created.url) return created.url;
    return null;
}

// ── GitHub calls (unbound owner/repo = runtime-configured repo) ──────────────

function githubIssueArgs(ownerRepo, number) {
    var args = {};
    if (ownerRepo.owner) args.owner = ownerRepo.owner;
    if (ownerRepo.repo) args.repo = ownerRepo.repo;
    if (number !== null && number !== undefined) args.number = number;
    return args;
}

function findOpenDuplicate(ownerRepo, title) {
    /** Build the dedupe search args (label + exact title, scoped to owner/repo). */
    function dedupeSearchArgs(ownerRepo, title) {
        var args = { query: 'is:open is:issue label:' + CI_HEAL_LABEL + ' in:title "' + title + '"' };
        if (ownerRepo.owner) args.workspace = ownerRepo.owner;
        if (ownerRepo.repo) args.repository = ownerRepo.repo;
        return args;
    }
    /** Normalized search result items (object or bare array). */
    function searchItems(page) {
        if (page && page.items) return page.items;
        if (Object.prototype.toString.call(page) === '[object Array]') return page;
        return [];
    }
    /** The open issue whose title matches exactly (null otherwise). */
    function firstTitleMatch(items, title) {
        for (var i = 0; i < items.length; i++) {
            var item = items[i] || {};
            if (String(item.title || '') === title) return item;
        }
        return null;
    }
    if (typeof github_search_issues !== 'function') return null;
    try {
        return firstTitleMatch(searchItems(github_search_issues(dedupeSearchArgs(ownerRepo, title))), title);
    } catch (e) {
        console.error('ci_analyst: dedupe search failed — proceeding to create (' + e + ')');
        return null;
    }
}

// ── action helpers (extracted to keep control-flow nesting <= 5) ─────────────

/** Try the runtime's comment globals in order; returns {via, error} — exactly one is set. */
function postIssueComment(args, candidates) {
    var lastError = null;
    for (var cand = 0; cand < candidates.length; cand++) {
        var name = candidates[cand][0];
        var fn = candidates[cand][1];
        try {
            fn(args);
            return { via: name, error: null };
        } catch (candErr) {
            lastError = name + ': ' + candErr;
            console.error('ci_analyst: comment via ' + name + ' failed (' + candErr + ') — trying next candidate');
        }
    }
    return { via: null, error: lastError };
}

/** Extend the linked issue's lane coverage (wf:* labels only). Non-fatal on
 * failure: the next kick re-detects the lane and re-links, retrying the label. */
function addWorkflowLabels(ownerRepo, issueNumber, workflowNames, result) {
    var wfLabels = [];
    for (var wli = 0; wli < workflowNames.length; wli++) {
        var wfLabel = 'wf:' + workflowNames[wli];
        if (wfLabels.indexOf(wfLabel) === -1) wfLabels.push(wfLabel);
    }
    if (wfLabels.length === 0 || typeof github_add_labels !== 'function') return;
    try {
        var linkLabelArgs = githubIssueArgs(ownerRepo, issueNumber);
        linkLabelArgs.labels = wfLabels;
        github_add_labels(linkLabelArgs);
        result.linkLabels = wfLabels;
    } catch (linkLabelErr) {
        result.linkLabelError = String(linkLabelErr);
        console.error('ci_analyst: wf labels on #' + issueNumber + ' failed (' + linkLabelErr + ') — next kick will retry');
    }
}

/** v0.0.3 linkage: same root cause as an OPEN incident -> comment on that issue
 * instead of filing a duplicate; the linked issue keeps owning the fix (no
 * assignment changes). A failed comment is recorded but NOT fatal — the next
 * kick re-detects the lane and re-links. Returns true when linked (caller stops filing). */
function linkToOpenIncident(verdict, context, custom, ownerRepo, workflowNames, result) {
    var openIncidents = resolveOpenIncidents(context, custom);
    var linkedNumber = verdict.linksIssue;
    if (!isOpenIncident(openIncidents, linkedNumber)) {
        console.log('ci_analyst: linksIssue #' + linkedNumber + ' is not among open incidents — filing normally (re-broken after fix)');
        return false;
    }
    // github_create_comment targets issues via pullRequestId (issues are PRs
    // upstream). Tool names differ across dmtools builds and a typeof-check
    // cannot be trusted (proxied globals report 'function' for unknown names)
    // — so candidates are TRIED IN ORDER; a failed call falls to the next name.
    var commentArgs = githubIssueArgs(ownerRepo, null);
    commentArgs.pullRequestId = String(linkedNumber);
    commentArgs.body = buildLinkedComment(verdict, context);
    var commentCandidates = [];
    if (typeof github_create_comment === 'function') commentCandidates.push(['github_create_comment', github_create_comment]);
    if (typeof github_add_issue_comment === 'function') commentCandidates.push(['github_add_issue_comment', github_add_issue_comment]);
    if (typeof github_add_pr_comment === 'function') commentCandidates.push(['github_add_pr_comment', github_add_pr_comment]);
    var posted = postIssueComment(commentArgs, commentCandidates);
    if (posted.via === null) {
        // Every candidate failed: record loudly and fall through to normal
        // filing — the duplicate beats a silent loss of the evidence.
        result.linkError = posted.error;
        console.error('ci_analyst: all comment candidates failed (' + posted.error + ') — filing normally');
        return false;
    }
    result.linkedIssue = linkedNumber;
    result.linked = true;
    result.linkedVia = posted.via;
    addWorkflowLabels(ownerRepo, linkedNumber, workflowNames, result);
    console.log('ci_analyst: linked to open issue #' + linkedNumber + ' (same root cause, via ' + posted.via + ') — no new issue filed');
    return true;
}

/** File the heal work item (duplicate/dry-run guards already passed).
 * Returns true; throws loudly when creation/assignment breaks the contract. */
function fileHealIssue(verdict, verdictClass, context, custom, ownerRepo, workflowNames, previousIncidents, machineAuthor, result, writeResult) {
    /** Label the created issue (non-fatal: the issue exists, the error is recorded). */
    function addLabelsSafely(ownerRepo, issueNumber, labels, result) {
        if (typeof github_add_labels !== 'function') {
            result.labelError = 'github_add_labels unavailable — issue created without labels';
            console.error('ci_analyst: ' + result.labelError);
            return;
        }
        try {
            var labelArgs = githubIssueArgs(ownerRepo, issueNumber);
            labelArgs.labels = labels;
            github_add_labels(labelArgs);
            result.labels = labels;
        } catch (labelError) {
            console.error('ci_analyst: github_add_labels failed (' + labelError + ')');
            result.labelError = String(labelError);
        }
    }
    /** Assign the created issue to machineAuthor (the arming act); null = failed/unavailable. */
    function assignIssueSafely(ownerRepo, issueNumber, machineAuthor, result) {
        if (typeof github_assign_issue !== 'function') {
            result.assignError = 'github_assign_issue unavailable — the issue stays unarmed';
            console.error('ci_analyst: ' + result.assignError);
            return null;
        }
        try {
            var assignArgs = githubIssueArgs(ownerRepo, issueNumber);
            assignArgs.user = machineAuthor;
            github_assign_issue(assignArgs);
            result.assignedTo = machineAuthor;
            return machineAuthor;
        } catch (assignError) {
            result.assignError = String(assignError);
            console.error('ci_analyst: github_assign_issue failed (' + assignError + ') — the issue stays unarmed');
            return null;
        }
    }
    /** Duplicate guard: an open ci-heal issue with the same title wins — record and skip creation. */
    function skipAsDuplicate(duplicate, result) {
        result.duplicate = true;
        result.issueUrl = issueUrlOf(duplicate);
        console.log('ci_analyst: open ci-heal issue already exists for this title — not creating a second one' +
            (result.issueUrl ? ' (' + result.issueUrl + ')' : ''));
        return true;
    }
    /** Creation bookkeeping; a numberless create is a LOUD contract break. */
    function recordCreated(created, title, verdictClass, result) {
        var number = issueNumberOf(created);
        if (number === null || number === undefined) {
            throw new Error('ci_analyst: github_create_issue returned no issue number for "' + title + '"');
        }
        result.issueCreated = true;
        result.issueNumber = number;
        result.issueUrl = issueUrlOf(created);
        if (verdictClass === 'needs-human') result.needsHuman = true;
        console.log('ci_analyst: created issue #' + number + ' (verdict ' + verdictClass + ')' +
            (result.issueUrl ? ' ' + result.issueUrl : ''));
        return number;
    }
    var title = buildIssueTitle(workflowNames, verdictClass);
    var duplicate = findOpenDuplicate(ownerRepo, title);
    if (duplicate) return skipAsDuplicate(duplicate, result);

    var createArgs = githubIssueArgs(ownerRepo, null);
    createArgs.title = title;
    createArgs.body = buildIssueBody(verdict, context, custom.targetRepository ? String(custom.targetRepository) : '', previousIncidents);
    var number = recordCreated(github_create_issue(createArgs), title, verdictClass, result);

    addLabelsSafely(ownerRepo, number, buildLabels(workflowNames, verdictClass), result);

    if (verdictClass === 'repo-fixable') {
        // Assignment IS the dev-leg arming act — failure leaves the silent stall.
        var assignedTo = assignIssueSafely(ownerRepo, number, machineAuthor, result);
        if (assignedTo === null) {
            result.success = false;
            writeResult();
            throw new Error('ci_analyst: github_assign_issue failed for #' + number + ' (' + result.assignError + ')');
        }
    }
    return true;
}


// ── action ───────────────────────────────────────────────────────────────────

function action(params) {
    /** The per-run result record (written to outputs/ci_analyst_result.json). */
    function initResult(verdict, verdictClass, dryRun) {
        var result = {
            dryRun: dryRun,
            verdictParsed: verdict !== null,
            verdict: verdictClass,
            repoFixable: verdict ? verdict.repoFixable : null,
            issueCreated: false,
            duplicate: false
        };
        if (verdict) {
            if (verdict.classification) result.classification = verdict.classification;
            result.summary = verdict.summary;
        }
        return result;
    }
    /** Verdict-less / noise / dryRun runs stop before any GitHub call (true = stop). */
    function earlyRoutingExit(verdict, verdictClass, dryRun, result, writeResult) {
        if (!verdict) {
            console.error('ci_analyst: no strict verdict JSON line found in outputs/response.md — skipping issue creation');
            result.error = 'no verdict JSON line in response';
            writeResult();
            return true;
        }
        if (verdictClass === 'noise') {
            console.log('ci_analyst: verdict = noise — no issue created');
            writeResult();
            return true;
        }
        if (dryRun) {
            console.log('ci_analyst: dryRun=true — verdict recorded, NO issue created');
            writeResult();
            return true;
        }
        return false;
    }
    var custom = resolveCustomParams(params);
    var responseText = resolveResponseText(params);
    var dryRun = normalizeDryRun(custom.dryRun);
    var ownerRepo = resolveOwnerRepo(custom.targetRepository);
    var contextPath = custom.contextPath ? String(custom.contextPath) : 'input/ci_analyst_context.md';

    var verdict = parseVerdict(responseText);
    var context = parseContext(contextPath);
    var previousIncidents = resolvePreviousIncidents(context, custom);
    var workflowNames = affectedWorkflows(context, verdict);
    var verdictClass = verdict ? verdict.verdict : null;
    var result = initResult(verdict, verdictClass, dryRun);

    function writeResult() {
        file_write({ path: CI_RESULT_TARGET, content: JSON.stringify(result, null, 2) + '\n' });
    }

    if (earlyRoutingExit(verdict, verdictClass, dryRun, result, writeResult)) return true;

    // v0.0.3 linkage: an OPEN incident with the same root cause absorbs the report (see linkToOpenIncident).
    if (verdict.linksIssue !== undefined &&
        linkToOpenIncident(verdict, context, custom, ownerRepo, workflowNames, result)) {
        writeResult();
        return true;
    }
    // LOUD guard: repo-fixable + no machineAuthor would create an unassigned, never-armed issue.
    var machineAuthor = String(custom.machineAuthor || '').trim();
    if (verdictClass === 'repo-fixable') {
        requireMachineAuthor(machineAuthor, result, writeResult);
    }

    fileHealIssue(verdict, verdictClass, context, custom, ownerRepo, workflowNames, previousIncidents, machineAuthor, result, writeResult);
    // needs-human: deliberately NO assignment (agent:skip guards a manual one).

    writeResult();
    return true;
}

/** LOUD guard: repo-fixable + no machineAuthor = an unassigned issue nothing
 * will ever arm on. Throws BEFORE any tracker call. */
function requireMachineAuthor(machineAuthor, result, writeResult) {
    if (machineAuthor !== '') return;
    result.success = false;
    result.machineAuthorMissing = true;
    result.error = 'repo-fixable verdict requires customParams.machineAuthor — assignment is the dev-leg arming act; refusing to create a silent unassigned issue';
    console.error('ci_analyst: ' + result.error);
    writeResult();
    throw new Error('ci_analyst: ' + result.error);
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        action: action,
        parseVerdict: parseVerdict,
        resolveVerdictClass: resolveVerdictClass,
        normalizeDryRun: normalizeDryRun,
        resolveOwnerRepo: resolveOwnerRepo,
        resolveCustomParams: resolveCustomParams,
        resolveResponseText: resolveResponseText,
        parseContext: parseContext,
        affectedWorkflows: affectedWorkflows,
        buildIssueTitle: buildIssueTitle,
        buildIssueBody: buildIssueBody,
        buildWorkList: buildWorkList,
        buildFollowUpLines: buildFollowUpLines,
        buildLabels: buildLabels,
        resolvePreviousIncidents: resolvePreviousIncidents,
        resolveOpenIncidents: resolveOpenIncidents,
        isOpenIncident: isOpenIncident,
        buildLinkedComment: buildLinkedComment,
        shortSha: shortSha,
        issueNumberOf: issueNumberOf,
        issueUrlOf: issueUrlOf,
        truncate: truncate,
        CI_RESULT_TARGET: CI_RESULT_TARGET,
        CI_HEAL_LABEL: CI_HEAL_LABEL,
        DEV_LABEL: DEV_LABEL,
        NEEDS_HUMAN_LABEL: NEEDS_HUMAN_LABEL,
        SKIP_LABEL: SKIP_LABEL,
        VERDICT_CLASSES: VERDICT_CLASSES
    };
}
