/**
 * dispatchLatch.js — dispatcher-side recent-dispatch visibility latch
 * (pr-2603 sibling-lane race closure).
 *
 * Live evidence (fa pr-2603, 2026-12-03 23:37 UTC): ONE SM tick dispatched
 * TWO rework legs 2 SECONDS apart — the issue-anchored (rework-on-red-ci)
 * and PR-anchored (rework-on-label) lanes both concluded "arm". The second
 * run was cancelled by the concurrency backstop after dispatch — no burn
 * that time, but cancellation is a timing-dependent backstop, not a
 * guarantee, and the cancelled run is dispatch noise.
 *
 * Why the existing layers miss it:
 *   - branchLegGuard (gh-1028) probes runs BY STATUS via the four-status
 *     fan-out. At +2s the twin run is not yet visible in ANY status listing
 *     (GitHub API eventual consistency), so hasActiveLegRunOnBranch
 *     legitimately returns false and both arms dispatch.
 *   - the gh-1540 in-tick latch (workflowDispatch.js) keys branch::leg and
 *     is RESET by initTickState on every tick — sibling arms that execute
 *     under two tick inits inside ONE process (the pr-2603 shape) face a
 *     wiped latch.
 *
 * This module is the missing arbiter: a process-level Map keyed
 * workflowFile + '|' + branch (the same key shape branchLegGuard uses —
 * the gh-1028 single-writer invariant extended over the API
 * eventual-consistency window). triggerWorkflow records the dispatch
 * epoch on the SUCCESS path and consults the latch before the trigger;
 * a dispatch within the grace window is skipped with an explicit
 * grace-reason log line, so the tick's own log always says why.
 *
 * HIT semantics — SINGLE-USE, by design: a within-grace HIT prunes the
 * entry, so the latch suppresses exactly ONE sibling per real dispatch.
 * A later same-tick arm that slips past the consumed entry falls to the
 * existing concurrency backstop (the cancel that already contains the
 * residual race), and the suppressing arm's log line names the grace.
 * The grace window is 90s (dispatchVisibilityGraceMs, 0 = off): long
 * enough to cover run-list consistency lag, short enough that the next
 * tick re-evaluates the lane against the now-visible run — where the
 * ACTIVE probe (branchLegGuard) owns the decision again. Cross-tick races
 * stay covered by that ACTIVE probe + cancellation backstop: each tick is
 * a fresh GraalJS engine, so this Map is process state by construction
 * and NOTHING in the tick init resets it (reset() exists for tests only).
 *
 * Pure module — no IO, no tool globals, JSON-safe data only.
 * GraalJS-clean: var + plain functions.
 */

'use strict';

// The visibility grace default (90s): the eventual-consistency window a
// dispatched run needs before it shows up in the per-status listings the
// gh-1028 probe fans out over. Overridable per project via
// sm.dispatchVisibilityGraceMs (deepMerge-safe; 0 disables the latch).
var DEFAULT_GRACE_MS = 90000;

// Process-level state: key → epoch ms of the last successful dispatch.
// NOT tick state — deliberately never reset by smAgent's initTickState
// (see header: the pr-2603 twin dispatched under two tick inits in one
// process). A new tick process simply starts with a fresh engine.
var dispatchLatchMap = {};

/**
 * The latch key: workflowFile + '|' + branch — the branchLegGuard shape.
 * A falsy branch yields null: dispatches with no branch carrier (jira
 * tickets, local runs) share no head, so the latch must stay inert for
 * them (the gh-1540 no-branch contract).
 */
function dispatchLatchKey(workflowFile, branch) {
  if (!branch) return null;
  return String(workflowFile) + '|' + String(branch);
}

/** Record the epoch of a successful dispatch for key (overwrites). */
function noteDispatch(key, nowMs) {
  if (!key) return;
  dispatchLatchMap[key] = nowMs;
}

/**
 * True when key was dispatched less than graceMs ago — the twin-dispatch
 * window. A HIT prunes the entry (single-use semantics, see header), so
 * the latch fires at most once per recorded dispatch. expiry/absence is
 * a MISS that leaves nothing behind. graceMs <= 0 is always a MISS
 * (the knob-off contract).
 */
function isWithinGrace(key, nowMs, graceMs) {
  var noted = dispatchLatchMap[key];
  if (typeof noted !== 'number' || !(graceMs > 0)) return false;
  var age = nowMs - noted;
  if (age >= 0 && age < graceMs) {
    delete dispatchLatchMap[key];
    return true;
  }
  return false;
}

/** Drop every entry older than graceMs (window maintenance). */
function prune(nowMs, graceMs) {
  var keys = Object.keys(dispatchLatchMap);
  for (var i = 0; i < keys.length; i++) {
    if (nowMs - dispatchLatchMap[keys[i]] >= graceMs) delete dispatchLatchMap[keys[i]];
  }
}

/** Test seam — clear the whole latch (a fresh tick engine in production). */
function reset() { dispatchLatchMap = {}; }

/**
 * The knob: sm.dispatchVisibilityGraceMs (ms, 0 = off). Only an honest
 * number or numeric string is honored; EVERYTHING else — missing, null,
 * '', false, or a non-numeric string — falls back to the default. Fail-safe
 * by construction: the falsy-but-not-undefined family (null / '' / false —
 * the plausible unset spellings via deepMerge in a project config) coerces
 * to 0 = guard OFF, so a typo can never silently disable the race guard.
 * deepMerge-safe: a project config overrides the scalar in place
 * (configLoader.DEFAULTS.sm ships the 90000 default; plain-object recursion
 * keeps the sm siblings).
 */
function graceMsOf(effectiveConfig) {
  var v = effectiveConfig && effectiveConfig.sm && effectiveConfig.sm.dispatchVisibilityGraceMs;
  var n = Number(v);
  return ((typeof v === 'number' || typeof v === 'string') && v !== '' && n >= 0 && n === n)
    ? n : DEFAULT_GRACE_MS;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      DEFAULT_GRACE_MS: DEFAULT_GRACE_MS,
      dispatchLatchKey: dispatchLatchKey,
      noteDispatch: noteDispatch,
      isWithinGrace: isWithinGrace,
      prune: prune,
      reset: reset,
      graceMsOf: graceMsOf
    };
}
