/**
 * tokenBurnAnalystResolve — the customParams/flag resolvers shared by the two
 * token-burn analyst packs (the preJS context stager and the postJS report
 * router). Both packs carried byte-identical copies; the dedup ratchet owns
 * one canonical module instead.
 *
 * Resolution contract (ciAnalystParams parity, analyst knob block):
 *   - the knob block customParams.tokenBurnAnalyst wins,
 *   - legacy top-level customParams fields fall back,
 *   - jobParams beat both for the workflow-contract fields (repo,
 *     machineAuthor — the workflow's call shape),
 *   - dryRun defaults to TRUE when nothing is set (report-only safety),
 *   - repoCfg absent -> unbound {owner:'', repo:'', repository:''} and the
 *     runtime's configured repository applies.
 *
 * GraalJS-compatible: var declarations, plain functions, no arrow functions,
 * no Node APIs.
 */

'use strict';

var ciAnalystParams = require('./ciAnalystParams.js');

/** The pack's knob block (kit-lane contract); {} when absent/malformed. */
function analystBlock(custom) {
    var block = custom && custom.tokenBurnAnalyst;
    return (block && typeof block === 'object') ? block : {};
}

/** null / '' / absent are UNSET knob values (a blank string never wins). */
function knobIsMeaningful(value) {
    return value !== undefined && value !== null && value !== '';
}

/** Knob by name: the knob block wins, the legacy top-level customParam falls
 *  back; undefined when neither route carries a meaningful value. */
function knobFrom(custom, name) {
    var block = analystBlock(custom);
    if (block && knobIsMeaningful(block[name])) return block[name];
    if (custom && knobIsMeaningful(custom[name])) return custom[name];
    return undefined;
}

/** The owner gate: the pack is structurally inert unless enabled is exactly
 *  true (boolean or the string flag; knob block wins over legacy top-level).
 *  EVERYTHING else — absent, '', 'false', junk — is disabled. */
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

/** dryRun: the knob block wins, legacy top-level falls back; NOTHING set
 *  defaults to true (the safe direction — report only). */
function resolveDryRun(custom) {
    var knob = knobFrom(custom, 'dryRun');
    return knob === undefined ? true : ciAnalystParams.normalizeDryRun(knob);
}

/** jobParams in JSRunner runs, params itself otherwise (CliAgent realm parity). */
function jobParamsOf(params) {
    return (params && params.jobParams) || params || {};
}

/** machineAuthor from jobParams (the arming act's login); null when the
 *  workflow did not pass it — distinct from present-but-blank, which trims
 *  to '' and still wins over the fallback routes. */
function machineAuthorFromParams(params) {
    var p = jobParamsOf(params);
    if (p.machineAuthor === undefined || p.machineAuthor === null) return null;
    if (String(p.machineAuthor) === '') return null;
    return String(p.machineAuthor).trim();
}

/** machineAuthor fallback: the knob block wins, legacy top-level follows;
 *  '' when neither route carries it. */
function machineAuthorFromCustom(custom) {
    var block = analystBlock(custom);
    if (block && block.machineAuthor) return String(block.machineAuthor).trim();
    return custom && custom.machineAuthor ? String(custom.machineAuthor).trim() : '';
}

/** machineAuthor: the workflow passes it on jobParams; block / legacy
 *  customParams fall back (either may be absent -> ''). */
function resolveMachineAuthor(params, custom) {
    var fromParams = machineAuthorFromParams(params);
    if (fromParams !== null) return fromParams;
    return machineAuthorFromCustom(custom);
}

/** Pull the "owner/repo" text out of the object form ({repository|repo|full_name}). */
function repoTextOfObject(raw) {
    return String(raw.repository || raw.repo || raw.full_name || '').trim();
}

/** "owner/repo" | {repository|repo|full_name:"owner/repo"} | "" -> text ('' when absent). */
function repoTextFrom(raw) {
    if (raw && typeof raw === 'object') return repoTextOfObject(raw);
    return raw ? String(raw).trim() : '';
}

/** Split on the first inner slash; either side may stay null. */
function splitOwnerRepo(text) {
    var slash = text.indexOf('/');
    if (slash <= 0 || slash >= text.length - 1) return { owner: null, repo: null };
    return { owner: text.slice(0, slash), repo: text.slice(slash + 1) };
}

/** "owner/repo" | {repository|repo|full_name:"owner/repo"} | "" -> {owner, repo} (either may stay null). */
function resolveOwnerRepo(targetRepository) {
    return splitOwnerRepo(repoTextFrom(targetRepository));
}

/** repository display string; '' unless BOTH halves resolved. */
function repositoryText(owner, repo) {
    return owner && repo ? owner + '/' + repo : '';
}

/** jobParams.repo ('owner/name') -> bound cfg; null when the workflow
 *  contract field is absent or carries no inner slash. */
function repoCfgFromJobParams(params) {
    var p = jobParamsOf(params);
    if (p.repo && String(p.repo).indexOf('/') > 0) {
        var parts = String(p.repo).split('/');
        return { owner: parts[0], repo: parts.slice(1).join('/'), repository: String(p.repo) };
    }
    return null;
}

/** Legacy targetRepository customParam -> cfg ('' halves when absent). */
function repoCfgFromCustom(custom) {
    var fromCustom = resolveOwnerRepo(custom ? custom.targetRepository : '');
    return {
        owner: fromCustom.owner || '',
        repo: fromCustom.repo || '',
        repository: repositoryText(fromCustom.owner, fromCustom.repo)
    };
}

/** owner/repo for the io bridges: jobParams.repo ('owner/name', the workflow
 *  contract) wins over the legacy targetRepository customParam; absent ->
 *  unbound reads/calls and the runtime's configured repo applies. */
function resolveRepoCfg(params, custom) {
    var fromJobParams = repoCfgFromJobParams(params);
    if (fromJobParams) return fromJobParams;
    return repoCfgFromCustom(custom);
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        analystBlock: analystBlock,
        normalizeEnabled: normalizeEnabled,
        resolveEnabled: resolveEnabled,
        resolveDryRun: resolveDryRun,
        resolveMachineAuthor: resolveMachineAuthor,
        resolveOwnerRepo: resolveOwnerRepo,
        resolveRepoCfg: resolveRepoCfg
    };
}
