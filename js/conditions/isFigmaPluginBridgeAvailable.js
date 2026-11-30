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

function extractJson(text) {
    if (text === null || text === undefined) return null;
    var s = String(text).trim();
    if (!s) return null;
    try { return JSON.parse(s); } catch (e) { /* not pure JSON — scan below */ }
    var start = s.indexOf('{');
    var end = s.lastIndexOf('}');
    if (start === -1 || end <= start) return null;
    try { return JSON.parse(s.slice(start, end + 1)); } catch (e) { return null; }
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
