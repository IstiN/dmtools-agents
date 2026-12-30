/**
 * SM transport probe-text helpers (gh-1636 rework) — the ONE shared
 * spelling of the tiny text/array shims every sm runner probe uses, so
 * the sibling runners (autopilotRunner / guestTransplantRunner) never
 * drift apart (the gh-1059 one-shared-resolver rule, transport-spelled).
 *
 * GraalJS constraints: var declarations, plain functions, JSON-safe
 * data — pure leaves, no requires.
 */
'use strict';

// Raw tool response → text (the exec/spawn result spellings: output,
// stdout, or the string itself).
function cliText(res) {
  return String(res && (res.output || res.stdout) || res || '');
}

// A comments payload → the array (JSON text, a bare array, or an
// envelope object carrying .comments/.items).
function parseCommentsArray(raw) {
  if (!raw) {
    return [];
  }
  var parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (Array.isArray(parsed)) {
    return parsed;
  }
  return parsed.comments || parsed.items || [];
}

// The first configured machine login, or null (no machine identity).
function firstMachineLogin(machineLogins) {
  return (Array.isArray(machineLogins) && machineLogins.length) ? machineLogins[0] : null;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        cliText: cliText,
        parseCommentsArray: parseCommentsArray,
        firstMachineLogin: firstMachineLogin
    };
}
