/**
 * runAgentPath.js — resolves the unpacked agent-pack root / run-agent.sh path
 * across both the dmtools GraalJS runtime and Node unit tests.
 *
 * In dmtools GraalJS, AgentPackResolver.rewritePathsToPackRoot rewrites the
 * job's cliCommands[0] to the unpacked pack's absolute path
 * (`/…/packs/<agent>-<ver>/scripts/run-agent.sh`), whereas `__dirname` is only
 * bound when nodeCompat is enabled or inside Node.js. Checking cliCommands[0]
 * first guarantees unpacked packs never fall back to `agents/scripts/run-agent.sh`.
 */
function firstCommandString(cliCommands) {
    if (!Array.isArray(cliCommands) || !cliCommands[0]) return '';
    return String(cliCommands[0]).trim();
}

function cliCommandsOf(source) {
    if (!source || typeof source !== 'object') return null;
    if (Array.isArray(source.cliCommands)) return source.cliCommands;
    var jp = source.jp || source.jobParams || source.params;
    return jp && Array.isArray(jp.cliCommands) ? jp.cliCommands : null;
}

function resolveRunAgentScript(source, dirnameVal) {
    var fromCli = firstCommandString(cliCommandsOf(source));
    if (fromCli) return fromCli;
    if (typeof dirnameVal === 'string' && dirnameVal) {
        return dirnameVal.replace(/\/js(?:\/common)?\/?$/, '/scripts/run-agent.sh');
    }
    return 'agents/scripts/run-agent.sh';
}

function resolvePackPrefix(source, dirnameVal, defaultPrefix) {
    var script = resolveRunAgentScript(source, dirnameVal);
    var m = script.match(/^(.*\/)scripts\/run-agent\.sh$/);
    if (m && m[1] !== 'agents/' && m[1] !== './agents/') return m[1];
    return defaultPrefix || '';
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        firstCommandString: firstCommandString,
        cliCommandsOf: cliCommandsOf,
        resolveRunAgentScript: resolveRunAgentScript,
        resolvePackPrefix: resolvePackPrefix
    };
}
