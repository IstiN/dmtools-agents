/**
 * Condition script for conditional cliPrompts sections:
 * Returns true when the local DMTools Figma plugin bridge is running AND the
 * Figma desktop development plugin is connected to it — i.e. when
 * `figma_execute_actions` can actually edit the open Figma file.
 *
 * Probes `dmtools figma_plugin_status` (the status tool shipped with the
 * canvas-editing bridge) and inspects `pluginConnected`. Any failure —
 * dmtools too old (unknown tool), bridge not started, plugin panel closed,
 * token missing — yields false so the agent falls back to the read-only
 * Figma REST workflow instead of crashing mid-design.
 *
 * Used in agent JSON configs:
 *   {
 *     "id": "figmaBridge",
 *     "prompt": "./agents/instructions/figma_designer/figma_bridge_actions.md",
 *     "condition": "agents/js/conditions/isFigmaPluginBridgeAvailable.js"
 *   }
 *
 * No require: condition scripts stay self-contained.
 */

var STATUS_COMMAND = 'dmtools figma_plugin_status';

function tryParse(s) {
    try { return JSON.parse(s); } catch (e) { return undefined; }
}

/**
 * Accepts pure JSON or the outermost `{...}` embedded in log noise; null when nothing parses.
 */
function extractJson(text) {
    var s = text === null || text === undefined ? '' : String(text).trim();
    var whole = tryParse(s);
    if (whole !== undefined) return whole;
    var start = s.indexOf('{');
    var end = s.lastIndexOf('}');
    if (start === -1 || end <= start) return null;
    var embedded = tryParse(s.slice(start, end + 1));
    return embedded === undefined ? null : embedded;
}

function isPluginConnected(status) {
    return !!(status && status.pluginConnected === true && status.running !== false);
}

function probeStatus() {
    var out = cli_execute_command({ command: STATUS_COMMAND });
    return extractJson(out);
}

function isFigmaPluginBridgeAvailable() {
    try {
        return isPluginConnected(probeStatus());
    } catch (e) {
        return false;
    }
}

function action() {
    // Intentionally ignores params/workingDirectory: the probe is a cwd-independent loopback check.
    return isFigmaPluginBridgeAvailable();
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        action: action,
        isFigmaPluginBridgeAvailable: isFigmaPluginBridgeAvailable,
        extractJson: extractJson,
        isPluginConnected: isPluginConnected
    };
}
