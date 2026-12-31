/**
 * Condition script for conditional cliPrompts sections:
 * Returns true when `.dmtools/agent-memory-appendix.md` has been materialized
 * by the leg's preCli setup (`js/common/agentMemorySync.js`) across ALL CLI
 * providers (`fa`, `claude-code`, `copilot`, `cursor`, `kimi`, `codemie`), so
 * every leg deterministically receives tag-matched `review-watch` /
 * `dev-self-check` / `test-gap` lessons up front without relying on keyword guesses.
 * Self-contained (no require) — matches `isCodeGraphAvailable.js` and
 * `isDevelopmentModePlan.js`.
 */

function appendixRuntimePath() {
    return '.dmtools/agent-memory-appendix.md';
}

function readTargetWorkingDirFile() {
    if (typeof file_exists !== 'function') return '';
    try {
        if (!file_exists({ path: '.dmtools-target-workingdir' })) return '';
        var wd = file_read({ path: '.dmtools-target-workingdir' });
        return wd ? String(wd).trim() : '';
    } catch (e) {
        return '';
    }
}

function resolveWorkingDir(params) {
    var fromMarker = readTargetWorkingDirFile();
    if (fromMarker) return fromMarker;
    var paramDir = params && typeof params.workingDirectory === 'string' ? params.workingDirectory.trim() : '';
    return paramDir;
}

function resolveProviderName(params) {
    var envMap = params && params.envVariables;
    if (envMap && envMap.AI_AGENT_PROVIDER) {
        return String(envMap.AI_AGENT_PROVIDER).trim().toLowerCase();
    }
    try {
        var out = cli_execute_command({ command: 'printf "%s" "${AI_AGENT_PROVIDER:-}"' });
        return String(out || '').trim().toLowerCase();
    } catch (e) {
        return '';
    }
}

function appendixFileReadable(path) {
    try {
        var content = file_read({ path: path });
        return typeof content === 'string' && content.trim().length > 0;
    } catch (e) {
        return false;
    }
}

function isAgentMemoryAppendixActive(params) {
    var wd = resolveWorkingDir(params);
    var fullPath = wd ? (wd + '/' + appendixRuntimePath()) : appendixRuntimePath();
    return appendixFileReadable(fullPath);
}

function action(params) {
    return isAgentMemoryAppendixActive(params);
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        action: action,
        appendixRuntimePath: appendixRuntimePath,
        resolveWorkingDir: resolveWorkingDir,
        isAgentMemoryAppendixActive: isAgentMemoryAppendixActive,
        resolveProviderName: resolveProviderName
    };
}
