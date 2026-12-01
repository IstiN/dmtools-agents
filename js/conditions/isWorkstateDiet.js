/**
 * Condition script for conditional cliPrompts sections:
 * Returns true when the workstate diet prompt set (pr_rework_v2) is enabled.
 *
 * Keyed on customParams.workstateDiet declared in the agent JSON config:
 *   true  — the rework agent gets the workstate-diet instruction set
 *           (instructions/pr_rework_v2/*: per-lap workstate ledger, provenance
 *           stamps, workstate-first reading diet, once-per-lap full suite)
 *   false/absent — the legacy instruction set (instructions/pr_rework/*)
 *           runs unchanged; this is the default.
 *
 * Consumers opt in per repo via their runner config customParams
 * (e.g. .dmtools/runners/fa-rework.json: "customParams": {"workstateDiet": true})
 * or .dmtools/config.js agentParamPatches. Rollback = flip the flag (or remove it).
 *
 * Self-contained (no require) — the established pattern for condition scripts.
 */

function resolveCustomParams(params) {
    if (params && params.jobParams && params.jobParams.customParams) {
        return params.jobParams.customParams;
    }
    return (params && params.customParams) || {};
}

function action(params) {
    return resolveCustomParams(params).workstateDiet === true;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        resolveCustomParams: resolveCustomParams,
        action: action
    };
}
