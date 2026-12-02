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
var ciAnalystParams = require('./common/ciAnalystParams.js');
var tokenBurnIo = require('./common/tokenBurnIo.js');
// The four customParams/flag resolvers are DEDUPED here (identical copies in
// the post action and this pre-action — one canonical module).
var tokenBurnAnalystResolve = require('./common/tokenBurnAnalystResolve.js');
// The fixture normalizers + filed-issue collector and the dossier assembly
// live in their own modules (the module-size ratchet); these aliases keep
// every call site and export untouched.
var tokenBurnAnalystFiling = require('./common/tokenBurnAnalystFiling.js');
var tokenBurnAnalystDossier = require('./common/tokenBurnAnalystDossier.js');
var labelNames = tokenBurnAnalystFiling.labelNames;
var anchorNumberFromKey = tokenBurnAnalystFiling.anchorNumberFromKey;
var buildFuse = tokenBurnAnalystFiling.buildFuse;
var collectFiledIssues = tokenBurnAnalystFiling.collectFiledIssues;
var CAP_KEYS = tokenBurnAnalystFiling.CAP_KEYS;
var buildDossier = tokenBurnAnalystDossier.buildDossier;
var keyDossierFor = tokenBurnAnalystDossier.keyDossierFor;
var landingArtifactsFor = tokenBurnAnalystDossier.landingArtifactsFor;
var groupStrikes = tokenBurnAnalystFiling.groupStrikes;
var arrayOrEmpty = tokenBurnAnalystDossier.arrayOrEmpty;

// ── customParams / flag resolution (ciAnalyst parity + kit-lane contract) ────

/** customParams live on jobParams in JSRunner runs and as a top-level global
 *  in CliAgent runs — delegates to the shared module with this realm's global. */
function resolveCustomParams(params) {
    return ciAnalystParams.resolveCustomParams(params, typeof customParams !== 'undefined' ? customParams : undefined);
}

/** The pack's knob block — the shared module's (both analyst packs resolve
 *  their knobs through one canonical block reader). */
function analystBlock(custom) {
    return tokenBurnAnalystResolve.analystBlock(custom);
}

/** dryRun arrives as a boolean or a string flag — delegates to the shared module. */
function normalizeDryRun(value) {
    return ciAnalystParams.normalizeDryRun(value);
}

/** dryRun resolution: the shared module (knob block wins, legacy falls back,
 *  NOTHING set defaults to true — the safe direction). */
var resolveDryRun = tokenBurnAnalystResolve.resolveDryRun;

/** The owner gate — the shared module (absent/falsy/junk = disabled). */
var normalizeEnabled = tokenBurnAnalystResolve.normalizeEnabled;
var resolveEnabled = tokenBurnAnalystResolve.resolveEnabled;

/** machineAuthor resolution: the shared module (jobParams win, block /
 *  legacy customParams fall back — either may be absent -> ''). */
var resolveMachineAuthor = tokenBurnAnalystResolve.resolveMachineAuthor;

/** owner/repo for the evidence reads: the shared module (jobParams.repo wins
 *  over the legacy targetRepository customParam; absent -> unbound reads
 *  (tokenBurnIo read bridges fail open) and the runtime's configured repo
 *  applies). */
var resolveRepoCfg = tokenBurnAnalystResolve.resolveRepoCfg;

/** owner/repo from the legacy targetRepository customParam — the shared module. */
var resolveOwnerRepo = tokenBurnAnalystResolve.resolveOwnerRepo;

// ── verdict read (ciAnalystContext readContextFile parity) ───────────────────

/** The verdict path is ALWAYS honored from the knob block — never hardcoded.
 *  '' falls back to the kit's artifact checkout location. */
function resolveVerdictPath(custom) {
    var block = analystBlock(custom);
    var path = block && block.defenderVerdictPath ? String(block.defenderVerdictPath).trim() : '';
    if (!path && custom && custom.verdictPath) path = String(custom.verdictPath).trim(); // legacy alias
    return path || DEFAULT_VERDICT_PATH;
}

/** The reliable array check (no Node APIs; cross-realm safe). */
function isArrayValue(value) {
    return Object.prototype.toString.call(value) === '[object Array]';
}

/** null/undefined/'' — the blank-content check for verdict reads. */
function blankText(value) {
    return value === null || value === undefined || String(value).length === 0;
}

/** file_read wrapper: null on absence AND on throw (best effort). */
function tryReadVerdict(path) {
    var content;
    try {
        content = file_read({ path: path });
    } catch (readErr) {
        console.error('token_burn_analyst: verdict read failed at "' + path + '" (' + readErr + ')');
        return null;
    }
    return blankText(content) ? null : String(content);
}

/** Parsed verdict guard: {ok, verdict} only for a JSON object payload. */
function verdictFromContent(content, verdictPath) {
    try {
        var parsed = JSON.parse(content);
        if (!parsed || typeof parsed !== 'object' || isArrayValue(parsed)) {
            return { ok: false, error: 'verdict at ' + verdictPath + ' is not a JSON object' };
        }
        return { ok: true, verdict: parsed };
    } catch (parseErr) {
        return { ok: false, error: 'verdict at ' + verdictPath + ' is not parsable JSON (' + parseErr + ')' };
    }
}

/** Read + parse the defender verdict; {ok, verdict, error} — business failure on any miss. */
function readVerdict(verdictPath, workingDirectory) {
    var content = tryReadVerdict(verdictPath);
    if (content === null && workingDirectory && verdictPath.indexOf('/') !== 0) {
        content = tryReadVerdict(workingDirectory + '/' + verdictPath);
    }
    if (content === null) {
        return { ok: false, error: 'verdict file not readable at ' + verdictPath };
    }
    return verdictFromContent(content, verdictPath);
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


// ── staging ──────────────────────────────────────────────────────────────────

/** The engine injects the repo root as the top-level `workingDirectory`
 *  global (CliAgent extra globals); a test harness may pass params.workingDirectory. */
function resolveWorkDir(p) {
    if (p && p.workingDirectory) return String(p.workingDirectory);
    return (typeof workingDirectory !== 'undefined' && workingDirectory) ? String(workingDirectory) : null;
}

/** The disabled-pack result ({success:false} makes the engine skip the CLI run). */
function disabledResult() {
    return {
        success: false,
        disabled: true,
        skipped: 'disabled',
        error: 'token_burn_analyst: disabled (enabled!=true) — the pack is structurally inert'
    };
}

/** Loud business failure: an unreadable/unparsable verdict (ciAnalystContext parity). */
function failedVerdictRead(error) {
    var message = error + ' — the analyst has no strike evidence to read';
    console.error('token_burn_analyst: ' + message);
    return { success: false, error: 'token_burn_analyst: ' + message };
}

/** Loud business failure: nothing to analyze (a strike-free verdict). */
function failedNoStrikes() {
    console.error('token_burn_analyst: defender verdict carries no strikes — nothing to analyze');
    return { success: false, error: 'token_burn_analyst: defender verdict carries no strikes' };
}

/** ioOverrides from the JSRunner jobParams (the TEST SEAM, machineSm parity). */
function ioOverridesOf(params) {
    var jobParams = (params && params.jobParams) || {};
    return jobParams.ioOverrides;
}

/** The io cfg for the evidence probes (workflowFile from the verdict window). */
function analystCfg(repoCfg, verdict) {
    return {
        owner: repoCfg.owner,
        name: repoCfg.repo,
        repository: repoCfg.repository,
        workflowFile: (verdict.window && verdict.window.workflowFile) || 'ai-teammate.yml'
    };
}

/** input/token_burn_analyst_params.json content (the CLI launch flags). */
function launchParamsOf(params, custom, repoCfg, dossier, verdict) {
    return {
        dryRun: resolveDryRun(custom),
        machineAuthor: resolveMachineAuthor(params, custom),
        targetRepository: repoCfg.repository,
        fuse: buildFuse(dossier.strikeFamily, verdict)
    };
}

function action(params) {
    var workDir = resolveWorkDir(params);
    var custom = resolveCustomParams(params);

    // OWNER GATE — structurally inert unless enabled: zero file writes, and
    // the falsy result makes the engine skip the CLI run entirely.
    if (!resolveEnabled(custom)) {
        console.log('token_burn_analyst: disabled (enabled!=true) — pack inert, no dossier staged, CLI run suppressed');
        return disabledResult();
    }

    var verdictPath = resolveVerdictPath(custom);
    var read = readVerdict(verdictPath, workDir);
    if (!read.ok) return failedVerdictRead(read.error);
    var verdict = read.verdict;
    var strikes = arrayOrEmpty(verdict.strikes);
    if (strikes.length === 0) return failedNoStrikes();

    var repoCfg = resolveRepoCfg(params, custom);
    var cfg = analystCfg(repoCfg, verdict);
    var io = createIo(ioOverridesOf(params));
    var dossier = buildDossier(verdict, cfg, io);
    var launchParams = launchParamsOf(params, custom, repoCfg, dossier, verdict);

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
