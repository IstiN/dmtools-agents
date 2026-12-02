/**
 * tokenBurnEval — pure evaluation frame for the token-burn defender.
 *
 * Implements predicates.md §0: group factory legs by the run-name key,
 * join each concluded run to its factory-data token row, and expose the
 * per-(key, legType) observation lists the predicates walk for strikes.
 * NO durable state: consecutive-ness is derived from run history on every
 * tick (the ci-heal trick), so this module is a pure function of its input.
 *
 * Frame rules (predicates.md §0 + observables.md):
 *   key       = displayTitle first token ('gh-<n>' / 'pr-<n>'; U2)
 *   rowKey    = 'issue-<n>' / 'pr-<n>' (the agents-tokens.json map keys; U5)
 *   legType   = matched token row's `leg` ONLY — never the run-title tail,
 *               which renders raw template junk (U3)
 *   evaluated = concluded runs only (conclusion ∈ success|failure|timed_out;
 *               cancelled/queued/in_progress never count NOR reset — FP §4)
 *   run↔row   = row `at` ∈ [runEnd − rowWindowBeforeMinutes, runEnd + grace],
 *               closest-`at` row wins (grace absorbs row landing lag)
 *
 * GraalJS-compatible: var/plain functions, no Node APIs, JSON-safe data.
 * No dmtools globals — everything arrives as plain arguments.
 */

'use strict';

var CONCLUDED_CONCLUSIONS = { success: true, failure: true, timed_out: true };
var RED_CONCLUSIONS = { failure: true, timed_out: true };
// Time/field primitives + the row normalizer live in their own module (the
// module-size ratchet); these aliases keep every call site untouched.
var tokenBurnEvalRows = require('./tokenBurnEvalRows.js');
var parseMs = tokenBurnEvalRows.parseMs;
var rowAtMs = tokenBurnEvalRows.rowAtMs;
var firstDefined = tokenBurnEvalRows.firstDefined;
var normalizeRow = tokenBurnEvalRows.normalizeRow;
var normalizedRowsSorted = tokenBurnEvalRows.normalizedRowsSorted;
var DEFAULT_ROW_WINDOW_BEFORE_MINUTES = 2;
var DEFAULT_GRACE_MINUTES = 15;
var DEFAULT_WORKFLOW_FILE = 'ai-teammate.yml';
var MS_PER_MINUTE = 60000;

/** gh-N / pr-N keys only — anything else cannot join rows (MINOR-3). */
function evalFrameKeyValid(key) {
    return keyKind(key) !== null;
}

// ── key / row-key shapes ─────────────────────────────────────────────────────

/** The run key from the run display title. Contract U2: the title's FIRST
 * whitespace token is the key («pr-1530 · review»). Tolerance for the
 * dispatch-title formats that carry the key deeper («teammate: workflow
 * dispatch # · pr-1573 review» — the factory lanes name their runs with a
 * leg prefix): when the first token is not key-shaped, scan the tokens for
 * the first gh-N/pr-N shaped one; null when neither — the run cannot join
 * anything and is dropped downstream (keyKind returns null either way). */
function keyOf(displayTitle) {
    var text = String(displayTitle == null ? '' : displayTitle).trim();
    if (!text) return null;
    var tokens = text.split(/\s+/);
    var first = tokens[0] || '';
    if (/^(gh|pr)-\d+$/.test(first)) return first;
    for (var i = 1; i < tokens.length; i++) {
        var m = /^(gh|pr)-\d+$/.exec(tokens[i]);
        if (m) return m[0];
    }
    return null;
}

/** 'gh-123' → 'issue' (dev legs arm on issues), 'pr-45' → 'pr', else null. */
function keyKind(key) {
    if (/^gh-\d+$/.test(String(key || ''))) return 'issue';
    if (/^pr-\d+$/.test(String(key || ''))) return 'pr';
    return null;
}

/** Numeric tail of a run-name key: 'gh-123' → 123, 'pr-45' → 45, else null. */
function numberFromKey(key) {
    var m = /^([a-z]+)-(\d+)$/.exec(String(key || ''));
    return m ? parseInt(m[2], 10) : null;
}

/** agents-tokens.json map key for a run-name key (U5): gh-N → issue-N. */
function rowKeyFor(key) {
    var kind = keyKind(key);
    if (kind === 'issue') return 'issue-' + numberFromKey(key);
    if (kind === 'pr') return key;
    return null;
}

// ── time helpers ─────────────────────────────────────────────────────────────

function runStartedMs(run) {
    return parseMs(run && run.createdAt);
}

/** Run end = updatedAt when present (conclusion time), else createdAt. */
function runEndedMs(run) {
    var ended = parseMs(run && run.updatedAt);
    if (ended !== null) return ended;
    return parseMs(run && run.createdAt);
}

function durationMinutes(startedMs, endedMs) {
    if (startedMs === null || endedMs === null || endedMs < startedMs) return 0;
    return (endedMs - startedMs) / MS_PER_MINUTE;
}

// ── run normalization / filtering ────────────────────────────────────────────

/** The workflow FILENAME of one bridge run record — the scope-guard key.
 *
 * Fix round 2 (live-bridge integration): the real dmtools bridge returns
 * RAW GitHub REST records where `name` is the RUN TITLE (`"gh-123 · ${ …"`
 * raw template junk) and the workflow file lives in `path`
 * (`.github/workflows/ai-teammate.yml`). Deriving the scope field from
 * `name` made runInScope fail for EVERY live run → defender blind.
 *
 * Derivation (fail-closed): `path` basename first (any directory prefix
 * stripped); `name` only as a filename-shaped fallback (`*.yml`/`*.yaml`
 * — the legacy fixture shape); when neither yields a filename-shaped
 * value the result is null = UNKNOWN, and runInScope DROPS the run. */
function runWorkflowName(raw) {
    var path = raw && raw.path !== undefined && raw.path !== null ? String(raw.path) : '';
    if (path) {
        var base = path.replace(/^.*\//, '');
        if (/\.(ya?ml)$/.test(base)) return base;
    }
    var name = firstDefined(raw.name, raw.workflowName, raw.workflow_name, null);
    if (name && /\.(ya?ml)$/.test(String(name))) return String(name);
    return null; // UNKNOWN → runInScope drops (never fail-open)
}

function isConcluded(conclusion) {
    return CONCLUDED_CONCLUSIONS[String(conclusion)] === true;
}

/** failure/timed_out — the P6 population (success is NOT red). */
function isRed(conclusion) {
    return RED_CONCLUSIONS[String(conclusion)] === true;
}

/** Normalize one bridge run record (snake_case and camelCase variants). */
function normalizeRun(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var key = keyOf(firstDefined(raw.displayTitle, raw.display_title, raw.title, null));
    if (!key) return null; // no key → cannot join anything; drop
    return {
        id: firstDefined(raw.id, raw.databaseId, raw.database_id, null),
        key: key,
        displayTitle: String(firstDefined(raw.displayTitle, raw.display_title, raw.title, '')),
        conclusion: firstDefined(raw.conclusion, null),
        status: firstDefined(raw.status, null),
        event: firstDefined(raw.event, null),
        workflowName: runWorkflowName(raw),
        headBranch: firstDefined(raw.headBranch, raw.head_branch, null),
        createdAt: firstDefined(raw.createdAt, raw.created_at, null),
        updatedAt: firstDefined(raw.updatedAt, raw.updated_at, null),
        url: firstDefined(raw.htmlUrl, raw.html_url, raw.url, null)
    };
}

/** The workflow-exclusion FP guard (@fa sessions, chaos drills). */
function isExcludedWorkflow(name, cfg) {
    var excluded = (cfg && cfg.excludeWorkflows) || [];
    for (var i = 0; i < excluded.length; i++) {
        if (name === String(excluded[i])) return true;
    }
    return false;
}

/** The monitored workflow match (exact .yml name or the bare stem). */
function matchesMonitoredWorkflow(name, cfg) {
    var monitored = String((cfg && cfg.workflowFile) || DEFAULT_WORKFLOW_FILE);
    return name === monitored || name === monitored.replace(/\.yml$/, '');
}

/** FP guard 'session-only @fa legs': keep the monitored workflow only.
 * A run without a workflow name is dropped (fail-closed — the guard would
 * otherwise void to API-level scoping alone); runs from other workflows
 * must be in excludeWorkflows. An empty/absent workflowFile config keeps
 * the default (MINOR-3: patching '' must not void the guard). */
function runInScope(run, cfg) {
    var name = String(run.workflowName || '');
    if (!name) return false;
    if (isExcludedWorkflow(name, cfg)) return false;
    return matchesMonitoredWorkflow(name, cfg);
}

/** Runs without a computable lookback bound stay in the frame (the guard is
 *  a noise bound, not a contract: no cfg limit / no tick time). */
function lookbackUnbounded(cfg, nowMs) {
    return !(cfg && cfg.maxRunAgeDays) || nowMs === null || nowMs === undefined;
}

/** Drop runs older than the lookback window (noise bound). */
function runWithinLookback(run, cfg, nowMs) {
    if (lookbackUnbounded(cfg, nowMs)) return true;
    var ended = runEndedMs(run);
    if (ended === null) return true;
    return (nowMs - ended) <= (cfg.maxRunAgeDays) * 24 * 60 * MS_PER_MINUTE;
}

/** The run passes the frame guards (gh-/pr- key, concluded, scoped, recent). */
function frameRunAccepted(run, cfg, nowMs) {
    if (!evalFrameKeyValid(run.key)) return false;  // MINOR-3: gh-/pr- keys only
    if (!isConcluded(run.conclusion)) return false; // FP guard: active legs
    if (!runInScope(run, cfg)) return false;        // FP guard: @fa / chaos
    if (!runWithinLookback(run, cfg, nowMs)) return false;
    return true;
}

/** Dedup id: the run id, or an index fallback for id-less runs. */
function runDedupeId(run, index) {
    return String(run.id === null || run.id === undefined ? 'idx-' + index : run.id);
}

/** Concluded + scoped + lookback-bounded runs, normalized, id-deduped.
 * Only gh-N / pr-N run-name keys enter the frame (MINOR-3): any other
 * first-token shape can never join rows or postconditions and would
 * fabricate junk P4b strikes. */
function scopedRuns(rawRuns, cfg, nowMs) {
    var seen = {};
    var out = [];
    var list = Array.isArray(rawRuns) ? rawRuns : [];
    for (var i = 0; i < list.length; i++) {
        var run = normalizeRun(list[i]);
        if (!run) continue;
        if (!frameRunAccepted(run, cfg, nowMs)) continue;
        var dedupeId = runDedupeId(run, i);
        if (seen[dedupeId]) continue;
        seen[dedupeId] = true;
        out.push(run);
    }
    return out;
}

// ── token-row normalization / join ───────────────────────────────────────────

/** The raw rows for one key: the rowKeyFor spelling wins when present. */
function rawRowsFor(rowsMap, key) {
    if (!rowsMap || typeof rowsMap !== 'object') return null;
    var rowKey = rowKeyFor(key);
    if (rowKey !== null && rowsMap[rowKey] !== undefined) return rowsMap[rowKey];
    return rowsMap[key];
}

/** Rows for one run-name key out of the factory-data map (both spellings). */
function rowsFor(rowsMap, key) {
    return normalizedRowsSorted(rawRowsFor(rowsMap, key));
}

/** The join window's grace half in ms. */
function joinGraceMs(cfg) {
    return ((cfg && cfg.graceMinutes) || DEFAULT_GRACE_MINUTES) * MS_PER_MINUTE;
}

/** The join window's before half in ms (a junk/negative cfg keeps the default). */
function joinBeforeMs(cfg) {
    var beforeCfg = cfg ? cfg.rowWindowBeforeMinutes : undefined;
    return (typeof beforeCfg === 'number' && beforeCfg >= 0
        ? beforeCfg : DEFAULT_ROW_WINDOW_BEFORE_MINUTES) * MS_PER_MINUTE;
}

/** Row `at` inside the join window [end − before, end + grace]. */
function rowInWindow(row, endedMs, cfg) {
    var at = rowAtMs(row);
    if (at === null || endedMs === null) return false;
    return at >= (endedMs - joinBeforeMs(cfg)) && at <= (endedMs + joinGraceMs(cfg));
}

/** Closest-to-run-end row inside the join window, or null. */
function matchRow(rows, endedMs, cfg) {
    var best = null;
    var bestDelta = null;
    for (var i = 0; i < rows.length; i++) {
        if (!rowInWindow(rows[i], endedMs, cfg)) continue;
        var delta = Math.abs(rowAtMs(rows[i]) - endedMs);
        if (bestDelta === null || delta < bestDelta) {
            best = rows[i];
            bestDelta = delta;
        }
    }
    return best;
}

// ── frame assembly ───────────────────────────────────────────────────────────

/** One evaluated run: its normalized record + the joined row + derived times. */
function buildObservation(run, rows, cfg) {
    var startedMs = runStartedMs(run);
    var endedMs = runEndedMs(run);
    var row = matchRow(rows, endedMs, cfg);
    return {
        run: run,
        row: row,                       // null → P4b candidate (row missing)
        legType: row ? String(row.leg || '') : null, // U3: leg from row ONLY
        startedMs: startedMs,
        endedMs: endedMs,
        durationMinutes: durationMinutes(startedMs, endedMs),
        url: run.url
    };
}

/** Observations oldest → newest by run end (stable for streak walks). */
function buildKeyFrame(run, key, rowsMap, cfg) {
    var rows = rowsFor(rowsMap, key);
    return {
        key: key,
        kind: keyKind(key),
        number: numberFromKey(key),
        rows: rows,
        runs: [buildObservation(run, rows, cfg)]
    };
}

/** Merge one run into an existing key frame (keeps oldest→newest order). */
function appendRun(frame, run, cfg) {
    frame.runs.push(buildObservation(run, frame.rows, cfg));
    frame.runs.sort(function (a, b) {
        var ae = a.endedMs === null ? 0 : a.endedMs;
        var be = b.endedMs === null ? 0 : b.endedMs;
        return ae - be;
    });
    return frame;
}

/** History depth per key (ci-heal's -L FAIL_STREAK parity): keep only the
 * newest evalWindowRuns runs; rows stay full (P4a walks the row list). */
function trimToEvalWindow(frame, cfg) {
    var window = cfg && cfg.evalWindowRuns;
    if (typeof window === 'number' && window > 0 && frame.runs.length > window) {
        frame.runs = frame.runs.slice(frame.runs.length - window);
    }
    return frame;
}

/**
 * Build the full evaluation frame.
 * @param {Object} input  { runs: raw bridge list, rowsMap: factory-data map,
 *                          cfg: defender config, nowMs: epoch ms }
 * @returns {Object} { nowMs, cfg, keys: {key → keyFrame}, keyList: [key] }
 */
function buildFrame(input) {
    var runs = scopedRuns(input.runs, input.cfg, input.nowMs);
    var frames = {};
    var keyList = [];
    for (var i = 0; i < runs.length; i++) {
        var key = runs[i].key;
        if (!frames[key]) {
            frames[key] = buildKeyFrame(runs[i], key, input.rowsMap, input.cfg);
            keyList.push(key);
        } else {
            appendRun(frames[key], runs[i], input.cfg);
        }
        trimToEvalWindow(frames[key], input.cfg);
    }
    return { nowMs: input.nowMs, cfg: input.cfg, keys: frames, keyList: keyList };
}

// ── streak machinery (predicates.md §0 + ordering §5) ────────────────────────

/**
 * Consecutive-violation streak at the HEAD of an oldest→newest observation
 * list: walk newest → oldest counting violations, stop at the first
 * non-violation. A landed observation stops the walk (the landing reset,
 * §5.2); cancelled/queued runs never entered the list at all (§0), so they
 * neither count nor reset (FP guard 5).
 */
function streakOf(observations, isViolation) {
    var streak = 0;
    for (var i = observations.length - 1; i >= 0; i--) {
        if (isViolation(observations[i])) streak++;
        else break;
    }
    return streak;
}

/** The newest observation of a pair, or null when the pair is empty. */
function latestObservation(observations) {
    if (!observations || observations.length === 0) return null;
    return observations[observations.length - 1];
}

/** The newest `n` observations of a pair (latest last), oldest → newest. */
function latestObservations(observations, n) {
    if (!observations || observations.length === 0) return [];
    return observations.slice(Math.max(0, observations.length - n));
}

// ── exports ──────────────────────────────────────────────────────────────────

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        keyOf: keyOf,
        keyKind: keyKind,
        numberFromKey: numberFromKey,
        rowKeyFor: rowKeyFor,
        parseMs: parseMs,
        runStartedMs: runStartedMs,
        runEndedMs: runEndedMs,
        durationMinutes: durationMinutes,
        rowAtMs: rowAtMs,
        isConcluded: isConcluded,
        isRed: isRed,
        normalizeRun: normalizeRun,
        runInScope: runInScope,
        scopedRuns: scopedRuns,
        normalizeRow: normalizeRow,
        rowsFor: rowsFor,
        rowInWindow: rowInWindow,
        matchRow: matchRow,
        buildObservation: buildObservation,
        buildFrame: buildFrame,
        streakOf: streakOf,
        latestObservation: latestObservation,
        latestObservations: latestObservations,
        CONCLUDED_CONCLUSIONS: CONCLUDED_CONCLUSIONS,
        RED_CONCLUSIONS: RED_CONCLUSIONS
    };
}
