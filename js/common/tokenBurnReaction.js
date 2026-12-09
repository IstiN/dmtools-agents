/**
 * tokenBurnReaction — needs-human issue filing for the token-burn defender.
 *
 * Reuses the ciAnalystPost needs-human contract verbatim (feasibility §4):
 *   - ONE unassigned issue per ENTITY per tick (D5): `[token-burn] <entityKey>
 *     <leg>: <reason> (needs-human)` — several strikes of the same entity are
 *     grouped (mixed-type dev+rework file exactly ONE issue listing both),
 *     the title comes from the highest-priority FILED strike (P1 → P6;
 *     observe-only strikes never steer the title), the body
 *     lists every strike of that entity with per-section source keys, run
 *     urls, token-row JSON and the missing-postcondition list; a REVIVED
 *     entity (closed-issue epoch mute, 2026-12-08) carries the
 *     `Follows up #N (closed at <ISO>)` linkage line (tokenBurnEpoch).
 *   - labels DECISION-BASED (defender v2): `token-burn`, `agent:skip`,
 *     `tb:<entityKey>` (the tb: label mirrors ci-heal's wf:<name> dedup label)
 *     PLUS `needs-human` only when the fixability class is human — a
 *     separable burn files WITHOUT needs-human (the health-observer queue);
 *     the title keeps its `(needs-human)` suffix regardless of class (the
 *     exact-title dedupe and the anchor reason parse key on the shape — the
 *     LABEL set is what carries the decision);
 *   - NO assignee: dev-on-assignment arms on nothing, `agent:skip` guards a
 *     manual assignment (ciAnalystPost's deliberately-unassigned shape) —
 *     `github_assign_issue` is never called, no `Closes` is ever emitted
 *     (never auto-close, §5.4);
 *   - dedup: an OPEN issue labeled `tb:<key>` suppresses the filing; when
 *     that label probe misses, an OPEN issue with the EXACT title suppresses
 *     it too (a created-but-unlabeled issue from a failed github_add_labels
 *     must not be re-created every tick — ciAnalystPost findOpenDuplicate
 *     parity); when the key's strikes include red-after-spend (P6), an OPEN
 *     `wf:<workflowFile>` issue suppresses it too (FP guard 'ci-heal-owned
 *     reds');
 *   - observeOnly strikes are recorded but never filed (default P4a/P5/P6);
 *   - fixability classes (defender v2, 2026-12-08): the defender CLASSIFIES
 *     each burn instead of blind-stamping (owner health-observer vision — a
 *     future ci-heal-cousin observer will attempt to FIX burns).
 *     fixabilityForStrike(cfg, primary) → { klass, reason } (module
 *     ./tokenBurnFixability.js): P1/P2/P3 green-no-artifact → `human`;
 *     P5/P6 red-after-spend → `separable`, refined to `human` when the
 *     strike carries failure text matching the auth/quota/billing
 *     signatures (cfg.fixability.quotaPatterns — the factory-data row
 *     contract exposes NO failure text today, so the refinement is WIRED
 *     but INERT until the reporter adds the field); cfg.fixability
 *     .forceHuman / forceSeparable override the mapping (forceHuman wins
 *     when a predicate is in both); P4a/P4b and unknown predicates default
 *     to `human` (conservative). The PRIMARY strike's class (same record
 *     the title is built from) drives the family: `human` ⇒ reaction issue
 *     AND anchor carry `needs-human` + `agent:skip`; `separable` ⇒
 *     `agent:skip` ONLY on BOTH surfaces. The observer queue is
 *     machine-readable: reaction issues labeled `token-burn` + `agent:skip`
 *     WITHOUT `needs-human` — needs-human presence means "human required",
 *     consistently on the anchor and the issue. The defender NEVER removes
 *     labels (a needs-human anchor re-classifying as separable KEEPS it —
 *     the future health observer is the only remover).
 *   - anchor ensure-target-set (D5, restored 2026-12-08; two-class rework):
 *     the ANCHOR ticket carries `agent:skip` (+ `needs-human` when the
 *     class is human) — family gh-N stamps the anchor ISSUE (its
 *     linked-issue hold covers the member PRs), standalone pr-N stamps the
 *     PR itself (PRs are issues; labels ride the issues API, and the SM
 *     engine's PR-side gate — fa #939 `_prSideBlockedLabel` in
 *     js/sm/sources/githubSource.js — skips an item ENTIRELY while its PR
 *     carries `agent:skip`, so the PR label IS the leg gate). A successful
 *     filing AND a duplicate hit (standing burns heal on the next tick) run
 *     the same ensure routine: probe the anchor's full label-name list
 *     (io.fetchAnchorLabels), compute missing = target − present — nothing
 *     missing ⇒ quiet no-op (`anchorAlreadyLabeled`, note 'already labeled',
 *     tick idempotent); ONLY `needs-human` missing ⇒ quiet drift-heal (add
 *     it, NO comment, note 'needs-human drift-healed'); `agent:skip`
 *     missing (fresh stamp) ⇒ add the missing set in ONE labelAnchor call +
 *     ONE explanation comment (io.commentAnchor) naming the ACTUAL set —
 *     'agent:skip' (separable: health observer queue) or 'agent:skip +
 *     needs-human' (human triage required) — with the strike reason, the
 *     reaction-issue link and the close-first resume instruction. The
 *     ensure NEVER SUBTRACTS. A failed probe stamps the full missing set
 *     WITHOUT commenting (state unknown — the stamp is idempotent, a
 *     duplicate explanation comment would not be); a failed stamp is
 *     non-fatal (`anchorLabelError`, loud), a failed comment is non-fatal
 *     (`anchorCommentError` — the stamp holds). Gated by `labelAnchor`
 *     (default true; false disables stamping AND commenting);
 *     observeOnly-only entities file nothing and thus label nothing;
 *     dryRun touches no surface at all.
 *   - dryRun touches NO GitHub call at all — the verdict annotates what
 *     would have been filed.
 *
 * I/O is injected (`io`, methods take cfg first — tokenBurnIo.defaultIo()
 * shape): { searchOpenIssuesByLabel(cfg, label) → [issue],
 * searchOpenIssuesByTitle(cfg, title) → [issue],
 * searchClosedIssuesByLabel(cfg, label) → [issue] (the epoch probe),
 * createIssue(cfg, {title, body, labels}) → {number, url},
 * labelAnchor(cfg, anchorNumber, labels) → null,
 * fetchAnchorLabels(cfg, anchorNumber) → [label],
 * commentAnchor(cfg, anchorNumber, body) → {via, error} }. The
 * dmtools-globals adapter lives in tokenBurnIo.js; tests pass mocks.
 *
 * GraalJS-compatible: var/plain functions, JSON-safe, no template literals.
 */

'use strict';

var PREDICATE_ORDER = ['P1', 'P2', 'P3', 'P4a', 'P4b', 'P5', 'P6'];
var LABEL_TOKEN_BURN = 'token-burn';
var LABEL_NEEDS_HUMAN = 'needs-human';
var LABEL_AGENT_SKIP = 'agent:skip';
var DEFAULT_TITLE_PREFIX = '[token-burn]';
var DEFAULT_WORKFLOW_FILE = 'ai-teammate.yml';

var REASONS = {
    P1: 'green but no landing',
    P2: 'green review with no review artifact',
    P3: 'green rework with no head movement',
    P4a: 'token row with empty source',
    P4b: 'concluded run with no token row',
    P5: 'heavy request volume without landing',
    P6: 'red run after heavy spend'
};

function observeOnlyFor(cfg, predicate) {
    var map = (cfg && cfg.observeOnly) || {};
    return map[predicate] === true;
}

function predicateRank(predicate) {
    var idx = PREDICATE_ORDER.indexOf(predicate);
    return idx === -1 ? PREDICATE_ORDER.length : idx;
}

/** Highest-priority strike of a key's group (P1 → P6; P6 last: reds are the
 * ci-heal-adjacent surface and must never title over a green-burn strike). */
function primaryStrike(strikes) {
    var primary = null;
    for (var i = 0; i < strikes.length; i++) {
        if (primary === null ||
            predicateRank(strikes[i].predicate) < predicateRank(primary.predicate)) {
            primary = strikes[i];
        }
    }
    return primary;
}

function legText(strike) {
    return strike.legType ? String(strike.legType) : 'unknown-leg';
}

function buildTitle(strike, cfg) {
    var prefix = (cfg && cfg.titlePrefix) || DEFAULT_TITLE_PREFIX;
    return prefix + ' ' + strike.key + ' ' + legText(strike) + ': ' +
        (REASONS[strike.predicate] || strike.predicate) + ' (needs-human)';
}

/** The reaction-issue label set for ONE family — decision-based (defender
 *  v2): the human class keeps the full four-label contract; the separable
 *  class files WITHOUT needs-human (the health-observer queue is the open
 *  tb:<key> + agent:skip issues that do NOT carry it). Titles are untouched
 *  by the class — the label set is the decision carrier. */
function buildLabels(strike, fixability) {
    var labels = [LABEL_TOKEN_BURN, LABEL_AGENT_SKIP, 'tb:' + strike.key];
    if (!fixability || fixability.klass !== 'separable') {
        labels.splice(1, 0, LABEL_NEEDS_HUMAN);
    }
    return labels;
}

/** The fixability classifier (defender v2) lives in its own module (the
 *  module-size ratchet); this alias keeps every call site + the exported
 *  surface unchanged. */
var tokenBurnFixability = require('./tokenBurnFixability.js');
var fixabilityForStrike = tokenBurnFixability.fixabilityForStrike;

// The closed-issue epoch mute (2026-12-08): the tb: label-set shape and the
// revival linkage line live in tokenBurnEpoch (the epoch module owns both —
// its closed-issue probe dedupes the label searches over the SAME set).
var tokenBurnEpoch = require('./tokenBurnEpoch.js');

/** The `###` section header (reason gloss when known). */
function strikeHeaderLine(strike) {
    return '### ' + strike.predicate + ' — ' + legText(strike) +
        ' (' + (REASONS[strike.predicate] || strike.predicate) + ')';
}

/** The streak bullet (STORM rows are named). */
function strikeStreakLine(strike) {
    return '- streak: ' + strike.streak + ' violating (threshold ' + strike.threshold + ')' +
        (strike.storm ? ' — STORM row (single row over cap × multiplier)' : '');
}

/** One concluded-run bullet (url or the loud unavailable marker). */
function strikeRunLine(run) {
    return '  - ' + (run.url ? run.url : '(run url unavailable)') +
        ' — conclusion `' + run.conclusion + '`, ended ' +
        (run.endedAt || '?') + ', duration ' + run.durationMinutes + ' min';
}

/** The runs bullets (absent/empty list -> none). */
function strikeRunLines(strike) {
    var lines = [];
    if (!strike.runs || strike.runs.length === 0) return lines;
    lines.push('- runs:');
    for (var i = 0; i < strike.runs.length; i++) {
        lines.push(strikeRunLine(strike.runs[i] || {}));
    }
    return lines;
}

/** The token-row bullets (fenced JSON per row). */
function strikeRowLines(strike) {
    var lines = [];
    if (!strike.rows || strike.rows.length === 0) return lines;
    lines.push('- token rows:');
    for (var r = 0; r < strike.rows.length; r++) {
        lines.push('  - ```json');
        lines.push('  ' + JSON.stringify(strike.rows[r]));
        lines.push('  ```');
    }
    return lines;
}

/** The missing-postconditions bullets. */
function strikeMissingLines(strike) {
    var lines = [];
    if (!strike.missingPostconditions || strike.missingPostconditions.length === 0) return lines;
    lines.push('- missing postconditions:');
    for (var m = 0; m < strike.missingPostconditions.length; m++) {
        lines.push('  - ' + strike.missingPostconditions[m]);
    }
    return lines;
}

/** The entity's source keys bullet (D5: the body names every run-name key
 *  the strike's evidence came from — family legs may span gh-N + member
 *  pr-M). Absent/empty list → no bullet. */
function strikeSourceKeysLine(strike) {
    if (!strike.sourceKeys || strike.sourceKeys.length === 0) return [];
    return ['- source keys: ' + strike.sourceKeys.join(', ')];
}

function strikeSection(strike) {
    var lines = [strikeHeaderLine(strike), '', strikeStreakLine(strike)];
    lines = lines.concat(strikeSourceKeysLine(strike));
    lines = lines.concat(strikeRunLines(strike));
    lines = lines.concat(strikeRowLines(strike));
    lines = lines.concat(strikeMissingLines(strike));
    return lines.join('\n');
}

/** The issue body: escalation paragraph, per-strike sections, no `Closes`.
 *  A revived entity (closed-issue epoch mute: the reaction issue was closed,
 *  fresh post-epoch violations reached the threshold again) carries the
 *  ci_analyst-precedent linkage line naming the closed epoch source. */
function buildBody(strikes, cfg) {
    var primary = primaryStrike(strikes);
    var lines = [];
    lines.push('The token-burn defender detected factory legs that burned tokens but ' +
        'never produced their landing artifact (' + primary.predicate + ', key `' +
        primary.key + '`).');
    lines.push('');
    var revival = tokenBurnEpoch.revivalLinkLine(cfg, primary.key);
    if (revival) lines.push(revival, '');
    lines.push('This issue is deliberately **unassigned** — `agent:skip` sits in the ' +
        'factory\'s notLabels, so no dev leg arms on it. A human must triage: ' +
        'fix the underlying producer defect or close the issue once the landing ' +
        'artifact is verified. The defender never auto-closes issues.');
    lines.push('');
    for (var i = 0; i < strikes.length; i++) {
        lines.push(strikeSection(strikes[i]));
        lines.push('');
    }
    lines.push('_Dedup label: `' + 'tb:' + primary.key + '`. Strikes observed on tick ' +
        (cfg && cfg.generatedAtIso ? cfg.generatedAtIso : '(time unavailable)') +
        ' for repository ' + (cfg && cfg.repository ? cfg.repository : '(unknown)') + '._');
    return lines.join('\n');
}

/** Anchor ticket number for a run-name key (D5, restored 2026-12-08):
 *  the family anchor 'gh-N' → the anchor ISSUE N (its linked-issue hold
 *  covers the member PRs), a standalone 'pr-N' → the PR itself (PRs are
 *  issues — labels ride the issues API — and the SM PR-side gate fa #939
 *  `_prSideBlockedLabel` in js/sm/sources/githubSource.js skips the item
 *  ENTIRELY while the PR carries `agent:skip`, so stamping the PR is what
 *  stops the legs). Anything else → null (the caller records the skip in
 *  the verdict — never silently). */
function anchorNumberFromKey(key) {
    var m = /^(?:gh|pr)-(\d+)$/.exec(String(key || ''));
    return m ? parseInt(m[1], 10) : null;
}

function groupByStrikeKey(strikes) {
    var groups = {};
    var order = [];
    for (var i = 0; i < strikes.length; i++) {
        var key = strikes[i].key;
        if (!groups[key]) {
            groups[key] = [];
            order.push(key);
        }
        groups[key].push(strikes[i]);
    }
    return { groups: groups, order: order };
}

function record(kind, key, strike, extra) {
    var entry = { key: key, predicate: strike ? strike.predicate : null, action: kind };
    if (extra) {
        for (var field in extra) {
            if (extra.hasOwnProperty(field)) entry[field] = extra[field];
        }
    }
    return entry;
}

/**
 * File the reaction for a strike list.
 * @param {Array}  strikes findStrikes() output
 * @param {Object} cfg     resolved defender config (+ repository, dryRun)
 * @param {Object} io      { searchOpenIssuesByLabel, createIssue }
 * @param {number} nowMs   tick time (verdict stamping only)
 * @returns {Object} { filed, duplicates, suppressedCiHeal, observed, planned }
 */
/** Dedup probe (MAJOR-2, review): the tb: label probe alone is non-atomic
 * with labeling — an issue whose github_add_labels failed carries no tb:
 * label and would be re-created EVERY tick. Fall back to the exact-title
 * search (ciAnalystPost findOpenDuplicate parity). Returns
 * {issue, via} or null; probe failures are loud on console, never fatal. */
/** The open-issue list from one search bridge (absent bridge -> []; a bridge
 *  failure THROWS — the caller decides loudness). */
function openIssuesFrom(io, methodName, cfg, query) {
    return (io[methodName] && io[methodName](cfg, query)) || [];
}

/** The tb: dedup labels for ONE entity (r2 FINDING 3): the entity key's
 *  label first, then every member source key's label — the label-set SHAPE
 *  lives in tokenBurnEpoch.dedupeLabelsForKeys (the closed-issue epoch
 *  probe searches the SAME set; one implementation). */
function dedupeLabelsFor(keyStrikes, key) {
    var sourceKeys = [];
    for (var s = 0; s < keyStrikes.length; s++) {
        sourceKeys = sourceKeys.concat((keyStrikes[s] && keyStrikes[s].sourceKeys) || []);
    }
    return tokenBurnEpoch.dedupeLabelsForKeys(key, sourceKeys);
}

/** The tb: label search leg over ALL the entity's dedup labels (null on
 *  miss AND on loud failure; the first open hit wins). */
function searchTbLabelDuplicate(io, cfg, key, keyStrikes) {
    var labels = dedupeLabelsFor(keyStrikes, key);
    for (var i = 0; i < labels.length; i++) {
        try {
            var open = openIssuesFrom(io, 'searchOpenIssuesByLabel', cfg, labels[i]);
            if (open.length > 0) return { issue: open[0], via: labels[i] };
        } catch (eSearch) {
            console.error('token-burn: dedup search failed for ' + labels[i] +
                ' — proceeding to create (' + eSearch + ')');
        }
    }
    return null;
}

/** The exact-title search leg (skipped without a title; loud on failure). */
function searchTitleDuplicate(io, cfg, key, title) {
    if (!title) return null;
    try {
        var byTitle = openIssuesFrom(io, 'searchOpenIssuesByTitle', cfg, title);
        if (byTitle.length > 0) return { issue: byTitle[0], via: 'title' };
    } catch (eTitle) {
        console.error('token-burn: title dedup search failed for ' + key +
            ' (' + eTitle + ')');
    }
    return null;
}

/** Dedup probe (MAJOR-2, review; r2 FINDING 3): the tb: label probe runs
 *  over the entity key AND every member source key (earlier rounds labeled
 *  standalone pr-M issues tb:pr-M); it is non-atomic with labeling — an
 *  issue whose github_add_labels failed carries no tb: label and would be
 *  re-created EVERY tick, so a miss falls back to the exact-title search
 *  (ciAnalystPost findOpenDuplicate parity). Returns {issue, via} or null;
 *  probe failures are loud on console, never fatal. */
function findDuplicate(io, cfg, key, title, keyStrikes) {
    return searchTbLabelDuplicate(io, cfg, key, keyStrikes) ||
        searchTitleDuplicate(io, cfg, key, title);
}

/** True when ANY strike of the key is the red-after-spend predicate (P6). */
function hasRedStrike(keyStrikes) {
    for (var r = 0; r < keyStrikes.length; r++) {
        if (keyStrikes[r].predicate === 'P6') return true;
    }
    return false;
}

/** The wf:<workflowFile> coverage probe (null when uncovered or on failure). */
function wfCoveredLabel(io, cfg) {
    var wfLabel = 'wf:' + String((cfg && cfg.workflowFile) || DEFAULT_WORKFLOW_FILE);
    try {
        var covered = openIssuesFrom(io, 'searchOpenIssuesByLabel', cfg, wfLabel).length > 0;
        return covered ? wfLabel : null;
    } catch (eWf) {
        console.error('token-burn: wf dedup search failed (' + eWf + ')');
        return null;
    }
}

/** MINOR-2 (review): the ci-heal surface covers the key when ANY of its
 * strikes is red-after-spend — not just the primary. A {P5 fileable, P6}
 * group must not file the P6 section just because P5 outranks it. Returns
 * the covering wf: label or null. */
function suppressedByCiHeal(io, cfg, keyStrikes) {
    if (!hasRedStrike(keyStrikes)) return null;
    return wfCoveredLabel(io, cfg);
}

/** Anchor ensure-target-set routine (fix round 5; D5 restored 2026-12-08;
 *  two-class rework 2026-12-08): resolve the anchor ticket for the key and
 *  ensure the class's TARGET LABEL SET — `agent:skip` plus `needs-human`
 *  when the fixability class is human — WITHOUT ever subtracting (the
 *  defender never removes labels; the future health observer is the only
 *  remover). Probe the anchor's full label-name list (io.fetchAnchorLabels)
 *  and compute missing = target − present (missing empty ⇒ quiet no-op
 *  'already labeled'; only needs-human missing ⇒ quiet drift-heal, NO
 *  comment; agent:skip missing ⇒ fresh stamp + ONE comment naming the
 *  ACTUAL set — separable 'agent:skip' health-observer queue, human
 *  'agent:skip + needs-human' human triage). `filedIssue` is the reaction
 *  issue this tick is accountable for (the fresh creation, or the existing
 *  duplicate — standing burns heal on the next tick through the duplicate
 *  path); `fixability` is the classifier verdict {klass, reason} computed
 *  BEFORE filing for the same record (missing/unreadable ⇒ the
 *  conservative human target). Stamp failures
 *  are non-fatal (`anchorLabelError`, loud) and attempt no comment;
 *  comment failures are non-fatal (`anchorCommentError` — the stamp
 *  holds); a FAILED LABEL PROBE reads as fully-unlabeled and stamps the
 *  full target WITHOUT commenting (state unknown — the stamp is
 *  idempotent, a duplicate explanation comment would not be). Probe/target
 *  helpers are inner functions (single caller — module-size ratchet); the
 *  exported surface is unchanged. */
function stampAnchor(cfg, io, key, filedIssue, fixability) {
    /** The anchor label probe: {names, failed} — the FULL name list, the
     *  ensure-target-set diff needs it. A throwing io.fetchAnchorLabels is
     *  loud, never fatal — fail open to a full re-stamp (re-adding a label
     *  is a server-side no-op). */
    function probeAnchorLabels(cfg, io, anchorNumber) {
        try {
            var labels = io.fetchAnchorLabels ? io.fetchAnchorLabels(cfg, anchorNumber) : [];
            return { names: Array.isArray(labels) ? labels : [], failed: false };
        } catch (eProbe) {
            console.error('token-burn: anchor label probe failed for #' + anchorNumber +
                ' (' + eProbe + ') — stamping without comment (label state unknown)');
            return { names: [], failed: true };
        }
    }

    /** The class's target label set (conservative human default when the
     *  classifier verdict is missing — the fuller set stamps needs-human,
     *  never silently drops it). */
    function targetLabelsFor(fixability) {
        return fixability && fixability.klass === 'separable'
            ? [LABEL_AGENT_SKIP]
            : [LABEL_AGENT_SKIP, LABEL_NEEDS_HUMAN];
    }

    /** target − present (order kept; ONE labelAnchor call carries the set). */
    function missingLabelsOf(target, present) {
        var missing = [];
        for (var i = 0; i < target.length; i++) {
            if (present.indexOf(target[i]) === -1) missing.push(target[i]);
        }
        return missing;
    }

    /** needs-human drift-heal: a successful probe, the agent:skip gate
     *  present, nothing missing but needs-human (quiet add — no comment;
     *  the anchor already carries the leg gate). */
    function isNeedsHumanDriftHeal(probe, missing) {
        return probe.failed === false &&
            missing.length === 1 && missing[0] === LABEL_NEEDS_HUMAN;
    }

    var anchorNumber = anchorNumberFromKey(key);
    if (anchorNumber === null) {
        return { anchorNumber: null, anchorLabeled: false, anchorAlreadyLabeled: false,
            anchorLabels: [], anchorLabelError: null, anchorCommentError: null,
            anchorHealed: false, anchorNote: 'key has no gh-N/pr-N anchor ticket' };
    }
    if (cfg.labelAnchor === false) {
        return { anchorNumber: anchorNumber, anchorLabeled: false, anchorAlreadyLabeled: false,
            anchorLabels: [], anchorLabelError: null, anchorCommentError: null,
            anchorHealed: false, anchorNote: null };
    }
    var probe = probeAnchorLabels(cfg, io, anchorNumber);
    var missing = missingLabelsOf(targetLabelsFor(fixability), probe.names);
    if (missing.length === 0) {
        return { anchorNumber: anchorNumber, anchorLabeled: false, anchorAlreadyLabeled: true,
            anchorLabels: [], anchorLabelError: null, anchorCommentError: null,
            anchorHealed: false, anchorNote: 'already labeled' };
    }
    var driftHeal = isNeedsHumanDriftHeal(probe, missing);
    try {
        if (io.labelAnchor) {
            io.labelAnchor(cfg, anchorNumber, missing);
        }
    } catch (eAnchor) {
        var anchorLabelError = String(eAnchor);
        console.error('token-burn: anchor labels ' + missing.join('+') + ' on #' +
            anchorNumber + ' failed (' + eAnchor +
            ') — the gate may keep arming until a human stamps it');
        return { anchorNumber: anchorNumber, anchorLabeled: false,
            anchorAlreadyLabeled: driftHeal, anchorLabels: [],
            anchorLabelError: anchorLabelError, anchorCommentError: null,
            anchorHealed: false, anchorNote: null };
    }
    if (driftHeal) {
        return { anchorNumber: anchorNumber, anchorLabeled: true, anchorAlreadyLabeled: true,
            anchorLabels: missing, anchorLabelError: null, anchorCommentError: null,
            anchorHealed: false, anchorNote: 'needs-human drift-healed' };
    }
    var anchorCommentError = probe.failed
        ? null
        : postAnchorCommentSafe(cfg, io, anchorNumber, key, filedIssue, fixability);
    return { anchorNumber: anchorNumber, anchorLabeled: true, anchorAlreadyLabeled: false,
        anchorLabels: missing, anchorLabelError: null,
        anchorCommentError: anchorCommentError, anchorHealed: true,
        anchorNote: null };
}

/** The ONE explanation comment for a fresh stamp; never throws (a failure
 *  is the caller's `anchorCommentError`, the stamp itself holds). The
 *  callout names the ACTUAL set the anchor now carries (separable:
 *  `agent:skip` alone — health observer queue; human: `agent:skip +
 *  needs-human` — human triage required) and the resume instruction
 *  follows the class (the observer works separable burns off the reaction
 *  issue). The body builders are inner functions (single caller —
 *  module-size ratchet). */
function postAnchorCommentSafe(cfg, io, anchorNumber, key, filedIssue, fixability) {
    /** The comment body: the class callout, the reason line (top strike
     *  predicate + leg), the reaction-issue link (GitHub auto-crosslinks
     *  it), and the remove-label resume instruction. No @mentions, no
     *  `Closes`. */
    function buildAnchorCommentBody(cfg, key, filedIssue, fixability) {
        var separable = !!(fixability && fixability.klass === 'separable');
        var reason = anchorReasonFromIssue(cfg, filedIssue);
        var lines = [];
        lines.push(separable
            ? '**agent:skip** stamped by the token-burn defender (separately ' +
                'fixable — health observer queue)'
            : '**agent:skip + needs-human** stamped by the token-burn defender ' +
                '(human triage required)');
        lines.push('');
        lines.push('Reason: ' + (reason
            ? reason.predicate + ' ' + reason.leg + ': ' + reason.gloss +
                ' — tokens burned, result never lands'
            : 'token-burn strike on `' + key + '` — see the linked reaction issue'));
        if (filedIssue && filedIssue.number !== undefined && filedIssue.number !== null) {
            lines.push('');
            lines.push('Reaction issue: #' + filedIssue.number + ' — triage there.');
        }
        lines.push('');
        lines.push(separable
            ? 'This burn is separately fixable: the health-observer queue picks the fix ' +
                'up from the reaction issue, and removing `agent:skip` from THIS ticket ' +
                'resumes the factory legs. The defender never removes labels.'
            : 'A human must triage this ticket: fix the producer defect or verify the ' +
            'landing artifact, then resume the factory legs in TWO steps — close the ' +
            'reaction issue FIRST (that mutes the defender for this entity and resets ' +
            'its burn history), THEN remove the `agent:skip` label from THIS ticket. ' +
            'The defender never removes it.');
        return lines.join('\n');
    }

    /** The strike reason out of the filed issue's TITLE (both the fresh
     *  creation and the duplicate were titled by buildTitle from the primary
     *  strike): `[<prefix>] <key> <leg>: <gloss> (needs-human)`. Null when
     *  the title does not parse (hand-built fixtures, prefix drift). Title
     *  parsing is split into small single-caller helpers (CRAP ratchet —
     *  each CC <= 4): prefix strip → shape match → reverse REASONS lookup. */
    function anchorReasonFromIssue(cfg, filedIssue) {
        var title = String((filedIssue || {}).title || '');
        var parts = anchorReasonParts(strippedTitleOf(cfg, title));
        if (!parts) return null;
        return { predicate: anchorPredicateFor(parts.gloss),
            leg: parts.leg, gloss: parts.gloss };
    }

    /** The filed issue's title with the configured prefix stripped (the raw
     *  title when the prefix does not match — hand-built fixtures, drift). */
    function strippedTitleOf(cfg, title) {
        var prefix = (cfg || {}).titlePrefix || DEFAULT_TITLE_PREFIX;
        if (title.indexOf(prefix) !== 0) return title.trim();
        return title.slice(prefix.length).trim();
    }

    /** The `[<key> <leg>: <gloss> (needs-human)]` shape match: the leg and
     *  reason-gloss tokens, or null when the title does not parse. */
    function anchorReasonParts(text) {
        var m = /^(?:gh|pr)-\d+\s+(.+?)\s*:\s*(.+?)\s+\(needs-human\)$/.exec(text);
        return m ? { leg: m[1], gloss: m[2] } : null;
    }

    /** The predicate code for a reason gloss — reverse REASONS lookup (the
     *  gloss IS the predicate when buildTitle fell back to the raw code). */
    function anchorPredicateFor(gloss) {
        for (var p in REASONS) {
            if (REASONS.hasOwnProperty(p) && REASONS[p] === gloss) return p;
        }
        return gloss;
    }

    if (!io.commentAnchor) return null;
    try {
        var posted = io.commentAnchor(cfg, anchorNumber,
            buildAnchorCommentBody(cfg, key, filedIssue, fixability));
        if (posted && posted.error) {
            console.error('token-burn: anchor comment on #' + anchorNumber +
                ' failed (' + posted.error + ') — the agent:skip stamp holds');
            return String(posted.error);
        }
        return null;
    } catch (eComment) {
        console.error('token-burn: anchor comment on #' + anchorNumber +
            ' failed (' + eComment + ') — the agent:skip stamp holds');
        return String(eComment);
    }
}

/** Strikes split by the observe-only knob: fileable list into `filing`,
 *  observe-only ones recorded (P4a/P5/P6 observe-only defaults). */
function classifyStrikes(result, cfg, key, keyStrikes) {
    var filing = [];
    for (var s = 0; s < keyStrikes.length; s++) {
        if (observeOnlyFor(cfg, keyStrikes[s].predicate)) {
            result.observed.push(record('observe-only', key, keyStrikes[s]));
        } else {
            filing.push(keyStrikes[s]);
        }
    }
    return filing;
}

function planDryRun(result, key, primary, title, labels) {
    result.planned.push(record('would-file', key, primary,
        { title: title, labels: labels }));
    return true;
}

/** The duplicate record WITH the anchor fields (2026-12-08 heal): the dup
 *  branch runs the same ensure-anchor routine as a fresh filing, so a
 *  standing burn's anchor is stamped on the next tick even though no new
 *  issue is created. `anchorHealed` is true when THIS tick stamped a
 *  previously-unstamped anchor. */
function recordDuplicate(result, key, primary, dup, anchor, fixability) {
    result.duplicates.push(record('duplicate', key, primary, {
        existingIssue: dup.issue.number !== undefined && dup.issue.number !== null
            ? dup.issue.number : null,
        existingTitle: dup.issue.title || null,
        matchedBy: dup.via,
        fixability: fixability || null,
        anchorNumber: anchor.anchorNumber,
        anchorAlreadyLabeled: anchor.anchorAlreadyLabeled,
        anchorHealed: anchor.anchorHealed,
        anchorLabels: anchor.anchorLabels || [],
        anchorLabelError: anchor.anchorLabelError,
        anchorCommentError: anchor.anchorCommentError,
        anchorNote: anchor.anchorNote || null
    }));
    return true;
}

function recordSuppressedCiHeal(result, key, primary, wf) {
    result.suppressedCiHeal.push(record('suppressed-ci-heal', key, primary,
        { coveredByLabel: wf }));
    return true;
}

/** createIssue with the error captured (never throws). */
function createIssueSafe(io, cfg, title, body, labels) {
    try {
        return { created: io.createIssue(cfg, { title: title, body: body, labels: labels }) || null, error: null };
    } catch (eCreate) {
        return { created: null, error: String(eCreate) };
    }
}

/** The loud file-failure record (bridge down OR no result). */
function recordCreateFailure(result, key, primary, title, createError) {
    console.error('token-burn: issue creation failed for ' + key +
        (createError ? ' (' + createError + ')' : ' (no result)'));
    result.planned.push(record('file-failed', key, primary,
        { title: title, error: createError || 'no result from createIssue' }));
    return true;
}

function recordFiled(result, key, primary, title, created, anchor, fixability) {
    result.filed.push(record('filed', key, primary, {
        title: title,
        issueNumber: created.number !== undefined && created.number !== null ? created.number : null,
        url: created.url || null,
        fixability: fixability || null,
        anchorNumber: anchor.anchorNumber,
        anchorLabeled: anchor.anchorLabeled,
        anchorAlreadyLabeled: anchor.anchorAlreadyLabeled,
        anchorLabels: anchor.anchorLabels || [],
        anchorHealed: anchor.anchorHealed,
        anchorLabelError: anchor.anchorLabelError,
        anchorCommentError: anchor.anchorCommentError,
        anchorNote: anchor.anchorNote || null
    }));
    return true;
}

/** All filing work for ONE strike family (a single key). Returns true when
 * the key is done (filed / duplicate / suppressed / planned / observed) and
 * the loop should move on. Every phase keeps its pre-split order. The two
 * outcome tails are inner single-caller helpers (CRAP ratchet): the
 * duplicate-heal path and the fresh-filing path. */
function fileOneKey(result, cfg, io, key, keyStrikes, nowMs) {
    /** The heal path (2026-12-08): a standing burn with an open reaction
     *  issue still gets its anchor ensured — probe → ensure-target-set →
     *  comment (fresh stamps only) — with the EXISTING issue as the link
     *  target. */
    function healDuplicateAnchor(result, cfg, io, key, primary, dup, fixability) {
        return recordDuplicate(result, key, primary, dup,
            stampAnchor(cfg, io, key, dup.issue, fixability), fixability);
    }

    /** The fresh-filing tail: ci-heal suppression check, create, anchor
     *  ensure, filed record. */
    function fileFreshReaction(result, cfg, io, key, primary, title, body, labels,
                               fixability) {
        var wf = suppressedByCiHeal(io, cfg, keyStrikes);
        if (wf) return recordSuppressedCiHeal(result, key, primary, wf);

        var attempt = createIssueSafe(io, cfg, title, body, labels);
        if (attempt.error !== null || !attempt.created) {
            return recordCreateFailure(result, key, primary, title, attempt.error);
        }

        var anchor = stampAnchor(cfg, io, key, {
            number: attempt.created.number,
            url: attempt.created.url || null,
            title: title
        }, fixability);
        return recordFiled(result, key, primary, title, attempt.created, anchor,
            fixability);
    }

    var filing = classifyStrikes(result, cfg, key, keyStrikes);
    if (filing.length === 0) return true;
    // Title derives from the FILED strikes only: observe-only strikes land in
    // `result.observed` and must not steer the title a human triages from
    // (with an observe-only P1 over a fileable P5 the title would otherwise
    // name evidence the body never shows). All-filed-observe-only keys exit
    // above. Behavior is identical when observeOnly is empty.
    var primary = primaryStrike(filing);

    // The fixability verdict is computed BEFORE filing, from the SAME record
    // the title is built from (spec: one classifier input, two consumers —
    // the reaction-issue label set and the anchor target set).
    var fixability = fixabilityForStrike(cfg, primary);
    var title = buildTitle(primary, cfg);
    var body = buildBody(filing, cfg);
    var labels = buildLabels(primary, fixability);

    if (cfg && cfg.dryRun === true) return planDryRun(result, key, primary, title, labels);

    var dup = findDuplicate(io, cfg, key, title, keyStrikes);
    if (dup) return healDuplicateAnchor(result, cfg, io, key, primary, dup, fixability);

    return fileFreshReaction(result, cfg, io, key, primary, title, body, labels,
        fixability);
}

function fileIssues(strikes, cfg, io, nowMs) {
    var result = { filed: [], duplicates: [], suppressedCiHeal: [], observed: [], planned: [] };
    if (!Array.isArray(strikes) || strikes.length === 0) return result;

    // Stamp the bodies with the caller's tick clock: `generatedAtIso` was set
    // at no layer, so bodies always printed "(time unavailable)" — nowMs (the
    // defender's Date.now(), the same tick the verdict's generatedAt uses) is
    // the honest timestamp here. A shallow copy keeps the caller's cfg
    // untouched; an explicit cfg.generatedAtIso still wins.
    var stamped = (cfg && cfg.generatedAtIso) ? cfg : Object.assign({}, cfg, {
        generatedAtIso: new Date(typeof nowMs === 'number' ? nowMs : Date.now())
            .toISOString()
    });

    var grouped = groupByStrikeKey(strikes);
    for (var g = 0; g < grouped.order.length; g++) {
        fileOneKey(result, stamped, io, grouped.order[g], grouped.groups[grouped.order[g]], nowMs);
    }
    return result;
}

// ── exports ──────────────────────────────────────────────────────────────────

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        LABEL_TOKEN_BURN: LABEL_TOKEN_BURN,
        LABEL_NEEDS_HUMAN: LABEL_NEEDS_HUMAN,
        LABEL_AGENT_SKIP: LABEL_AGENT_SKIP,
        REASONS: REASONS,
        PREDICATE_ORDER: PREDICATE_ORDER,
        primaryStrike: primaryStrike,
        fixabilityForStrike: fixabilityForStrike,
        buildTitle: buildTitle,
        buildLabels: buildLabels,
        buildBody: buildBody,
        fileIssues: fileIssues,
        anchorNumberFromKey: anchorNumberFromKey
    };
}
