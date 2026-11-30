/**
 * figma_designer — preCliJSAction: stage the Figma launch knobs into the input folder.
 *
 * Runs BEFORE the CLI agent (prompts/figma_designer_prompt.md). The project
 * config (`.dmtools/config.js` → `agentParamPatches.figma_designer`) passes the
 * design target via customParams:
 *
 *   customParams: {
 *     figma: {
 *       designFileKey:   Figma file key to target when the ticket has no Figma link
 *       teamProjectUrl:  team-level Figma URL for top-down resolution
 *       defaultPlatform: desktop | mobile | tablet
 *     }
 *   }
 *
 * `customParams` are a JS-runtime surface, not part of the composed CLI prompt,
 * so the agent could never read them. They are written to a FIXED path
 * (input/figma_designer_params.json) that the prompt and workflow.md name
 * explicitly — same contract as ciAnalystContext.js → input/ci_analyst_params.json.
 *
 * Never fails the run: a missing/empty block simply stages empty strings and the
 * agent falls back to the ticket link / the open bridge file as documented.
 *
 * GraalJS-compatible: var declarations, plain functions, no arrow functions,
 * no template literals, no Node APIs. Globals: file_write.
 */

var FIGMA_PARAMS_TARGET = 'input/figma_designer_params.json';
var ciAnalystParams = require('./common/ciAnalystParams.js');

var PLATFORMS = ['desktop', 'mobile', 'tablet'];

/** Non-empty trimmed string or '' — keeps the staged JSON predictable. */
function cleanString(value) {
    if (value === null || value === undefined) return '';
    return String(value).trim();
}

/** Unknown/empty platform falls back to the documented default. */
function normalizePlatform(value) {
    var p = cleanString(value).toLowerCase();
    for (var i = 0; i < PLATFORMS.length; i++) {
        if (PLATFORMS[i] === p) return p;
    }
    return 'desktop';
}

function buildFigmaParams(customParams) {
    var figma = (customParams && customParams.figma) || {};
    return {
        designFileKey: cleanString(figma.designFileKey),
        teamProjectUrl: cleanString(figma.teamProjectUrl),
        defaultPlatform: normalizePlatform(figma.defaultPlatform)
    };
}

function action(params) {
    var custom = ciAnalystParams.resolveCustomParams(params, typeof customParams !== 'undefined' ? customParams : undefined);
    var figmaParams = buildFigmaParams(custom);
    file_write({ path: FIGMA_PARAMS_TARGET, content: JSON.stringify(figmaParams, null, 2) + '\n' });
    console.log('figma_designer: staged ' + FIGMA_PARAMS_TARGET +
        ' (designFileKey=' + (figmaParams.designFileKey || '<ticket/open file>') +
        ', defaultPlatform=' + figmaParams.defaultPlatform + ')');
    return true;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        action: action,
        buildFigmaParams: buildFigmaParams,
        normalizePlatform: normalizePlatform,
        FIGMA_PARAMS_TARGET: FIGMA_PARAMS_TARGET
    };
}
