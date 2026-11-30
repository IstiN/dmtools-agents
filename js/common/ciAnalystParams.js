/**
 * CI Analyst — customParams/dryRun resolution primitives shared by the
 * context-staging preCliJSAction (ciAnalystContext.js) and the issue-filing
 * postJSAction (ciAnalystPost.js).
 *
 * Pure: no requires and no engine globals — the caller passes its realm's
 * injected `customParams` global (undefined when the engine did not inject
 * one), so the module behaves identically under dmtools, the unit-test
 * harness, and instrumented coverage runs.
 *
 * GraalJS-compatible: var declarations, plain functions, no arrow functions,
 * no template literals, no Node APIs.
 */

/** customParams live on jobParams in JSRunner runs and as a top-level global
 *  in CliAgent runs — resolve both (postBugCreation.js pattern). */
function resolveCustomParams(params, globalCustomParams) {
    if (params && params.jobParams && params.jobParams.customParams) return params.jobParams.customParams;
    if (params && params.customParams) return params.customParams;
    if (globalCustomParams) return globalCustomParams;
    return {};
}

/** dryRun arrives as a boolean or a string flag — normalize to a real boolean. */
function normalizeDryRun(value) {
    if (value === true) return true;
    if (value === false || value === null || value === undefined || value === '') return false;
    return String(value).toLowerCase() === 'true';
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        resolveCustomParams: resolveCustomParams,
        normalizeDryRun: normalizeDryRun
    };
}
