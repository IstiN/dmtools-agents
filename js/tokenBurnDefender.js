/**
 * tokenBurnDefender — the token-burn defender probe + reaction (JSRunner).
 *
 * The dark-factory loop pays tokens on every leg, but nothing watches whether
 * a leg's RESULT ever lands: a run concludes success, the token row burns
 * prompt+completion, and no PR / review artifact / commit / row follows
 * ("agent works, tokens burn, result never lands" — including GREEN jobs
 * with zero result). This agent is the deterministic watchdog for that class:
 * every tick it re-derives the per-(ENTITY, legType) strike streaks from run
 * history (NO durable state, NO calendar lookback — D1), groups runs into
 * issue+PR FAMILY entities (D2: anchor gh-N + member PRs joined by head
 * branch, standalone pr-M fallback), windows each legType slice
 * independently (D3), drops closed entities via the lifecycle guard (D4:
 * probe failure = alive + surfaced blind-spot), evaluates P1–P6
 * (predicates.md §1) with the nine FP guards (§4), and files ONE
 * deliberately-unassigned needs-human issue per burned entity (D5, dedup
 * label tb:<entityKey>) with labels token-burn / needs-human / agent:skip —
 * agent:skip sits in the factory's notLabels, so nothing arms on the issue;
 * only a human can triage it.
 *
 * Job type: JSRunner (machine_sm precedent) — dmtools calls action(params)
 * with the config's params block; there is NO AI CLI, no input folder, no
 * tracker context anywhere in this agent.
 *
 * Configuration (override priority, machineSm-style override-before-jobParams):
 *   1. built-in DEFAULT_CONFIG (below)
 *   2. token_burn_defender.json `customParams.tokenBurnDefender` (visible defaults)
 *   3. .dmtools/config.js jobParamPatches['token_burn_defender']
 *        .customParams.tokenBurnDefender (the per-agent patch route —
 *        configLoader.resolveInstructions, same route as retryMergePR)
 *   4. .dmtools/config.js `tokenBurnDefender` section (project override)
 *
 * jobParams fields:
 *   repo         — 'owner/name' the runs belong to (or projectConfig.repository)
 *   configPath   — optional explicit .dmtools/config.js path
 *   ioOverrides  — TEST SEAM (machineSm ghRunner parity): object whose members
 *                  replace the io adapter's methods (listRuns, fetchTokenRows,
 *                  gatherEvidence, searchOpenIssuesByLabel,
 *                  searchClosedIssuesByLabel, createIssue,
 *                  labelAnchor, fetchAnchorLabels, commentAnchor, ...).
 *
 * customParams.tokenBurnDefender defaults (every value patchable on every
 * route — deep-merged knob by knob):
 *   dryRun true, graceMinutes 15, strikeThreshold 2, evalWindowRuns 10,
 *   caps {dev 60, review 40, rework 50}, stormMultiplier 2,
 *   volumeShortRunMinutes 20, observeOnly {P4a,P5,P6 = true},
 *   excludeWorkflows [self + ci-chaos + ci-code-chaos],
 *   workflowFile ai-teammate.yml (the scope filter — only factory legs are
 *   monitored; @fa sessions / chaos drills never enter the frame).
 *
 * Token rows are decorative (factoryState parity): a factory-data fetch miss
 * skips the whole tick — the frame has no legTypes without rows, and a
 * transient data-branch failure must never storm P4b "rowless run" strikes.
 *
 * GraalJS-compatible: var/plain functions, hoisted requires (gh-823), no
 * Node APIs, JSON-safe structures.
 */

'use strict';

var configLoader = require('./configLoader.js');
var mergeObjectsModule = require('./common/mergeObjects.js');
var tokenBurnEval = require('./common/tokenBurnEval.js');
var tokenBurnPredicates = require('./common/tokenBurnPredicates.js');
var tokenBurnReaction = require('./common/tokenBurnReaction.js');
var tokenBurnIo = require('./common/tokenBurnIo.js');
// gh-1583: the verdict-comment marker defaults live ONLY in
// js/common/tokenBurnLandingEvidence.js — DEFAULT_CONFIG below re-uses the
// shared constant so the duplicated lists cannot drift (pinned by tests).
var tokenBurnLandingEvidence = require('./common/tokenBurnLandingEvidence.js');
// The closed-issue epoch mute (2026-12-08): the epoch probe over the
// entity's tb: dedup label set (max closedAt of CLOSED issues) — see
// epochProbeOf below.
var tokenBurnEpoch = require('./common/tokenBurnEpoch.js');

var AGENT_ID = 'token_burn_defender';
var VERDICT_PATH = 'outputs/token_burn_defender_result.json';

var DEFAULT_CONFIG = {
    dryRun: true,
    graceMinutes: 15,
    strikeThreshold: 2,
    evalWindowRuns: 10,
    caps: { dev: 60, review: 40, rework: 50 },
    stormMultiplier: 2,
    volumeShortRunMinutes: 20,
    observeOnly: { P1: false, P2: false, P3: false, P4a: true, P4b: false, P5: true, P6: true },
    excludeWorkflows: ['token-burn.yml', 'ci-chaos.yml', 'ci-code-chaos.yml'],
    workflowFile: 'ai-teammate.yml',
    maxKeysPerTick: 25,
    perPage: 100,
    rowWindowBeforeMinutes: 2,
    dataBranch: 'factory-data',
    tokensAsset: 'agents-tokens.json',
    // The review marker strings are the factory's own machine review verdict
    // comments (verified live) — single-sourced from tokenBurnLandingEvidence
    // (gh-1583). Rework legs count a superset: these ∪ the rework leg's own
    // closing records (Rework Complete heading + dmtools:rework-lap machine
    // record; optional cfg.reworkVerdictCommentMarkers replaces that set). A
    // merged PR needs no marker at all — the landing-history anchor covers
    // post-merge keys.
    verdictCommentMarkers: tokenBurnLandingEvidence.DEFAULT_VERDICT_COMMENT_MARKERS,
    // The rework leg's cycle-closing marker override (gh-1583). null derives
    // the set: verdictCommentMarkers ∪ {Rework Complete, dmtools:rework-lap}.
    // A non-null list REPLACES the whole rework set.
    reworkVerdictCommentMarkers: null,
    devBranchPrefix: 'ai/gh-',
    devLandedLabel: 'ai_developed',
    // Ensure `agent:skip` on the ANCHOR ticket when filing (and on the
    // duplicate path — standing burns heal on the next tick). The gate
    // reads the anchor's labels: family gh-N stamps the anchor ISSUE,
    // standalone pr-N stamps the PR itself (PRs are issues; the SM PR-side
    // gate fa #939 `_prSideBlockedLabel` skips the item while the PR
    // carries agent:skip). A fresh stamp posts ONE explanation comment
    // linking the reaction issue. false disables stamping AND commenting.
    labelAnchor: true,
    titlePrefix: '[token-burn]',
    commitsPerPage: 10
};

// ── config resolution ────────────────────────────────────────────────────────

function loadProjectConfigSafe(p) {
    try {
        return configLoader.loadProjectConfig({ configPath: p && p.configPath }) || {};
    } catch (e) {
        return {};
    }
}

/** jobParams in JSRunner runs, params itself otherwise (CliAgent realm parity). */
function jobParamsOf(params) {
    return (params && params.jobParams) || params || {};
}

/** customParams from the JSRunner jobParams or the flat CliAgent params. */
function customParamsOf(params) {
    var p = jobParamsOf(params);
    return (p && p.customParams) || (params && params.customParams) || {};
}

/** The tokenBurnDefender block from wherever the job carried it. */
function blockFromParams(params) {
    var p = jobParamsOf(params);
    var custom = customParamsOf(params);
    return (custom && custom.tokenBurnDefender) || p.tokenBurnDefender || {};
}

/** The jobParamPatches route: configLoader.resolveInstructions(contextId)
 * → .jobParamPatch.customParams.tokenBurnDefender. */
function patchBlock(projectConfig) {
    try {
        var patch = configLoader.resolveInstructions(AGENT_ID, null, projectConfig).jobParamPatch;
        return (patch && patch.customParams && patch.customParams.tokenBurnDefender) || {};
    } catch (e) {
        return {};
    }
}

/**
 * Merge the four config layers (defaults < json block < patch < project
 * section) with deepMerge semantics: plain objects recurse, arrays and
 * scalars replace. The result is JSON-safe and fully independent.
 */
function resolveConfig(params, projectConfig) {
    var section = (projectConfig && projectConfig.tokenBurnDefender) || {};
    var cfg = configLoader.deepMerge(
        configLoader.deepMerge(
            configLoader.deepMerge(DEFAULT_CONFIG, blockFromParams(params)),
            patchBlock(projectConfig)),
        section);
    if (cfg.dryRun === 'true') cfg.dryRun = true;
    if (cfg.dryRun === 'false') cfg.dryRun = false;
    // MINOR-3 (review): an empty/blank workflowFile must not void the
    // workflow scope guard — keep the default instead.
    if (!String(cfg.workflowFile || '').trim()) {
        cfg.workflowFile = DEFAULT_CONFIG.workflowFile;
    }
    return cfg;
}

/** The projectConfig.repository when fully bound (owner AND repo). */
function repoFromProject(projectConfig) {
    var projectRepo = projectConfig && projectConfig.repository;
    return (projectRepo && projectRepo.owner && projectRepo.repo) ? projectRepo : null;
}

/** The jobParams repository: p.repository object wins, 'owner/repo' splits. */
function repoFromJobParams(params) {
    var p = (params && params.jobParams) || params || {};
    if (p.repository) return p.repository;
    if (p.repo) return { owner: String(p.repo).split('/')[0], repo: String(p.repo).split('/')[1] };
    return null;
}

/** machineSm resolveRepoCfg parity: projectConfig.repository | jobParams. */
function resolveRepoCfg(projectConfig, params) {
    var fromProject = repoFromProject(projectConfig);
    if (fromProject) return fromProject;
    return repoFromJobParams(params);
}

function createIo(overrides) {
    return mergeObjectsModule.mergeObjects(tokenBurnIo.defaultIo(), overrides || {});
}

// ── verdict ──────────────────────────────────────────────────────────────────

function writeVerdict(verdict) {
    try {
        file_write({ path: VERDICT_PATH, content: JSON.stringify(verdict, null, 2) + '\n' });
    } catch (e) {
        console.error('token-burn: verdict write failed (' + e + ') — verdict logged only');
    }
}

/** The ', label key1,key2' callout for a non-empty list ('' otherwise). */
function listCallout(list, label) {
    return list && list.length > 0
        ? ', ' + label + ' ' + list.join(',')
        : '';
}

/** The epoch-muted counter for the summary line (0 without an epoch block —
 *  hand-built verdicts, legacy callers). */
function epochMutedCount(verdict) {
    return verdict.epoch && verdict.epoch.muted ? verdict.epoch.muted.length : 0;
}

/** The one-line tick summary (window counters + the blind-spot callouts). */
function summarizeLine(verdict) {
    return 'Token-burn defender — ' + verdict.repository +
        (verdict.dryRun ? ' [DRY RUN]' : '') +
        ' — runs ' + verdict.window.runsScanned +
        ', entities ' + verdict.window.entitiesScanned +
        ', strikes ' + verdict.strikes.length +
        ', filed ' + verdict.filed.length +
        ', duplicates ' + verdict.duplicates.length +
        ', ci-heal-suppressed ' + verdict.suppressedCiHeal.length +
        ', observe-only ' + verdict.observed.length +
        listCallout(verdict.window.closedEntities, 'closed-skipped') +
        ', epoch-muted ' + epochMutedCount(verdict) +
        (verdict.planned.length > 0 ? ', would-file ' + verdict.planned.length : '') +
        listCallout(verdict.window.keysWithoutEvidence, 'EVIDENCE-BLIND keys') +
        listCallout(verdict.window.keysWithoutLifecycle, 'LIFECYCLE-BLIND keys');
}

/** One ⚠️ line per strike (predicate, streak, missing postconditions). */
function summarizeStrikes(verdict) {
    for (var i = 0; i < verdict.strikes.length; i++) {
        var strike = verdict.strikes[i];
        console.log('  ⚠️ ' + strike.predicate + ' ' + strike.key +
            (strike.legType ? ' [' + strike.legType + ']' : '') +
            ' streak ' + strike.streak + '/' + strike.threshold +
            (strike.missingPostconditions && strike.missingPostconditions.length > 0
                ? ' — missing: ' + strike.missingPostconditions.join('; ')
                : ''));
    }
}

function summarize(verdict) {
    console.log(summarizeLine(verdict));
    summarizeStrikes(verdict);
}

// ── action ───────────────────────────────────────────────────────────────────

/** The repository binding is unusable (absent or missing a half). */
function repositoryMissing(repoCfg) {
    return !repoCfg || !repoCfg.owner || !repoCfg.repo;
}

/** The rows-unavailable skip result (decorative contract, factoryState parity). */
function rowsUnavailableResult(cfg) {
    return {
        success: true,
        skipped: 'token rows unavailable',
        dryRun: cfg.dryRun === true,
        repository: cfg.repository
    };
}

/** Keys whose landing evidence was NOT probed this tick (MAJOR-1 blind spot:
 *  their landing predicates were skipped — P4a/P4b still ran). */
function keysWithoutEvidenceOf(evidence, frame) {
    var coveredKeys = (evidence && evidence.coveredKeys) || null;
    if (!coveredKeys) return [];
    return frame.keyList.filter(function (k) { return coveredKeys[k] !== true; });
}

/** The verdict.window block (what the tick actually looked at). D6: the
 *  frame's keys ARE the family entities — entitiesScanned names that, and
 *  the lifecycle surfaces ride alongside the evidence blind-spot. */
function verdictWindow(cfg, frame, keysWithoutEvidence, closedEntities, keysWithoutLifecycle) {
    return {
        workflowFile: cfg.workflowFile,
        runsScanned: frame.keyList.reduce(function (sum, k) {
            return sum + frame.keys[k].runs.length;
        }, 0),
        entitiesScanned: frame.keyList.length,
        keysScanned: frame.keyList.length, // legacy alias (keys ARE entities)
        keysWithoutEvidence: keysWithoutEvidence,
        keysWithoutLifecycle: keysWithoutLifecycle,
        closedEntities: closedEntities,
        maxKeysPerTick: cfg.maxKeysPerTick,
        evalWindowRuns: cfg.evalWindowRuns,
        graceMinutes: cfg.graceMinutes,
        strikeThreshold: cfg.strikeThreshold
    };
}

/**
 * The D4 lifecycle gate: probe every entity, DROP the closed ones from the
 * frame (they never flag), and report the two blind lists — probe failures
 * stay ALIVE and surface in keysWithoutLifecycle, closed entities surface
 * in closedEntities (both verbatim in the verdict).
 */
function lifecycleGate(frame, prIndex, io, cfg) {
    var closed = [];
    var blind = [];
    var kept = [];
    for (var i = 0; i < frame.keyList.length; i++) {
        var key = frame.keyList[i];
        var keyFrame = frame.keys[key];
        var issueState = keyFrame.kind === 'issue'
            ? io.fetchIssueState(cfg, keyFrame.number) : null;
        var lifecycle = tokenBurnEval.entityLifecycle(keyFrame, prIndex, issueState, cfg);
        if (lifecycle.probeFailed) blind.push(key);
        if (lifecycle.closed) {
            closed.push(key);
            delete frame.keys[key];
            continue;
        }
        kept.push(key);
    }
    frame.keyList = kept;
    return { closed: closed, blind: blind };
}

/**
 * The closed-issue epoch probe for one tick (owner design 2026-12-08,
 * Q1–Q4): per entity, search CLOSED issues carrying any of the entity's tb:
 * dedup labels (tb:<key> ∪ tb:<sourceKey>) and take max(closedAt) as the
 * epoch — runs concluded before it stop being evidence for THAT entity
 * (the slicing happens inside tokenBurnEval.buildFrame, per-entity
 * observations only; the shared tick-wide inputs stay intact). Wired into
 * buildFrame as `epochProbe`. Unconditional (owner Q3: no config knob).
 */
function epochProbeOf(io, cfg) {
    return function (entityKey, sourceKeys) {
        return tokenBurnEpoch.probeEntityEpoch(io, cfg,
            tokenBurnEpoch.dedupeLabelsForKeys(entityKey, sourceKeys));
    };
}

/** The tick's epoch block limited to the entities the D4 lifecycle gate
 *  KEPT: a lifecycle-closed entity is `closed-skipped`, not `epoch-muted`
 *  (the two mute counters stay disjoint) — its provenance also stays out of
 *  cfg.epochSources, so no revival linkage can name an entity the gate
 *  dropped. */
function survivingEpochOf(frame) {
    var raw = (frame && frame.epoch) || { muted: [], sources: {} };
    var block = { muted: [], sources: {} };
    var muted = raw.muted || [];
    for (var i = 0; i < muted.length; i++) {
        var key = muted[i];
        if (frame.keys[key] === undefined) continue;
        block.muted.push(key);
        block.sources[key] = raw.sources[key];
    }
    return block;
}

/**
 * One defender tick: probe (runs × token rows × postconditions → strikes)
 * then react (unassigned needs-human issue per burned ENTITY). Returns the
 * verdict object (also written to outputs/token_burn_defender_result.json).
 */
function action(params) {
    var p = (params && params.jobParams) || params || {};
    var projectConfig = loadProjectConfigSafe(p);
    var cfg = resolveConfig(params, projectConfig);
    var repoCfg = resolveRepoCfg(projectConfig, params);

    if (repositoryMissing(repoCfg)) {
        console.error('❌ token-burn: repository required (jobParams.repo owner/repo or .dmtools/config.js repository)');
        return { success: false, error: 'Missing repository' };
    }
    cfg.owner = repoCfg.owner;
    cfg.name = repoCfg.repo;
    cfg.repository = repoCfg.owner + '/' + repoCfg.repo;

    var nowMs = Date.now();
    var io = createIo(p.ioOverrides);

    var rawRuns = io.listRuns(cfg);
    var rowsMap = io.fetchTokenRows(cfg);
    if (!rowsMap) {
        // Decorative contract (factoryState parity): without token rows the
        // frame has no legTypes — evaluating would storm P4b false strikes.
        console.error('❌ token-burn: token rows unavailable — skipping tick (nothing evaluated, nothing filed)');
        return rowsUnavailableResult(cfg);
    }

    var prIndex = io.fetchPrIndex(cfg);
    var frame = tokenBurnEval.buildFrame({
        runs: rawRuns, rowsMap: rowsMap, cfg: cfg, nowMs: nowMs, prIndex: prIndex,
        epochProbe: epochProbeOf(io, cfg) });
    // D4 lifecycle guard BEFORE evidence/probes: closed entities never flag
    // and never burn evidence calls; probe failures stay alive + surfaced.
    var lifecycle = lifecycleGate(frame, prIndex, io, cfg);
    // Closed-issue epoch mute (owner design 2026-12-08): the provenance of
    // the entities the gate KEPT. cfg is tick-owned (resolveConfig built it
    // fresh) — stamping the surviving sources lets the reaction carry the
    // revival linkage line on a post-epoch fresh filing.
    var epoch = survivingEpochOf(frame);
    if (Object.keys(epoch.sources).length > 0) cfg.epochSources = epoch.sources;
    var evidence = io.gatherEvidence(cfg, frame.keyList.map(function (k) { return frame.keys[k]; }), prIndex);
    var strikes = tokenBurnPredicates.findStrikes(frame, evidence, cfg);
    var reaction = tokenBurnReaction.fileIssues(strikes, cfg, io, nowMs);

    var verdict = {
        success: true,
        dryRun: cfg.dryRun === true,
        repository: cfg.repository,
        generatedAt: new Date(nowMs).toISOString(),
        window: verdictWindow(cfg, frame, keysWithoutEvidenceOf(evidence, frame),
            lifecycle.closed, lifecycle.blind),
        epoch: epoch,
        strikes: strikes,
        filed: reaction.filed,
        duplicates: reaction.duplicates,
        suppressedCiHeal: reaction.suppressedCiHeal,
        observed: reaction.observed,
        planned: reaction.planned
    };

    writeVerdict(verdict);
    summarize(verdict);
    return verdict;
}

// ── exports ──────────────────────────────────────────────────────────────────

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        action: action,
        resolveConfig: resolveConfig,
        resolveRepoCfg: resolveRepoCfg,
        loadProjectConfigSafe: loadProjectConfigSafe,
        createIo: createIo,
        epochProbeOf: epochProbeOf,
        survivingEpochOf: survivingEpochOf,
        summarizeLine: summarizeLine,
        DEFAULT_CONFIG: DEFAULT_CONFIG,
        AGENT_ID: AGENT_ID,
        VERDICT_PATH: VERDICT_PATH
    };
}
