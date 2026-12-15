/**
 * tokenBurnEval — pure evaluation frame for the token-burn defender.
 *
 * Runs are grouped into ISSUE+PR FAMILY entities (D2): the entity key is the
 * anchor issue `gh-N` when known, else the standalone `pr-M`. A `pr-M` run
 * joins family `gh-N` when its PR's headBranch matches `devBranchPrefix + N`
 * (default `ai/gh-`); a manual PR with no resolvable family stays its own
 * entity — never dropped. Every observation keeps its SOURCE key (gh-N /
 * pr-M, D2) and joins token rows via its own rowKeyFor spelling.
 *
 * The window is per (entity, legType) (D3): evalWindowRuns trims EACH leg
 * type's slice independently to its newest N observations — one type's legs
 * can no longer dilute or bump out another type's streak evidence. Rowless
 * runs form their own `__untyped__` slice, windowed independently.
 *
 * NO calendar bound exists (D1 — the time lookback was removed): the noise
 * lever is the LIFECYCLE guard (D4) — a closed entity (anchor issue closed
 * AND no open family PR; standalone PR not open) never flags, an alive
 * entity counts leg history of any age. entityLifecycle() is the pure
 * helper; the issue-state probe result arrives as an argument.
 *
 * Frame rules (predicates.md §0 + observables.md):
 *   key       = displayTitle first token ('gh-<n>' / 'pr-<n>'; U2)
 *   rowKey    = 'issue-<n>' / 'pr-<n>' (the agents-tokens.json map keys; U5)
 *   legType   = matched token row's `leg` ONLY — never the run-title tail,
 *               which renders raw template junk (U3)
 *   evaluated = concluded runs only (conclusion ∈ success|failure|timed_out;
 *               cancelled/queued/in_progress never count NOR reset — FP §4)
 *   run↔row   = rows carrying `runId` join their run DIRECTLY (gh-1615 —
 *               the publish-time `at` vs post-tail `endedAt` race is gone);
 *               legacy runId-less rows keep the timestamp window:
 *               row `at` ∈ [runEnd − rowWindowBeforeMinutes, runEnd + grace],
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
// gh-1615: 2 missed every long-post-tail leg (the row publishes at the
// leg's own post step while `endedAt` waits for ALL post steps — the live
// case landed 29 s outside). 10 absorbs the verdict/registry/resolve
// tail; deterministic runId rows bypass the window entirely.
var DEFAULT_ROW_WINDOW_BEFORE_MINUTES = 10;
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

/** The run passes the frame guards (gh-/pr- key, concluded, scoped).
 *  NO calendar bound: the lifecycle guard (entityLifecycle) is the noise
 *  lever — an alive entity counts leg history of ANY age (a returned-to-work
 *  draft legitimately burns for a week+; the removed day-based knob was the
 *  wrong lever and is gone). */
function frameRunAccepted(run, cfg) {
    if (!evalFrameKeyValid(run.key)) return false;  // MINOR-3: gh-/pr- keys only
    if (!isConcluded(run.conclusion)) return false; // FP guard: active legs
    if (!runInScope(run, cfg)) return false;        // FP guard: @fa / chaos
    return true;
}

/** Dedup id: the run id, or an index fallback for id-less runs. */
function runDedupeId(run, index) {
    return String(run.id === null || run.id === undefined ? 'idx-' + index : run.id);
}

/** Concluded + scoped runs, normalized, id-deduped.
 * Only gh-N / pr-N run-name keys enter the frame (MINOR-3): any other
 * first-token shape can never join rows or postconditions and would
 * fabricate junk P4b strikes. `nowMs` stays an accepted (unused) argument —
 * the frame still stamps it for P4b's grace walk downstream. */
function scopedRuns(rawRuns, cfg, nowMs) {
    void nowMs;
    var seen = {};
    var out = [];
    var list = Array.isArray(rawRuns) ? rawRuns : [];
    for (var i = 0; i < list.length; i++) {
        var run = normalizeRun(list[i]);
        if (!run) continue;
        if (!frameRunAccepted(run, cfg)) continue;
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

// ── deterministic runId join (gh-1615) ───────────────────────────────────────
// The producer stamps `at` at publish time while GitHub stamps run `endedAt`
// only after ALL post steps finish — a long-post-tail leg's row lands outside
// any fixed window and the run reads rowless (false P4b). Rows published with
// a `runId` (the leg's own workflow run id) therefore join their run
// DIRECTLY; the timestamp window stays only as the fallback for legacy rows.

/** The run's id as a string ('' when the run record carries none). */
function runIdOf(run) {
    var id = run ? run.id : null;
    return (id === null || id === undefined) ? '' : String(id);
}

/** The row's runId as a string ('' for legacy rows — absent/blank). */
function rowRunIdOf(row) {
    var id = row ? row.runId : null;
    return (id === null || id === undefined || id === '') ? '' : String(id);
}

/** runId-first join: among the rows published for THIS run's id the newest
 *  `at` wins; with no such row the timestamp window applies to the legacy
 *  (runId-less) rows only — a foreign run's deterministic row must never be
 *  stolen into another run's window. Runs without an id skip straight to
 *  the legacy fallback. */
function matchRowForRun(rows, run, cfg) {
    var runId = runIdOf(run);
    var best = null;
    var i;
    if (runId) {
        for (i = 0; i < rows.length; i++) {
            if (rowRunIdOf(rows[i]) !== runId) continue;
            if (best === null || rowAtMs(rows[i]) >= rowAtMs(best)) best = rows[i];
        }
        if (best !== null) return best;
    }
    var legacy = [];
    for (i = 0; i < rows.length; i++) {
        if (rowRunIdOf(rows[i]) === '') legacy.push(rows[i]);
    }
    return matchRow(legacy, runEndedMs(run), cfg);
}

// ── frame assembly (issue+PR family entities) ───────────────────────────────

/** One evaluated run: its normalized record + the joined row + derived times.
 *  `sourceKey` is the run-name key the observation came from (gh-N / pr-M) —
 *  a family entity's observations keep their own source keys (D2) while the
 *  frame groups them under the family anchor. */
function buildObservation(run, rows, cfg) {
    var startedMs = runStartedMs(run);
    var endedMs = runEndedMs(run);
    var row = matchRowForRun(rows, run, cfg);
    return {
        run: run,
        sourceKey: run.key,
        row: row,                       // null → P4b candidate (row missing)
        legType: row ? String(row.leg || '') : null, // U3: leg from row ONLY
        startedMs: startedMs,
        endedMs: endedMs,
        durationMinutes: durationMinutes(startedMs, endedMs),
        url: run.url
    };
}

/** A PR record's head ref (headRefName / head.ref / head_ref spellings). */
function headRefOf(pr) {
    if (!pr) return null;
    var ref = pr.headRefName || (pr.head && pr.head.ref) || pr.head_ref;
    return ref ? String(ref) : null;
}

function regexEscape(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The family entity key for a run-name key (D2): gh-N IS its own family
 *  (the anchor issue); pr-M joins family gh-N when its PR's headBranch
 *  matches devBranchPrefix + N (default 'ai/gh-'); a pr-M with no
 *  resolvable family stays a standalone entity — never dropped. */
function familyKeyOf(key, prIndex, cfg) {
    /** pr-M's PR record from the index (byNumber holds string AND number keys). */
    function prRecordFor(number) {
        return prIndex && prIndex.byNumber
            ? (prIndex.byNumber[String(number)] || prIndex.byNumber[number]) : null;
    }
    /** The family anchor number a PR head ref joins (devBranchPrefix + N), or null. */
    function familyNumberFromHead(head) {
        if (!head) return null;
        var prefix = String((cfg && cfg.devBranchPrefix) || 'ai/gh-');
        var m = new RegExp('^' + regexEscape(prefix) + '(\\d+)$').exec(head);
        return m ? m[1] : null;
    }
    var kind = keyKind(key);
    if (kind === 'issue') return key;
    if (kind !== 'pr') return null;
    var number = familyNumberFromHead(headRefOf(prRecordFor(numberFromKey(key))));
    return number ? 'gh-' + number : key; // standalone pr entity (manual PR / no branch match)
}

/** A fresh entity frame for the family anchor: members keep their own
 *  source keys (sourceKeys) and join rows via THEIR rowKeyFor spelling —
 *  gh-N legs read issue-N rows, member pr-M legs read pr-M rows. */
function buildEntityFrame(entityKey, run, rowsMap, cfg) {
    return {
        key: entityKey,
        kind: keyKind(entityKey),
        number: numberFromKey(entityKey),
        sourceKeys: [run.key],
        rows: [],
        runs: [buildObservation(run, rowsFor(rowsMap, run.key), cfg)]
    };
}

/** Merge one run into its entity frame (keeps oldest→newest order). */
function appendRun(frame, run, rowsMap, cfg) {
    if (frame.sourceKeys.indexOf(run.key) === -1) frame.sourceKeys.push(run.key);
    frame.runs.push(buildObservation(run, rowsFor(rowsMap, run.key), cfg));
    frame.runs.sort(function (a, b) {
        var ae = a.endedMs === null ? 0 : a.endedMs;
        var be = b.endedMs === null ? 0 : b.endedMs;
        return ae - be;
    });
    return frame;
}

/** The entity's row list: the union of every member source key's rows,
 *  oldest → newest by `at` (P4a walks this per-leg list across the family).
 *  `epochMs` (closed-issue epoch mute) drops rows stamped BEFORE the epoch;
 *  the per-row slicing decision lives in the inner keepsRowOf below. The
 *  shared rowsMap itself is NEVER filtered (other entities need it intact —
 *  owner Q2: per-entity observation slicing only). */
function rowsUnionFor(sourceKeys, rowsMap, epochMs) {
    /** TRUE when one row survives THIS entity's epoch slice: with no epoch
     *  in force (null/undefined) every row keeps; an untimeable row cannot
     *  prove itself post-epoch and a row stamped BEFORE the epoch is
     *  pre-epoch evidence — both are dropped. */
    function keepsRowOf(row) {
        if (epochMs !== null && epochMs !== undefined) {
            var at = rowAtMs(row);
            if (at === null || at < epochMs) return false;
        }
        return true;
    }
    var rows = [];
    for (var i = 0; i < sourceKeys.length; i++) {
        var keyRows = rowsFor(rowsMap, sourceKeys[i]) || [];
        for (var r = 0; r < keyRows.length; r++) {
            if (keepsRowOf(keyRows[r])) rows.push(keyRows[r]);
        }
    }
    rows.sort(function (a, b) {
        var aa = rowAtMs(a) === null ? 0 : rowAtMs(a);
        var bb = rowAtMs(b) === null ? 0 : rowAtMs(b);
        return aa - bb;
    });
    return rows;
}

/** History depth per (entity, legType) (D3): evalWindowRuns applies AFTER
 *  the legType split — each type slice keeps its own newest N observations
 *  (a dev streak can no longer be diluted/bumped out by a review flood);
 *  rowless runs form their own '__untyped__' slice, windowed independently. */
function trimPerLegType(frame, cfg) {
    /** runs grouped by legType ('__untyped__' for rowless); first-seen order kept. */
    function slicesByLegType(runs) {
        var slices = {};
        var order = [];
        for (var i = 0; i < runs.length; i++) {
            var leg = runs[i].legType === null ? '__untyped__' : String(runs[i].legType);
            if (!slices[leg]) {
                slices[leg] = [];
                order.push(leg);
            }
            slices[leg].push(runs[i]);
        }
        return { slices: slices, order: order };
    }
    /** The slice's newest `window` observations, order preserved. */
    function newestOf(slice) {
        return slice.length > window ? slice.slice(slice.length - window) : slice;
    }
    var window = cfg && cfg.evalWindowRuns;
    if (typeof window !== 'number' || window <= 0) return frame;
    var split = slicesByLegType(frame.runs);
    var kept = [];
    for (var s = 0; s < split.order.length; s++) {
        kept = kept.concat(newestOf(split.slices[split.order[s]]));
    }
    kept.sort(function (a, b) {
        var ae = a.endedMs === null ? 0 : a.endedMs;
        var be = b.endedMs === null ? 0 : b.endedMs;
        return ae - be;
    });
    frame.runs = kept;
    return frame;
}

/** Post-assembly finalization: union the family's rows (post-epoch only
 *  when the entity carries a closed-issue epoch — the P4a row walk must not
 *  count pre-epoch rows), then window each legType slice independently. */
function finalizeEntityFrame(frame, rowsMap, cfg, epochMs) {
    frame.rows = rowsUnionFor(frame.sourceKeys, rowsMap, epochMs);
    return trimPerLegType(frame, cfg);
}

// ── lifecycle guard (D4 — replaces the removed calendar lookback) ────────────

/** True when any family PR (head = devBranchPrefix + N) is OPEN. */
function hasOpenFamilyPr(number, prIndex, cfg) {
    /** The PR index's listing for one head ref ([] when the index is absent). */
    function headListFor(head) {
        return prIndex && prIndex.byHead && prIndex.byHead[head]
            ? prIndex.byHead[head] : [];
    }
    /** A PR's lowercase state ('' when missing). */
    function prStateOf(pr) {
        return String((pr && pr.state) || '').toLowerCase();
    }
    var head = String((cfg && cfg.devBranchPrefix) || 'ai/gh-') + number;
    var list = headListFor(head);
    for (var i = 0; i < list.length; i++) {
        if (prStateOf(list[i]) === 'open') return true;
    }
    return false;
}

/** The PR index's open/closed listings are UNKNOWN (failed or bound-
 *  truncated) — 'no open family PR' cannot be proven from them (M1b).
 *  Absent flags = a hand-built, trusted index (back-compat). */
function prListingUnprovable(prIndex) {
    return !!(prIndex && (prIndex.listingFailed === true || prIndex.listingTruncated === true));
}

/**
 * The lifecycle verdict for ONE entity (pure; the issue-state probe result
 * arrives as an argument — io stays out of the frame module).
 *   family gh-N : closed = anchor issue closed AND no open family PR;
 *   standalone pr-M: closed = that PR not open.
 * NEVER-closed contracts (caller must surface probeFailed entities in the
 * tick's lifecycle-blind list — never silently blind, never silently closed):
 *   - a failed issue-state probe (null/undefined) → alive;
 *   - a failed or bound-truncated PR index listing makes 'no open family PR'
 *     unprovable → the closed-issue family stays ALIVE (M1b);
 *   - a standalone PR missing from the index → alive.
 * @returns {key, closed, probeFailed, reason}
 */
function entityLifecycle(keyFrame, prIndex, issueState, cfg) {
    /** The standalone pr-M verdict (a PR missing from the index → alive). */
    function standalonePrVerdict() {
        var pr = prIndex && prIndex.byNumber
            ? (prIndex.byNumber[String(keyFrame.number)] || prIndex.byNumber[keyFrame.number])
            : null;
        if (!pr) {
            return { key: keyFrame.key, closed: false, probeFailed: true,
                reason: 'PR missing from the index — treated alive' };
        }
        var state = String(pr.state || '').toLowerCase();
        var open = state === 'open';
        return { key: keyFrame.key, closed: !open, probeFailed: false,
            reason: open ? 'PR open' : 'PR not open (' + (state || 'unknown state') + ')' };
    }
    /** Why the open-PR absence is unprovable (listingFailed vs truncated, M1b). */
    function listingWhy() {
        return (prIndex.listingFailed === true ? 'PR listing failed' : 'PR listing bound-truncated') +
            ' — open-PR absence unprovable, treated alive';
    }
    if (keyFrame.kind === 'pr') return standalonePrVerdict();
    if (issueState === null || issueState === undefined) {
        return { key: keyFrame.key, closed: false, probeFailed: true,
            reason: 'issue-state probe failed — treated alive' };
    }
    /** Family closure: the anchor issue closed AND no open family PR. */
    function familyClosed() {
        return issueClosed && !openPr;
    }
    var issueClosed = String(issueState).toLowerCase() === 'closed';
    var openPr = hasOpenFamilyPr(keyFrame.number, prIndex, cfg);
    if (issueClosed && !openPr && prListingUnprovable(prIndex)) {
        return { key: keyFrame.key, closed: false, probeFailed: true, reason: listingWhy() };
    }
    var closed = familyClosed();
    var why = 'issue ' + String(issueState).toLowerCase() +
        (openPr ? ' + open family PR (returned to work)' : ' + no open family PR');
    return { key: keyFrame.key, closed: closed, probeFailed: false, reason: why };
}

/**
 * Build the full evaluation frame.
 * @param {Object} input  { runs: raw bridge list, rowsMap: factory-data map,
 *                          cfg: defender config, nowMs: epoch ms,
 *                          prIndex: {byNumber, byHead} PR head-ref index
 *                            (family resolution; omit → every pr-M standalone),
 *                          epochProbe: optional probe(entityKey, sourceKeys)
 *                            → { issue, closedAt, epochMs } | null — the
 *                            closed-issue epoch mute (tokenBurnEpoch); the
 *                            probe runs at frame assembly ONCE per entity
 *                            (source keys are complete by then) and the
 *                            returned epochMs slices THAT entity's
 *                            observations; omit → full history windows }
 * @returns {Object} { nowMs, cfg, keys: {entityKey → entityFrame},
 *                     keyList: [entityKey],
 *                     epoch: { muted: [entityKey],
 *                              sources: {entityKey: {issue, closedAt}} } }
 */
function buildFrame(input) {
    /** The post-epoch observations of ONE muted entity: a run is evidence
     *  only when its conclusion time is KNOWN and at/after the epoch — runs
     *  concluded BEFORE closedAt are not evidence for the entity (owner Q1:
     *  closing the reaction issue resets the counters, listen fresh), and
     *  an untimeable run cannot prove itself post-epoch, so it is not
     *  evidence either (the mute never flags from unprovable history).
     *  Order preserved (oldest → newest; appendRun keeps the sort). */
    function runsAfterEpoch(runs, epochMs) {
        var kept = [];
        for (var i = 0; i < runs.length; i++) {
            var ended = runs[i].endedMs;
            if (ended !== null && ended >= epochMs) kept.push(runs[i]);
        }
        return kept;
    }

    /** ONE entity's epoch application — the probe ALREADY RAN (the caller
     *  invokes epochProbe exactly once per entity, regardless of shape):
     *  usable provenance { epochMs: number } slices the frame's runs to
     *  post-epoch evidence (runsAfterEpoch) and stamps the provenance into
     *  `epoch`, returning the epochMs in force; absent/unusable provenance
     *  returns null — the entity keeps its full history window. */
    function epochMsFor(entityFrame, key, epoch, provenance) {
        if (!provenance || typeof provenance.epochMs !== 'number') return null;
        entityFrame.runs = runsAfterEpoch(entityFrame.runs, provenance.epochMs);
        epoch.muted.push(key);
        epoch.sources[key] = { issue: provenance.issue, closedAt: provenance.closedAt };
        return provenance.epochMs;
    }

    var runs = scopedRuns(input.runs, input.cfg, input.nowMs);
    var prIndex = input.prIndex || { byNumber: {}, byHead: {} };
    var epochProbe = typeof input.epochProbe === 'function' ? input.epochProbe : null;
    var frames = {};
    var keyList = [];
    var epoch = { muted: [], sources: {} };
    for (var i = 0; i < runs.length; i++) {
        var run = runs[i];
        var entityKey = familyKeyOf(run.key, prIndex, input.cfg);
        if (!frames[entityKey]) {
            frames[entityKey] = buildEntityFrame(entityKey, run, input.rowsMap, input.cfg);
            keyList.push(entityKey);
        } else {
            appendRun(frames[entityKey], run, input.rowsMap, input.cfg);
        }
    }
    for (var k = 0; k < keyList.length; k++) {
        var key = keyList[k];
        var entityFrame = frames[key];
        var epochMs = null;
        if (epochProbe) {
            epochMs = epochMsFor(entityFrame, key, epoch,
                epochProbe(key, entityFrame.sourceKeys));
        }
        finalizeEntityFrame(entityFrame, input.rowsMap, input.cfg, epochMs);
    }
    return { nowMs: input.nowMs, cfg: input.cfg, keys: frames, keyList: keyList, epoch: epoch };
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
        matchRowForRun: matchRowForRun,
        runIdOf: runIdOf,
        buildObservation: buildObservation,
        buildFrame: buildFrame,
        familyKeyOf: familyKeyOf,
        entityLifecycle: entityLifecycle,
        trimPerLegType: trimPerLegType,
        rowsUnionFor: rowsUnionFor,
        headRefOf: headRefOf,
        streakOf: streakOf,
        latestObservation: latestObservation,
        latestObservations: latestObservations,
        CONCLUDED_CONCLUSIONS: CONCLUDED_CONCLUSIONS,
        RED_CONCLUSIONS: RED_CONCLUSIONS
    };
}
