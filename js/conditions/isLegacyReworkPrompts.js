/**
 * Condition script for conditional cliPrompts sections:
 * Returns true when the LEGACY pr_rework prompt set should run (default).
 *
 * The negated counterpart of isWorkstateDiet.js: true unless
 * customParams.workstateDiet === true. Keeping this as an explicit separate
 * script (rather than a negated reference) matches the self-contained
 * condition-script pattern — every cliPrompts entry names exactly one file.
 */

function resolveCustomParams(params) {
    if (params && params.jobParams && params.jobParams.customParams) {
        return params.jobParams.customParams;
    }
    return (params && params.customParams) || {};
}

function action(params) {
    return resolveCustomParams(params).workstateDiet !== true;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        resolveCustomParams: resolveCustomParams,
        action: action
    };
}
