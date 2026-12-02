/**
 * Token-Burn Analyst — preCliJSAction: stage the strike-family dossier.
 *
 * Runs BEFORE the CLI agent (prompts/token_burn_analyst.md). The canonical
 * workflow job (kit lane contract) calls the pack with
 * `customParams: {tokenBurnAnalyst: {dryRun, defenderVerdictPath}}` and
 * `jobParams: {repo, machineAuthor}`; the defender tick's verdict arrives as
 * the workflow artifact `token-burn-defender-verdict`, checked out to
 * `outputs/token_burn_defender_result.json`:
 *
 *   customParams.tokenBurnAnalyst: {                       (the knob block —
 *     enabled:            false -> STRUCTURALLY INERT (owner gate: only
 *                         fa / dmtools-agents flip it on); when not true this
 *                         action writes NOTHING and returns { success:false,
 *                         skipped:'disabled' } — the documented engine
 *                         semantics skip the CLI run on a falsy preCliJS
 *                         result (ciAnalystContext precedent), so no CLI leg
 *                         is ever spent on a disabled pack.
 *     dryRun:             true -> staged params flag the post action to
 *                         report only (no GitHub call).
 *     defenderVerdictPath: path to the defender tick's verdict JSON — ALWAYS
 *                         honored (never a hardcoded name); '' falls back to
 *                         the kit's artifact checkout location.
 *     machineAuthor:      login a contained+tracked-file repair leg arms on
 *                         (jobParams.machineAuthor wins when the workflow
 *                         passes it).
 *     targetRepository:   "owner/repo" the strikes belong to
 *                         (jobParams.repo wins when the workflow passes it).
 *   }
 *
 * The dossier mirrors the BEHAVIOR-PROVEN fixture shape (analyst-test s-*
 * inputs, 8/8 runs): input/token_burn_analyst_context.md is JSON with
 * strikeFamily / keyDossier / containment / providerSignals; the resolved
 * launch flags land in input/token_burn_analyst_params.json. The defender
 * verdict ALREADY carries the strikes' runs and token rows — they are
 * re-used verbatim (no listRuns / fetchTokenRows re-fetch); the only live
 * reads are the struck keys' landing evidence + containment state via
 * js/common/tokenBurnIo.js primitives, capped at CAP_KEYS like every
 * defender tick.
 *
 * A missing/unparsable verdict (or a verdict with no strikes) is a business
 * failure: { success:false } skips the CLI run — analyzing nothing would
 * silently produce a bogus verdict (ciAnalystContext parity).
 *
 * GraalJS-compatible: var declarations, plain functions, no arrow functions,
 * no template literals, no Node APIs. Globals: file_read, file_write.
 */

'use strict';

var ANALYST_CONTEXT_TARGET = 'input/token_burn_analyst_context.md';
var ANALYST_PARAMS_TARGET = 'input/token_burn_analyst_params.json';
var DEFAULT_VERDICT_PATH = 'outputs/token_burn_defender_result.json';
// The analyst never widens the defender's frame: struck keys beyond this cap
// are reported as keysOmitted, not probed (defender maxKeysPerTick default).
var CAP_KEYS = 25;
var MAX_EVIDENCE_PER_LIST = 5;

var ciAnalystParams = require('./common/ciAnalystParams.js');
var tokenBurnIo = require('./common/tokenBurnIo.js');

// ── customParams / flag resolution (ciAnalyst parity + kit-lane contract) ────

/** customParams live on jobParams in JSRunner runs and as a top-level global
 *  in CliAgent runs — delegates to the shared module with this realm's global. */
function resolveCustomParams(params) {
    return ciAnalystParams.resolveCustomParams(params, typeof customParams !== 'undefined' ? customParams : undefined);
}

/** The pack's knob block (tokenBurnDefender block parity — the per-agent
 *  patch route and the workflow's canonical call shape both land here). */
function analystBlock(custom) {
    var block = custom && custom.tokenBurnAnalyst;
    return (block && typeof block === 'object') ? block : {};
}

/** dryRun arrives as a boolean or a string flag — delegates to the shared module. */
function normalizeDryRun(value) {
    return ciAnalystParams.normalizeDryRun(value);
}

/** dryRun: the knob block wins, legacy top-level falls back; NOTHING set
 *  defaults to true (the safe direction — report only). */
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

/** The owner gate: the pack is structurally inert unless enabled is exactly
 *  true (boolean or the string flag; knob block wins over legacy top-level).
 *  EVERYTHING else — absent, '', 'false', junk — is disabled: no context, no
 *  dossier, no CLI run, no io anywhere. */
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

/** machineAuthor: the workflow passes it on jobParams; block / legacy
 *  customParams fall back (either may be absent -> ''). */
function resolveMachineAuthor(params, custom) {
    var p = (params && params.jobParams) || params || {};
    if (p.machineAuthor !== undefined && p.machineAuthor !== null && String(p.machineAuthor) !== '') {
        return String(p.machineAuthor).trim();
    }
    var block = analystBlock(custom);
    if (block && block.machineAuthor) return String(block.machineAuthor).trim();
    return custom && custom.machineAuthor ? String(custom.machineAuthor).trim() : '';
}

/** owner/repo for the evidence reads: jobParams.repo ('owner/name', the
 *  workflow contract) wins over the legacy targetRepository customParam;
 *  absent -> unbound reads (tokenBurnIo read bridges fail open) and the
 *  runtime's configured repo applies (ciAnalystPost parity). */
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

/** "owner/repo" | {repository|repo|full_name:"owner/repo"} | "" -> {owner, repo} (ciAnalystPost parity). */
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

// ── verdict read (ciAnalystContext readContextFile parity) ───────────────────

/** The verdict path is ALWAYS honored from the knob block — never hardcoded.
 *  '' falls back to the kit's artifact checkout location. */
function resolveVerdictPath(custom) {
    var block = analystBlock(custom);
    var path = block && block.defenderVerdictPath ? String(block.defenderVerdictPath).trim() : '';
    if (!path && custom && custom.verdictPath) path = String(custom.verdictPath).trim(); // legacy alias
    return path || DEFAULT_VERDICT_PATH;
}

/** Read + parse the defender verdict; {ok, verdict, error} — business failure on any miss. */
function readVerdict(verdictPath, workingDirectory) {
    /** file_read wrapper: null on absence AND on throw (best effort). */
    function tryRead(path) {
        var content;
        try {
            content = file_read({ path: path });
        } catch (readErr) {
            console.error('token_burn_analyst: verdict read failed at "' + path + '" (' + readErr + ')');
            return null;
        }
        if (content === null || content === undefined || String(content).length === 0) return null;
        return String(content);
    }
    var content = tryRead(verdictPath);
    if (content === null && workingDirectory && verdictPath.indexOf('/') !== 0) {
        content = tryRead(workingDirectory + '/' + verdictPath);
    }
    if (content === null) {
        return { ok: false, error: 'verdict file not readable at ' + verdictPath };
    }
    try {
        var parsed = JSON.parse(content);
        if (!parsed || typeof parsed !== 'object' ||
            Object.prototype.toString.call(parsed) === '[object Array]') {
            return { ok: false, error: 'verdict at ' + verdictPath + ' is not a JSON object' };
        }
        return { ok: true, verdict: parsed };
    } catch (parseErr) {
        return { ok: false, error: 'verdict at ' + verdictPath + ' is not parsable JSON (' + parseErr + ')' };
    }
}

// ── io assembly (defender parity: defaultIo + jobParams.ioOverrides seam) ────

function createIo(overrides) {
    var io = tokenBurnIo.defaultIo();
    var over = overrides || {};
    for (var name in over) {
        if (over.hasOwnProperty(name) && typeof over[name] === 'function') io[name] = over[name];
    }
    return io;
}

// ── small normalizers (fixture contract shapes) ──────────────────────────────

/** Label list (strings or {name} objects) -> display names. */
function labelNames(labels) {
    var names = [];
    if (!Array.isArray(labels)) return names;
    for (var i = 0; i < labels.length; i++) {
        var label = labels[i];
        var name = (label && typeof label === 'object') ? (label.name || label.Name) : label;
        name = name ? String(name).trim() : '';
        if (name && names.indexOf(name) === -1) names.push(name);
    }
    return names;
}

/** 'gh-154' / 'pr-45' -> 154 (tokenBurnReaction.anchorNumberFromKey parity); null otherwise. */
function anchorNumberFromKey(key) {
    var m = /^(?:gh|pr)-(\d+)$/.exec(String(key || ''));
    return m ? parseInt(m[1], 10) : null;
}

function keyKind(key) {
    return String(key || '').indexOf('pr-') === 0 ? 'pr' : 'issue';
}

/** Verdict strike runs -> fixture concludedRuns shape (leg inferred from the strike). */
function normalizeRun(run, legType) {
    var r = run || {};
    return {
        runId: r.runId !== undefined && r.runId !== null ? r.runId : null,
        url: String(r.url || ''),
        conclusion: String(r.conclusion || ''),
        startedAt: r.startedAt || null,
        endedAt: r.endedAt || null,
        durationMinutes: r.durationMinutes !== undefined ? r.durationMinutes : null,
        leg: String(legType || r.leg || '')
    };
}

/** Verdict strike row -> fixture tokenRow shape: request counts + source only
 *  (the proven dossier carries NO token amounts — the analyst's tokens:null
 *  honesty is a behavior-test finding, keep it). */
function normalizeTokenRow(row, key) {
    var r = row || {};
    return {
        key: String(r.key || key || ''),
        leg: String(r.leg || ''),
        requests: typeof r.requests === 'number' ? r.requests : null,
        source: String(r.source || ''),
        rowAt: r.at || r.rowAt || null,
        runId: r.runId !== undefined && r.runId !== null ? r.runId : null
    };
}

/** Group strikes by key, preserving first-seen order, capped at CAP_KEYS. */
function groupStrikes(strikes) {
    var groups = {};
    var order = [];
    var omitted = [];
    for (var i = 0; i < strikes.length; i++) {
        var strike = strikes[i] || {};
        var key = String(strike.key || '');
        if (!key) continue;
        if (groups[key]) {
            groups[key].push(strike);
            continue;
        }
        if (order.length >= CAP_KEYS) {
            if (omitted.indexOf(key) === -1) omitted.push(key);
            continue;
        }
        groups[key] = [strike];
        order.push(key);
    }
    return { groups: groups, order: order, omitted: omitted };
}

/** Unique legTypes / predicates across the family's strikes. */
function uniqueValues(listOfStrikes, field) {
    var values = [];
    for (var i = 0; i < listOfStrikes.length; i++) {
        var v = String(listOfStrikes[i][field] || '').trim();
        if (v && values.indexOf(v) === -1) values.push(v);
    }
    return values;
}

/** The fuse line the params file carries: 'token-burn strike gh-1/dev/P1 streak 2/2 (tick <at>)'. */
function buildFuse(family, verdict) {
    var first = family.strikeRecords[0] || {};
    var head = family.keys.join('+') + '/' + String(first.legType || '?') + '/' + String(first.predicate || '?');
    var streak = first.streak !== undefined ? ' streak ' + first.streak + '/' + first.threshold : '';
    var tick = verdict && verdict.generatedAt ? ' (tick ' + verdict.generatedAt + ')' : '';
    return 'token-burn strike ' + head + streak + tick;
}

/** Filed/known [token-burn] issues for the family: this tick's verdict records
 *  first, then the open tb:<key> issues the dedup search still finds. */
function collectFiledIssues(verdict, io, cfg, keys) {
    var byNumber = {};
    var order = [];
    var tick = verdict && verdict.generatedAt ? verdict.generatedAt : 'recent tick';
    /** Merge label names an existing record missed (verdict records carry none;
     *  the tb: search hit knows the real label set). */
    function mergeLabels(number, labels) {
        var names = labelNames(labels);
        for (var i = 0; i < names.length; i++) {
            if (byNumber[number].labels.indexOf(names[i]) === -1) byNumber[number].labels.push(names[i]);
        }
    }
    /** One filed-issue record in the fixture shape. */
    function record(number, title, labels, filedBy) {
        if (number === null || number === undefined) return;
        if (byNumber[number] !== undefined) {
            mergeLabels(number, labels);
            return;
        }
        byNumber[number] = {
            number: number,
            title: String(title || ''),
            state: 'open',
            labels: labelNames(labels),
            assignee: null, // the defender never assigns (tokenBurnIo contract)
            filedBy: filedBy
        };
        order.push(number);
    }
    var lists = [verdict.filed, verdict.duplicates];
    for (var l = 0; l < lists.length; l++) {
        var records = Array.isArray(lists[l]) ? lists[l] : [];
        for (var i = 0; i < records.length; i++) {
            var rec = records[i] || {};
            var number = rec.issueNumber !== undefined && rec.issueNumber !== null
                ? rec.issueNumber : rec.existingIssue;
            if (number === undefined || number === null) continue;
            record(number, rec.title, [], 'token-burn defender tick ' + tick);
        }
    }
    if (io && io.searchOpenIssuesByLabel) {
        for (var k = 0; k < keys.length; k++) {
            var open;
            try {
                open = io.searchOpenIssuesByLabel(cfg, 'tb:' + keys[k]) || [];
            } catch (eSearch) {
                console.error('token_burn_analyst: tb: search failed for ' + keys[k] + ' (' + eSearch + ')');
                open = [];
            }
            for (var o = 0; o < open.length; o++) {
                var issue = open[o] || {};
                if (issue.number === undefined || issue.number === null) continue;
                record(issue.number, issue.title, issue.labels, 'open tb:' + keys[k] + ' issue found at dossier build time');
            }
        }
    }
    var filed = [];
    for (var f = 0; f < order.length; f++) filed.push(byNumber[order[f]]);
    return filed;
}

// ── landing artifacts + per-key dossier ──────────────────────────────────────

/** PR view in the landingArtifacts shape ({number, state, mergedAt, headRef, title}). */
function prView(pr) {
    var p = pr || {};
    return {
        number: p.number !== undefined && p.number !== null ? p.number : null,
        state: String(p.state || ''),
        mergedAt: p.mergedAt || null,
        headRef: tokenBurnIo.prHeadRefOf(p),
        title: p.title ? String(p.title) : ''
    };
}

/** Landing artifacts seen for one key (fixture shape; lists capped). */
function landingArtifactsFor(key, number, kind, evidence, prIndex) {
    var artifacts = { prs: [], commitsOnAiBranch: [], labels: [], reviewObjects: [], verdictComments: [], commentsOnAnchor: 0 };
    var devPrs = [];
    if (prIndex) {
        if (kind === 'pr') {
            var anchorPr = prIndex.byNumber[String(number)];
            if (anchorPr) devPrs.push(anchorPr);
        } else {
            devPrs = (prIndex.byHead['ai/gh-' + number] || []).slice(0, MAX_EVIDENCE_PER_LIST);
        }
        for (var p = 0; p < devPrs.length; p++) artifacts.prs.push(prView(devPrs[p]));
    }
    var branch = 'ai/gh-' + number;
    var commits = (evidence && evidence.commits && evidence.commits[branch]) || [];
    for (var c = 0; c < commits.length && c < MAX_EVIDENCE_PER_LIST; c++) {
        artifacts.commitsOnAiBranch.push({
            sha: commits[c].sha || null,
            date: commits[c].date || null,
            message: String(commits[c].message || '').split('\n')[0]
        });
    }
    var labels = (evidence && evidence.labels && evidence.labels[String(number)]) || [];
    artifacts.labels = labelNames(labels);
    var reviewNumbers = kind === 'pr' ? [number] : [];
    for (var r = 0; r < reviewNumbers.length; r++) {
        var reviews = (evidence && evidence.reviews && evidence.reviews[String(reviewNumbers[r])]) || [];
        for (var v = 0; v < reviews.length && v < MAX_EVIDENCE_PER_LIST; v++) {
            artifacts.reviewObjects.push({ state: String((reviews[v] || {}).state || '') });
        }
    }
    var comments = (evidence && evidence.comments && evidence.comments[String(number)]) || [];
    artifacts.commentsOnAnchor = comments.length;
    artifacts.note = artifacts.prs.length === 0 && artifacts.commitsOnAiBranch.length === 0
        ? 'no PR / branch commits seen for this key in the evidence probe'
        : '';
    return artifacts;
}

/** Per-key dossier slice: anchor, concludedRuns, landingArtifacts, spendTotals. */
function keyDossierFor(key, keyStrikes, evidence, prIndex) {
    var number = anchorNumberFromKey(key);
    var kind = keyKind(key);
    var anchorLabels = (evidence && evidence.labels && evidence.labels[String(number)]) || [];
    var anchor = {
        type: kind === 'pr' ? 'pr' : 'issue',
        number: number,
        state: 'unknown',
        labels: labelNames(anchorLabels)
    };
    var anchorPrView = null;
    if (prIndex) {
        var pr = kind === 'pr' ? prIndex.byNumber[String(number)] : (prIndex.byHead['ai/gh-' + number] || [])[0];
        if (pr) {
            anchorPrView = prView(pr);
            anchor.state = anchorPrView.state;
        }
    }
    var runs = [];
    var rows = [];
    var sources = [];
    var requests = 0;
    for (var s = 0; s < keyStrikes.length; s++) {
        var strike = keyStrikes[s] || {};
        var strikeRuns = Array.isArray(strike.runs) ? strike.runs : [];
        for (var i = 0; i < strikeRuns.length; i++) {
            var view = normalizeRun(strikeRuns[i], strike.legType);
            var dup = false;
            for (var d = 0; d < runs.length; d++) {
                if (runs[d].runId !== null && runs[d].runId === view.runId) dup = true;
            }
            if (!dup) runs.push(view);
        }
        var strikeRows = Array.isArray(strike.rows) ? strike.rows : [];
        for (var w = 0; w < strikeRows.length; w++) {
            rows.push(normalizeTokenRow(strikeRows[w], key));
            var row = strikeRows[w] || {};
            if (typeof row.requests === 'number') requests += row.requests;
            var src = String(row.source || '');
            if (sources.indexOf(src) === -1) sources.push(src);
        }
    }
    return {
        anchor: anchor,
        anchorPr: anchorPrView,
        concludedRuns: runs,
        landingArtifacts: landingArtifactsFor(key, number, kind, evidence, prIndex),
        spendTotals: { requests: requests, tokenRows: rows.length, sources: sources },
        tokenRows: rows
    };
}

// ── dossier assembly ─────────────────────────────────────────────────────────

/**
 * Build the analyst dossier from the defender verdict + the struck keys'
 * evidence. The verdict is the ONLY source of strikes/runs/rows (zero
 * re-fetch); tokenBurnIo probes land the containment + landing evidence.
 */
function buildDossier(verdict, cfg, io) {
    var strikes = Array.isArray(verdict.strikes) ? verdict.strikes : [];
    var grouped = groupStrikes(strikes);
    var familyStrikes = [];
    for (var g = 0; g < grouped.order.length; g++) {
        familyStrikes = familyStrikes.concat(grouped.groups[grouped.order[g]]);
    }
    var legTypes = uniqueValues(familyStrikes, 'legType');
    var predicates = uniqueValues(familyStrikes, 'predicate');

    var keyList = [];
    for (var k = 0; k < grouped.order.length; k++) {
        keyList.push({
            key: grouped.order[k],
            number: anchorNumberFromKey(grouped.order[k]),
            kind: keyKind(grouped.order[k])
        });
    }
    // Struck keys only, capped (tokenBurnIo.gatherEvidence caps internally too).
    var evidence = io.gatherEvidence(cfg, keyList);
    var prIndex = io.fetchPrIndex(cfg);

    var strikeRecords = [];
    for (var f = 0; f < familyStrikes.length; f++) {
        var strike = familyStrikes[f] || {};
        var strikeRows = Array.isArray(strike.rows) ? strike.rows : [];
        var tokenRows = [];
        for (var r = 0; r < strikeRows.length; r++) tokenRows.push(normalizeTokenRow(strikeRows[r], strike.key));
        var strikeRuns = Array.isArray(strike.runs) ? strike.runs : [];
        var runs = [];
        for (var u = 0; u < strikeRuns.length; u++) runs.push(normalizeRun(strikeRuns[u], strike.legType));
        strikeRecords.push({
            key: String(strike.key || ''),
            legType: String(strike.legType || ''),
            predicate: String(strike.predicate || ''),
            streak: strike.streak !== undefined ? strike.streak : null,
            threshold: strike.threshold !== undefined ? strike.threshold : null,
            runs: runs,
            tokenRows: tokenRows,
            missingPostconditions: Array.isArray(strike.missingPostconditions) ? strike.missingPostconditions : []
        });
    }

    var keys = grouped.order;
    var filedIssues = collectFiledIssues(verdict, io, cfg, keys);
    var keyDossier = {};
    var anchorLabels = {};
    var agentSkipOnAnchor = {};
    var anchorPr = {};
    for (var d = 0; d < keys.length; d++) {
        var key = keys[d];
        keyDossier[key] = keyDossierFor(key, grouped.groups[key], evidence, prIndex);
        anchorLabels[key] = keyDossier[key].anchor.labels;
        agentSkipOnAnchor[key] = anchorLabels[key].indexOf('agent:skip') !== -1;
        anchorPr[key] = keyDossier[key].anchorPr || {
            state: 'none',
            note: keyKind(key) === 'pr' ? 'no PR record in the index' : 'issue-anchored key (gh-N); no dev PR was ever opened'
        };
        if (anchorPr[key] && anchorPr[key].mergedAt) {
            anchorPr[key].note = 'anchor PR MERGED — landing-history (anchor silence applies)';
        }
    }
    // The verdict's own filing records know the anchor was stamped even when a
    // live label read failed — trust them before reporting an unstamped anchor.
    var filedRecords = Array.isArray(verdict.filed) ? verdict.filed : [];
    for (var fr = 0; fr < filedRecords.length; fr++) {
        var fRec = filedRecords[fr] || {};
        if (fRec.anchorLabeled === true && agentSkipOnAnchor[String(fRec.key)] === false) {
            agentSkipOnAnchor[String(fRec.key)] = true;
            if (anchorLabels[String(fRec.key)].indexOf('agent:skip') === -1) {
                anchorLabels[String(fRec.key)] = anchorLabels[String(fRec.key)].concat(['agent:skip']);
            }
        }
    }

    // Provider signals: the dossier sees token-row sources only (no log access
    // — 429/402 transport signatures are not derivable script-side).
    var observedSources = [];
    for (var s = 0; s < strikeRecords.length; s++) {
        var rows = strikeRecords[s].tokenRows;
        for (var sr = 0; sr < rows.length; sr++) {
            var src = rows[sr].source;
            if (observedSources.indexOf(src) === -1) observedSources.push(src);
        }
    }

    var launchedBy = 'token-burn defender strike, tick ' + (verdict.generatedAt || '(time unavailable)') +
        ' for repository ' + (cfg.repository || '(unknown)') +
        (verdict.dryRun === true ? '; defender tick was DRY RUN (nothing filed by that tick)' : '');

    var dossier = {
        strikeFamily: {
            keys: keys,
            legType: legTypes.length === 1 ? legTypes[0] : legTypes.join(', '),
            legTypes: legTypes,
            predicates: predicates,
            launchedBy: launchedBy,
            strikeRecords: strikeRecords,
            keysOmitted: grouped.omitted
        },
        keyDossier: keyDossier,
        containment: {
            filedIssues: filedIssues,
            anchorLabels: anchorLabels,
            agentSkipOnAnchor: agentSkipOnAnchor,
            anchorPr: anchorPr
        },
        providerSignals: {
            observed: observedSources,
            note: 'token-row sources seen on the family: [' + observedSources.join(', ') + ']; ' +
                '429/402 transport signatures are NOT visible to the dossier — row source is the only provider signal'
        }
    };
    return dossier;
}

// ── staging ──────────────────────────────────────────────────────────────────

function action(params) {
    /** The engine injects the repo root as the top-level `workingDirectory`
     *  global (CliAgent extra globals); a test harness may pass params.workingDirectory. */
    function resolveWorkDir(p) {
        if (p && p.workingDirectory) return String(p.workingDirectory);
        return (typeof workingDirectory !== 'undefined' && workingDirectory) ? String(workingDirectory) : null;
    }
    var workDir = resolveWorkDir(params);
    var custom = resolveCustomParams(params);

    // OWNER GATE — structurally inert unless enabled: zero file writes, and
    // the falsy result makes the engine skip the CLI run entirely.
    if (!resolveEnabled(custom)) {
        console.log('token_burn_analyst: disabled (enabled!=true) — pack inert, no dossier staged, CLI run suppressed');
        return {
            success: false,
            disabled: true,
            skipped: 'disabled',
            error: 'token_burn_analyst: disabled (enabled!=true) — the pack is structurally inert'
        };
    }

    var verdictPath = resolveVerdictPath(custom);
    var read = readVerdict(verdictPath, workDir);
    if (!read.ok) {
        console.error('token_burn_analyst: ' + read.error + ' — the analyst has no strike evidence to read');
        return { success: false, error: 'token_burn_analyst: ' + read.error };
    }
    var verdict = read.verdict;
    var strikes = Array.isArray(verdict.strikes) ? verdict.strikes : [];
    if (strikes.length === 0) {
        console.error('token_burn_analyst: defender verdict carries no strikes — nothing to analyze');
        return { success: false, error: 'token_burn_analyst: defender verdict carries no strikes' };
    }

    var repoCfg = resolveRepoCfg(params, custom);
    var cfg = {
        owner: repoCfg.owner,
        name: repoCfg.repo,
        repository: repoCfg.repository,
        workflowFile: (verdict.window && verdict.window.workflowFile) || 'ai-teammate.yml'
    };
    var io = createIo(params && params.jobParams && params.jobParams.ioOverrides);
    var dossier = buildDossier(verdict, cfg, io);

    var launchParams = {
        dryRun: resolveDryRun(custom),
        machineAuthor: resolveMachineAuthor(params, custom),
        targetRepository: repoCfg.repository,
        fuse: buildFuse(dossier.strikeFamily, verdict)
    };

    file_write({ path: ANALYST_CONTEXT_TARGET, content: JSON.stringify(dossier, null, 2) + '\n' });
    file_write({ path: ANALYST_PARAMS_TARGET, content: JSON.stringify(launchParams, null, 2) + '\n' });
    console.log('token_burn_analyst: dossier staged from ' + verdictPath +
        ' (keys ' + dossier.strikeFamily.keys.join(',') +
        ', filed issues ' + dossier.containment.filedIssues.length +
        ', dryRun=' + launchParams.dryRun + ')');
    return true;
}

// ── exports ──────────────────────────────────────────────────────────────────

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        action: action,
        buildDossier: buildDossier,
        resolveCustomParams: resolveCustomParams,
        analystBlock: analystBlock,
        normalizeDryRun: normalizeDryRun,
        resolveDryRun: resolveDryRun,
        normalizeEnabled: normalizeEnabled,
        resolveEnabled: resolveEnabled,
        resolveMachineAuthor: resolveMachineAuthor,
        resolveRepoCfg: resolveRepoCfg,
        resolveOwnerRepo: resolveOwnerRepo,
        resolveVerdictPath: resolveVerdictPath,
        readVerdict: readVerdict,
        createIo: createIo,
        collectFiledIssues: collectFiledIssues,
        keyDossierFor: keyDossierFor,
        landingArtifactsFor: landingArtifactsFor,
        groupStrikes: groupStrikes,
        labelNames: labelNames,
        anchorNumberFromKey: anchorNumberFromKey,
        buildFuse: buildFuse,
        ANALYST_CONTEXT_TARGET: ANALYST_CONTEXT_TARGET,
        ANALYST_PARAMS_TARGET: ANALYST_PARAMS_TARGET,
        DEFAULT_VERDICT_PATH: DEFAULT_VERDICT_PATH,
        CAP_KEYS: CAP_KEYS
    };
}
