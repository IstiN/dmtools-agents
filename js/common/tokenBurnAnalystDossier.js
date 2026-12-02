/**
 * tokenBurnAnalystDossier — the analyst dossier assembly (extracted from
 * tokenBurnAnalystContext.js: the module-size ratchet owns one dossier
 * module; the pack file aliases these in, call sites and exports unchanged).
 *
 * Build the analyst dossier from the defender verdict + the struck keys'
 * evidence: the verdict is the ONLY source of strikes/runs/rows (zero
 * re-fetch); the landing artifacts / per-key dossier / containment slices
 * land here, fixture-shape throughout. The normalizers + the filed-issue
 * collector come from ./tokenBurnAnalystFiling.js.
 *
 * GraalJS-compatible: var/plain functions, no Node APIs, no dmtools globals.
 */

'use strict';

var filing = require('./tokenBurnAnalystFiling.js');
var tokenBurnIo = require('./tokenBurnIo.js');

// Aliases (no behavior change): the filing module owns the fixture shapes.
var labelNames = filing.labelNames;
var anchorNumberFromKey = filing.anchorNumberFromKey;
var keyKind = filing.keyKind;
var normalizeRun = filing.normalizeRun;
var normalizeTokenRow = filing.normalizeTokenRow;
var groupStrikes = filing.groupStrikes;
var uniqueValues = filing.uniqueValues;
var collectFiledIssues = filing.collectFiledIssues;

// Landing-evidence lists are capped like every defender tick.
var MAX_EVIDENCE_PER_LIST = 5;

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

/** One evidence section (commits/labels/reviews/comments) out of the probe
 *  payload; [] on any miss. */
function evidenceList(evidence, section, field) {
    return (evidence && evidence[section] && evidence[section][field]) || [];
}

/** The dev PRs seen for the key: the anchor PR for pr keys, the ai/<branch>
 *  head PRs otherwise (capped); [] without a PR index. */
function devPrsFor(kind, number, prIndex) {
    if (!prIndex) return [];
    if (kind === 'pr') {
        var anchorPr = prIndex.byNumber[String(number)];
        return anchorPr ? [anchorPr] : [];
    }
    return (prIndex.byHead['ai/gh-' + number] || []).slice(0, MAX_EVIDENCE_PER_LIST);
}

/** First MAX_EVIDENCE_PER_LIST commits on the ai/<number> branch (sha/date/
 *  first message line) into the artifacts. */
function appendBranchCommits(artifacts, evidence, number) {
    var commits = evidenceList(evidence, 'commits', 'ai/gh-' + number);
    var capped = commits.length < MAX_EVIDENCE_PER_LIST ? commits.length : MAX_EVIDENCE_PER_LIST;
    for (var c = 0; c < capped; c++) {
        artifacts.commitsOnAiBranch.push({
            sha: commits[c].sha || null,
            date: commits[c].date || null,
            message: String(commits[c].message || '').split('\n')[0]
        });
    }
}

/** One capped review list -> {state} objects. */
function reviewObjectsFor(reviews) {
    var objects = [];
    var capped = reviews.length < MAX_EVIDENCE_PER_LIST ? reviews.length : MAX_EVIDENCE_PER_LIST;
    for (var v = 0; v < capped; v++) {
        objects.push({ state: String((reviews[v] || {}).state || '') });
    }
    return objects;
}

/** Review objects for pr-anchored keys (the anchor PR's reviews, capped). */
function appendReviewObjects(artifacts, evidence, kind, number) {
    if (kind !== 'pr') return;
    artifacts.reviewObjects = reviewObjectsFor(evidenceList(evidence, 'reviews', String(number)));
}

/** The honest note when NOTHING landed for the key in the evidence probe. */
function landingNote(artifacts) {
    return (artifacts.prs.length === 0 && artifacts.commitsOnAiBranch.length === 0)
        ? 'no PR / branch commits seen for this key in the evidence probe'
        : '';
}

/** Landing artifacts seen for one key (fixture shape; lists capped). */
function landingArtifactsFor(key, number, kind, evidence, prIndex) {
    var artifacts = { prs: [], commitsOnAiBranch: [], labels: [], reviewObjects: [], verdictComments: [], commentsOnAnchor: 0 };
    var devPrs = devPrsFor(kind, number, prIndex);
    for (var p = 0; p < devPrs.length; p++) artifacts.prs.push(prView(devPrs[p]));
    appendBranchCommits(artifacts, evidence, number);
    artifacts.labels = labelNames(evidenceList(evidence, 'labels', String(number)));
    appendReviewObjects(artifacts, evidence, kind, number);
    artifacts.commentsOnAnchor = evidenceList(evidence, 'comments', String(number)).length;
    artifacts.note = landingNote(artifacts);
    return artifacts;
}

/** Concluded runs deduped by runId (a run repeated across strikes appears once). */
function runsContain(runs, view) {
    for (var d = 0; d < runs.length; d++) {
        if (runs[d].runId !== null && runs[d].runId === view.runId) return true;
    }
    return false;
}

/** One strike's concluded runs into the dedup list (order preserved). */
function appendStrikeRuns(runs, strike) {
    var strikeRuns = Array.isArray(strike.runs) ? strike.runs : [];
    for (var i = 0; i < strikeRuns.length; i++) {
        var view = normalizeRun(strikeRuns[i], strike.legType);
        if (!runsContain(runs, view)) runs.push(view);
    }
}

function dedupedRuns(keyStrikes) {
    var runs = [];
    for (var s = 0; s < keyStrikes.length; s++) {
        appendStrikeRuns(runs, keyStrikes[s] || {});
    }
    return runs;
}

/** One row into the key's token-row list; returns the row's request count
 *  (0 for junk rows — the spend total only counts numbers). */
function appendTokenRow(acc, row, key) {
    acc.rows.push(normalizeTokenRow(row, key));
    if (typeof row.requests === 'number') return row.requests;
    return 0;
}

/** Row sources deduped, first-seen order (the provider-signal list). */
function pushUniqueSource(sources, row) {
    var src = String(row.source || '');
    if (sources.indexOf(src) === -1) sources.push(src);
}

/** One strike's token rows into the key accumulator; returns the request sum. */
function appendStrikeRows(acc, strike, key) {
    var strikeRows = Array.isArray(strike.rows) ? strike.rows : [];
    var added = 0;
    for (var w = 0; w < strikeRows.length; w++) {
        var row = strikeRows[w] || {};
        added += appendTokenRow(acc, row, key);
        pushUniqueSource(acc.sources, row);
    }
    return added;
}

/** Token rows + the running spend totals (requests, sources) for one key. */
function rowsAndSpend(keyStrikes, key) {
    var acc = { rows: [], sources: [] };
    var requests = 0;
    for (var s = 0; s < keyStrikes.length; s++) {
        requests += appendStrikeRows(acc, keyStrikes[s] || {}, key);
    }
    return { rows: acc.rows, sources: acc.sources, requests: requests };
}

/** The anchor summary (type/number/state/labels) for one key. */
function anchorSummary(kind, number, evidence) {
    return {
        type: kind === 'pr' ? 'pr' : 'issue',
        number: number,
        state: 'unknown',
        labels: labelNames(evidenceList(evidence, 'labels', String(number)))
    };
}

/** The anchor's own PR view (by number for pr keys, ai/<branch> head
 *  otherwise); the PR state is stamped onto the anchor. */
function anchorPrViewFor(kind, number, prIndex, anchor) {
    if (!prIndex) return null;
    var pr = kind === 'pr' ? prIndex.byNumber[String(number)] : (prIndex.byHead['ai/gh-' + number] || [])[0];
    if (!pr) return null;
    var view = prView(pr);
    anchor.state = view.state;
    return view;
}

/** Per-key dossier slice: anchor, concludedRuns, landingArtifacts, spendTotals. */
function keyDossierFor(key, keyStrikes, evidence, prIndex) {
    var number = anchorNumberFromKey(key);
    var kind = keyKind(key);
    var anchor = anchorSummary(kind, number, evidence);
    var anchorPrView = anchorPrViewFor(kind, number, prIndex, anchor);
    var runs = dedupedRuns(keyStrikes);
    var spend = rowsAndSpend(keyStrikes, key);
    return {
        anchor: anchor,
        anchorPr: anchorPrView,
        concludedRuns: runs,
        landingArtifacts: landingArtifactsFor(key, number, kind, evidence, prIndex),
        spendTotals: { requests: spend.requests, tokenRows: spend.rows.length, sources: spend.sources },
        tokenRows: spend.rows
    };
}

// ── dossier assembly ─────────────────────────────────────────────────────────

/** Family strikes in first-seen key order (grouped -> flat list). */
function familyStrikesOf(grouped) {
    var familyStrikes = [];
    for (var g = 0; g < grouped.order.length; g++) {
        familyStrikes = familyStrikes.concat(grouped.groups[grouped.order[g]]);
    }
    return familyStrikes;
}

/** The struck keys' probe list ({key, number, kind}) for io.gatherEvidence. */
function keyListOf(grouped) {
    var keyList = [];
    for (var k = 0; k < grouped.order.length; k++) {
        keyList.push({
            key: grouped.order[k],
            number: anchorNumberFromKey(grouped.order[k]),
            kind: keyKind(grouped.order[k])
        });
    }
    return keyList;
}

/** [] for absent/junk lists (strikes, runs, rows, postconditions). */
function arrayOrEmpty(value) {
    return Array.isArray(value) ? value : [];
}

/** streak/threshold stamp: the raw value, null when absent. */
function thresholdOrNull(value) {
    return value !== undefined ? value : null;
}

function normalizedRuns(rawRuns, legType) {
    var runs = [];
    var list = arrayOrEmpty(rawRuns);
    for (var i = 0; i < list.length; i++) runs.push(normalizeRun(list[i], legType));
    return runs;
}

function normalizedTokenRows(rawRows, key) {
    var rows = [];
    var list = arrayOrEmpty(rawRows);
    for (var i = 0; i < list.length; i++) rows.push(normalizeTokenRow(list[i], key));
    return rows;
}

/** One strike's verdict-record shape (fixture contract). */
function strikeRecordOf(strike) {
    return {
        key: String(strike.key || ''),
        legType: String(strike.legType || ''),
        predicate: String(strike.predicate || ''),
        streak: thresholdOrNull(strike.streak),
        threshold: thresholdOrNull(strike.threshold),
        runs: normalizedRuns(strike.runs, strike.legType),
        tokenRows: normalizedTokenRows(strike.rows, strike.key),
        missingPostconditions: arrayOrEmpty(strike.missingPostconditions)
    };
}

/** The family's strike records (order preserved). */
function strikeRecordsOf(familyStrikes) {
    var records = [];
    for (var f = 0; f < familyStrikes.length; f++) {
        records.push(strikeRecordOf(familyStrikes[f] || {}));
    }
    return records;
}

/** The anchorPr record for one key (dossier view or the honest none-note;
 *  a MERGED anchor PR switches the note — landing-history anchor silence). */
function anchorPrRecord(view, key) {
    var record = view || {
        state: 'none',
        note: keyKind(key) === 'pr' ? 'no PR record in the index' : 'issue-anchored key (gh-N); no dev PR was ever opened'
    };
    if (record && record.mergedAt) {
        record.note = 'anchor PR MERGED — landing-history (anchor silence applies)';
    }
    return record;
}

/** Per-key containment slices (keyDossier + the anchor label/skip/pr maps). */
function perKeyContainment(keys, grouped, evidence, prIndex) {
    var keyDossier = {};
    var anchorLabels = {};
    var agentSkipOnAnchor = {};
    var anchorPr = {};
    for (var d = 0; d < keys.length; d++) {
        var key = keys[d];
        keyDossier[key] = keyDossierFor(key, grouped.groups[key], evidence, prIndex);
        anchorLabels[key] = keyDossier[key].anchor.labels;
        agentSkipOnAnchor[key] = anchorLabels[key].indexOf('agent:skip') !== -1;
        anchorPr[key] = anchorPrRecord(keyDossier[key].anchorPr, key);
    }
    return { keyDossier: keyDossier, anchorLabels: anchorLabels, agentSkipOnAnchor: agentSkipOnAnchor, anchorPr: anchorPr };
}

/** The verdict's own filing records know the anchor was stamped even when a
 *  live label read failed — trust them before reporting an unstamped anchor. */
function trustOneFiledRecord(fRec, anchorLabels, agentSkipOnAnchor) {
    if (fRec.anchorLabeled !== true || agentSkipOnAnchor[String(fRec.key)] !== false) return;
    agentSkipOnAnchor[String(fRec.key)] = true;
    if (anchorLabels[String(fRec.key)].indexOf('agent:skip') === -1) {
        anchorLabels[String(fRec.key)] = anchorLabels[String(fRec.key)].concat(['agent:skip']);
    }
}

function trustVerdictAnchorLabels(verdict, anchorLabels, agentSkipOnAnchor) {
    var filedRecords = arrayOrEmpty(verdict.filed);
    for (var fr = 0; fr < filedRecords.length; fr++) {
        trustOneFiledRecord(filedRecords[fr] || {}, anchorLabels, agentSkipOnAnchor);
    }
}

/** Row sources seen across the family's strike records (first-seen order). */
function appendRowSources(observed, rows) {
    for (var sr = 0; sr < rows.length; sr++) {
        var src = rows[sr].source;
        if (observed.indexOf(src) === -1) observed.push(src);
    }
}

/** Provider signals: the dossier sees token-row sources only (no log access
 *  — 429/402 transport signatures are not derivable script-side). */
function observedSourcesOf(strikeRecords) {
    var observed = [];
    for (var s = 0; s < strikeRecords.length; s++) {
        appendRowSources(observed, strikeRecords[s].tokenRows);
    }
    return observed;
}

/** The strikeFamily.launchedBy provenance line (dry-run ticks are named). */
function launchedByLine(verdict, cfg) {
    return 'token-burn defender strike, tick ' + (verdict.generatedAt || '(time unavailable)') +
        ' for repository ' + (cfg.repository || '(unknown)') +
        (verdict.dryRun === true ? '; defender tick was DRY RUN (nothing filed by that tick)' : '');
}

function providerSignalsOf(observedSources) {
    return {
        observed: observedSources,
        note: 'token-row sources seen on the family: [' + observedSources.join(', ') + ']; ' +
            '429/402 transport signatures are NOT visible to the dossier — row source is the only provider signal'
    };
}

/**
 * Build the analyst dossier from the defender verdict + the struck keys'
 * evidence. The verdict is the ONLY source of strikes/runs/rows (zero
 * re-fetch); tokenBurnIo probes land the containment + landing evidence.
 */
function buildDossier(verdict, cfg, io) {
    var strikes = arrayOrEmpty(verdict.strikes);
    var grouped = groupStrikes(strikes);
    var familyStrikes = familyStrikesOf(grouped);
    var legTypes = uniqueValues(familyStrikes, 'legType');
    var predicates = uniqueValues(familyStrikes, 'predicate');
    // Struck keys only, capped (tokenBurnIo.gatherEvidence caps internally too).
    var evidence = io.gatherEvidence(cfg, keyListOf(grouped));
    var prIndex = io.fetchPrIndex(cfg);
    var strikeRecords = strikeRecordsOf(familyStrikes);
    var keys = grouped.order;
    var filedIssues = collectFiledIssues(verdict, io, cfg, keys);
    var containment = perKeyContainment(keys, grouped, evidence, prIndex);
    trustVerdictAnchorLabels(verdict, containment.anchorLabels, containment.agentSkipOnAnchor);
    var observedSources = observedSourcesOf(strikeRecords);
    return {
        strikeFamily: {
            keys: keys,
            legType: legTypes.length === 1 ? legTypes[0] : legTypes.join(', '),
            legTypes: legTypes,
            predicates: predicates,
            launchedBy: launchedByLine(verdict, cfg),
            strikeRecords: strikeRecords,
            keysOmitted: grouped.omitted
        },
        keyDossier: containment.keyDossier,
        containment: {
            filedIssues: filedIssues,
            anchorLabels: containment.anchorLabels,
            agentSkipOnAnchor: containment.agentSkipOnAnchor,
            anchorPr: containment.anchorPr
        },
        providerSignals: providerSignalsOf(observedSources)
    };
}


if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        prView: prView,
        landingArtifactsFor: landingArtifactsFor,
        keyDossierFor: keyDossierFor,
        buildDossier: buildDossier,
        arrayOrEmpty: arrayOrEmpty,
        strikeRecordsOf: strikeRecordsOf,
        MAX_EVIDENCE_PER_LIST: MAX_EVIDENCE_PER_LIST
    };
}
