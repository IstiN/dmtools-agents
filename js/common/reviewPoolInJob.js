/**
 * reviewPoolInJob.js — gh-1471 in-job specialist round executor.
 * Runs specialists in parallel under timeout -k 60 N (fail-open, per-run state).
 */
var candidatesModule = require('./reviewPoolCandidates.js');
var poolModule = require('./reviewPool.js');
var reviewPolicy = require('./reviewPolicy.js');
var reviewVerdicts = require('./reviewVerdicts.js');
var runAgentPath = require('./runAgentPath.js');

var MODULE_DIRNAME = typeof __dirname === 'string' ? __dirname : '';
var PACK_PREFIX = runAgentPath.resolvePackPrefix(null, MODULE_DIRNAME, 'agents/');
var RUN_AGENT_REL = PACK_PREFIX + 'scripts/run-agent.sh';
function packPrefixOf(roundCtx) {
    var s = roundCtx && roundCtx.runAgentScript;
    return s ? runAgentPath.resolvePackPrefix({ cliCommands: [s] }, MODULE_DIRNAME, PACK_PREFIX) : PACK_PREFIX;
}
var SAFE_IDENTIFIER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
var DEFAULT_SPECIALIST_TIMEOUT_SECONDS = 900;
var DEFAULT_ROUND_BUDGET_SECONDS = 1800; // 30 minutes — the outer batch cap must EXCEED the per-specialist 900s cap (the review finding: 180 made the units bug — 3 minutes killed the batch before any specialist could finish)
var CANDIDATES_FILE_PREFIX = 'pr_review_candidates-';
var COVERAGE_FILE_PREFIX = 'pr_review_coverage-';

/** 'first' on a clean review, 'hunks' on a re-review with new hunks. */
function roundTypeOf(roundCtx) {
    return roundCtx && roundCtx.hasNewHunks ? 'hunks' : 'first';
}

/** §6 gating for one skill on this round (base never runs as specialist). */
function specialistRunsOnRound(skill, roundCtx) {
    if (!skill || skill.isEnabled === false) return false;
    if (skill.name === 'base') return false;
    var state = {
        firstDone: false,
        hasNewHunks: !!(roundCtx && roundCtx.hasNewHunks),
        hunksHitTrigger: poolModule.triggerPathsHit(skill.triggerPaths,
            (roundCtx && roundCtx.newHunkPaths) || [])
    };
    return poolModule.reviewerShouldRun(skill, state);
}

function selectSpecialists(pool, roundCtx) {
    var reviewers = (pool && pool.reviewers) || [];
    var selected = [];
    for (var i = 0; i < reviewers.length; i++) {
        if (specialistRunsOnRound(reviewers[i], roundCtx)) selected.push(reviewers[i]);
    }
    return selected;
}

/** Coverage-file memory block from the previous pass. */
function prevCoverageSection(prev) {
    return [
        '',
        '### Your previous pass (head ' + (prev.head || '?') + ')',
        '',
        '- Covered then: ' + (prev.covered.length > 0 ? prev.covered.map(function(p) { return '`' + p + '`'; }).join(', ') : '(none)'),
        '- Pending then (never finished): ' + (prev.pending.length > 0 ? prev.pending.map(function(p) { return '`' + p + '`'; }).join(', ') : '(none)'),
        '- SKIP the covered files that are NOT in the current hunks — they are',
        '  unchanged since your pass (machine-verified; the hunks file is the delta',
        '  since the last reviewed head).',
        '- REVIEW: every current-hunks path PLUS every still-pending file —',
        '  start with the pending ones, they are the oldest debt.'
    ];
}

function coverageSection(roundCtx, prev) {
    var head = String((roundCtx && roundCtx.headSha) || '');
    var lines = [
        '## Coverage file (the only thing that survives your session)',
        '',
        '- File: `' + coveragePathOf('__REVIEWER__') + '` — write it FIRST, before any review:',
        '  ```json',
        '  { "reviewer": "__REVIEWER__", "head": "' + head + '",',
        '    "covered": [],',
        '    "pending": ["<every repo file you plan to review>"],',
        '    "truncated": false, "at": "<iso timestamp>" }',
        '  ```',
        '- Move files `pending` → `covered` as you finish them (re-write the file).',
        '- NEAR THE CAP: set `"truncated": true` — unfinished files stay `pending`.'
    ];
    if (prev && (prev.covered.length > 0 || prev.pending.length > 0)) {
        lines = lines.concat(prevCoverageSection(prev));
    }
    return lines.join('\n');
}

/** Diff file for the round (hunks delta on re-reviews, full diff on first). */
function diffFileOf(roundCtx) {
    if (roundCtx && roundCtx.diffFile) return roundCtx.diffFile;
    var ticket = (roundCtx && roundCtx.ticketKey) || '';
    return roundCtx && roundCtx.hasNewHunks
        ? 'input/' + ticket + '/pr_new_hunks.txt'
        : 'input/' + ticket + '/pr_diff.txt';
}

/** Read-first + round-context block for the specialist prompt. */
function specialistContextLines(skill, roundCtx) {
    var pfx = packPrefixOf(roundCtx);
    var ref = skill.options && skill.options.referencePack;
    return [
        '- Lens: `' + pfx + (skill.lens || '') + '`',
        (ref ? '- Reference pack: `' + pfx + ref + '`\n' : '') +
        '- Candidates contract: `' + pfx + 'instructions/pr_review/base/output_rules.md`',
        '  (the candidates-only output section — your ONLY output)',
        '- Diff under review: `' + diffFileOf(roundCtx) + '` —',
        '  AUTHORITATIVE and pre-verified by the machine: review its content as',
        '  given (the repo checkout provides the surrounding files)',
        '',
        '## Round context',
        '',
        '- round: `' + roundTypeOf(roundCtx) + '`',
        '- head sha (mandatory in the output): `' + (roundCtx.headSha || '') + '`',
        (roundCtx.hasNewHunks
            ? '- re-review with new hunks; scope your findings to the hunks\' paths'
            : '- first full review of the PR head')
    ];
}

function buildSpecialistPrompt(skill, roundCtx, prevCoverage) {
    var name = skill.name;
    var lines = [
        '# Reviewer pool specialist — ' + name + ' (in-job round)',
        '',
        'Role: ' + (skill.roleLine || ('Specialized reviewer — ' + name)) + '.',
        'You are ONE lens of a multi-reviewer pool. A separate aggregation step',
        'merges your candidates with the other reviewers\' — you write NOTHING to',
        'the pull request itself: no comments, no reviews, no labels.',
        '',
        '## Read first',
        ''
    ].concat(specialistContextLines(skill, roundCtx), [
        '',
        '## Time-box (hard)',
        '',
        '- This session is capped at 15 minutes. A session without the',
        '  candidates file on disk when the cap hits is discarded as',
        '  unavailable — the round proceeds without it.',
        '- The diff file above is the ENTIRE scope: read it once, read the',
        '  touched repo files as needed, then WRITE the candidates file.',
        '- Do not audit the surrounding machinery (the pool, the runner, the',
        '  docs) — your lens applies to the PR\'s code changes only.',
        '- Write the candidates file EARLY: an empty valid file beats a',
        '  brilliant analysis that never lands.',
        '- INCREMENTAL WRITES: as soon as you have your first finding, write',
        '  the candidates file — then re-write it as you find more. The',
        '  runner reads the file\'s LAST state after your session ends, so',
        '  whatever landed on disk before the cap IS the round\'s result.',
        '- NEAR THE CAP: write immediately what you managed to review and set',
        '  `"truncated": true` — a partial honest record is a valid result;',
        '  silence is not. Do not pad to seem complete.',
        '',
        coverageSection(roundCtx, prevCoverage).split('__REVIEWER__').join(name),
        '## Output contract (strict)',
        '',
        'Write EXACTLY ONE file: `' + candidatesPathOf(name) + '` with this JSON shape:',
        '',
        '```json',
        '{',
        '  "reviewer": "' + name + '",',
        '  "head": "<the head sha above>",',
        '  "candidates": [ { "severity": "...", "path": "...", "line": 0,',
        '                    "body": "...", "claim": "..." } ],',
        '  "count": 0,',
        '  "truncated": false,',
        '  "at": "<iso timestamp>"',
        '}',
        '```',
        '',
        '- `severity` uses the lens\' allowed tiers (skill mayRaise: ' +
            JSON.stringify(skill.mayRaise || []) + ').',
        '- Empty `candidates` is a valid result (say nothing rather than pad).',
        '- When done, STOP. No summary prose, no side effects.'
    ]);
    return lines.join('\n');
}

function candidatesPathOf(reviewer) {
    return 'outputs/' + CANDIDATES_FILE_PREFIX + reviewer + '.json';
}

/** The gh-775 bounded-invocation shape (TERM at N, KILL 60s later). */
function buildSpecialistCommand(promptPath, timeoutSeconds, runAgentScript) {
    var inner = 'bash ' + (runAgentScript || RUN_AGENT_REL) + ' ' + promptPath;
    var t = parseInt(timeoutSeconds, 10);
    if (!(t > 0)) t = DEFAULT_SPECIALIST_TIMEOUT_SECONDS;
    return 'bash -c "timeout -k 60 ' + t + ' ' + inner + '"';
}

/** Gate-safe single-line batch command via scripts/run-specialist-pool.sh so cli_execute_command never hits validateNoShellInjection (#1627). */
function buildBatchCommand(promptPaths, timeoutSeconds, budgetSeconds, runAgentScript) {
    var t = parseInt(timeoutSeconds, 10);
    if (!(t > 0)) t = DEFAULT_SPECIALIST_TIMEOUT_SECONDS;
    var b = parseInt(budgetSeconds, 10);
    if (!(b > 0)) b = DEFAULT_ROUND_BUDGET_SECONDS;
    var run = runAgentScript || RUN_AGENT_REL;
    var pfx = runAgentScript
        ? runAgentPath.resolvePackPrefix({ cliCommands: [runAgentScript] }, MODULE_DIRNAME, PACK_PREFIX)
        : PACK_PREFIX;
    return 'bash ' + pfx + 'scripts/run-specialist-pool.sh ' + b + ' ' + t + ' ' + run +
        ((promptPaths && promptPaths.length > 0) ? ' ' + promptPaths.join(' ') : '');
}

/** Spawns the specialist batch and fails open on spawn-level errors. */
function spawnBatchOf(prepped, io, out, roundCtx) {
    if (prepped.length === 0) return;
    var r = roundCtx || {};
    out.command = buildBatchCommand(
        prepped.map(function(p) { return p.base.promptPath; }),
        r.specialistTimeoutSeconds, r.roundBudgetSeconds, r.runAgentScript);
    try {
        io.executeCommand(out.command);
        return;
    } catch (eSpawn) {
        for (var s = 0; s < prepped.length; s++) {
            var failed = fail(prepped[s].base, 'spawn failed: ' + (eSpawn.message || String(eSpawn)));
            out.results.push(failed);
            out.unavailable.push(prepped[s].skill.name);
            var note = coverageNoteOf(io, prepped[s].skill.name, failed);
            if (note) out.coverageNotes.push(note);
        }
        prepped.length = 0;
    }
}

function runSpecialists(io, pool, roundCtx) {
    var selected = selectSpecialists(pool, roundCtx);
    var out = { completed: [], unavailable: [], candidates: [], results: [],
        command: '', coverageNotes: [] };
    var prepped = [];
    for (var i = 0; i < selected.length; i++) {
        var prep = prepOneSpecialist(io, selected[i], roundCtx);
        if (!prep.base.ok) {
            out.results.push(prep.base);
            out.unavailable.push(selected[i].name);
            if (prep.coverageNote) out.coverageNotes.push(prep.coverageNote);
            continue;
        }
        prepped.push(prep);
    }
    spawnBatchOf(prepped, io, out, roundCtx);
    for (var j = 0; j < prepped.length; j++) {
        var outcome = readOneOutcome(io, prepped[j].skill, roundCtx, prepped[j].base);
        out.results.push(outcome.base);
        if (outcome.base.ok) {
            out.completed.push(prepped[j].skill.name);
            out.candidates.push(outcome.base.record);
        } else {
            out.unavailable.push(prepped[j].skill.name);
            if (outcome.coverageNote) out.coverageNotes.push(outcome.coverageNote);
        }
    }
    return out;
}

/** Prompt write + the previous-coverage read. A refusal (unsafe identifier)
 * is a result — the specialist never spawns. */
function prepOneSpecialist(io, skill, roundCtx) {
    var name = skill.name;
    var base = { reviewer: name, ok: false, reason: '', phase: 'prep' };
    var ticket = String((roundCtx && roundCtx.ticketKey) || '');
    if (!SAFE_IDENTIFIER_RE.test(name) || (ticket && !SAFE_IDENTIFIER_RE.test(ticket))) {
        return { base: fail(base, 'unsafe identifier — refusing to compose the spawn command') };
    }
    try {
        var prev = readCoverage(io, name);
        var promptPath = writePromptFile(io, skill, roundCtx, prev);
        base.promptPath = promptPath;
        base.ok = true;
        return { base: base, skill: skill };
    } catch (e) {
        return { base: fail(base, e.message || String(e)) };
    }
}

/** The post-session read: candidates schema + same-head + the coverage note
 * for a session that died without candidates but left memory behind. */
function readOneOutcome(io, skill, roundCtx, base) {
    var name = skill.name;
    var raw;
    try { raw = io.readFile(candidatesPathOf(name)); } catch (eRead) { raw = null; }
    if (!raw) {
        return { base: fail(base, 'no candidates file after the session'), coverageNote: coverageNoteOf(io, name, base) };
    }
    var record = null;
    try { record = candidatesModule.candidatesRecordFromPayload(JSON.parse(raw)); } catch (eParse) { record = null; }
    if (!record) {
        return { base: fail(base, 'invalid candidates record (reviewer/head/candidates required)'),
            coverageNote: coverageNoteOf(io, name, base) };
    }
    if (roundCtx.headSha && !reviewVerdicts.sameHead(record.head, roundCtx.headSha)) {
        return { base: fail(base, 'stale candidates (head ' + record.head + ' != ' + roundCtx.headSha + ')') };
    }
    record.reviewer = name;
    base.ok = true;
    base.record = record;
    return { base: base };
}

/** The killed-but-covered note: a session without candidates that left
 * coverage memory — the next pass continues it (never a silent gap). */
function coverageNoteOf(io, reviewer, base) {
    var cov = readCoverage(io, reviewer);
    if (!cov || (cov.covered.length === 0 && cov.pending.length === 0)) return null;
    return {
        reviewer: reviewer,
        text: 'no candidates — coverage memory persisted (' +
            'covered ' + cov.covered.length + ', pending ' + cov.pending.length +
            '); the next pass continues it'
    };
}

/** The prompt file: input/<ticket>/pool_specialist-<name>.md (or the
 * roundCtx override) — the coverage memory rides the prompt content. */
function writePromptFile(io, skill, roundCtx, prevCoverage) {
    var file = roundCtx.promptPathOf
        ? roundCtx.promptPathOf(skill)
        : 'input/' + (roundCtx.ticketKey || 'pool') + '/pool_specialist-' + skill.name + '.md';
    var written = io.writeFile(file, buildSpecialistPrompt(skill, roundCtx, prevCoverage));
    return written || file;
}

function fail(base, reason) {
    return Object.assign({}, base, { ok: false, reason: reason });
}

/**
 * One specialist's file-driven outcome classification: the candidates
 * payload parse, the record validation and the same-head check — with the
 * human-readable reason for every unavailable shape.
 */
function specialistOutcomeRecord(raw, roundCtx, name) {
    if (!raw) return { reason: 'no candidates file' };
    var record = null;
    try {
        record = candidatesModule.candidatesRecordFromPayload(JSON.parse(raw));
    } catch (eParse) {
        record = null;
    }
    if (!record) return { reason: 'invalid candidates record (reviewer/head/candidates required)' };
    // The original truth table: a missing round head is NOT a same-head
    // match either — the record classifies stale (the outcome consumer
    // always resolves the head first; the guard stays defensive).
    var sameHeadOk = record && roundCtx.headSha && reviewVerdicts.sameHead(record.head, roundCtx.headSha);
    if (!sameHeadOk) {
        return { reason: 'stale candidates (head ' + record.head + ')' };
    }
    record.reviewer = name;
    return { record: record };
}

function readSpecialistOutcomes(io, pool, roundCtx) {
    var selected = selectSpecialists(pool, roundCtx);
    var out = { completed: [], unavailable: [], candidates: [], results: [], coverageNotes: [] };
    for (var i = 0; i < selected.length; i++) {
        var name = selected[i].name;
        var raw = null;
        try {
            raw = io.readFile(candidatesPathOf(name));
        } catch (eRead) {
            raw = null;
        }
        var outcome = specialistOutcomeRecord(raw, roundCtx, name);
        if (outcome.record) {
            out.completed.push(name);
            out.candidates.push(outcome.record);
            out.results.push({ reviewer: name, ok: true });
        } else {
            out.unavailable.push(name);
            out.results.push({ reviewer: name, ok: false, reason: outcome.reason });
            // The continuation note ONLY for a specialist that did NOT
            // deliver candidates (the review finding: the block previously
            // ran for every specialist — a completed one would get a lying
            // "no candidates" note while its candidates were accepted).
            var cov = readCoverage(io, name);
            if (cov && (cov.covered.length > 0 || cov.pending.length > 0)) {
                out.coverageNotes.push({
                    reviewer: name,
                    text: 'no candidates — coverage memory persisted (covered ' +
                        cov.covered.length + ', pending ' + cov.pending.length +
                        '); the next pass continues it'
                });
            }
        }
    }
    return out;
}

/** Minimal in-memory io for unit tests and local probes. */
function memoryIo(seedFiles, executor) {
    var files = seedFiles || {};
    return {
        files: files,
        executeCommand: executor || function() {},
        writeFile: function(p, content) { files[p] = String(content); },
        readFile: function(p) {
            return Object.prototype.hasOwnProperty.call(files, p) ? files[p] : null;
        },
        nowIso: function() { return new Date().toISOString(); }
    };
}

/** The per-reviewer coverage file — the ONLY thing that survives a killed
 * session: the next pass continues where this one stopped. */
function coveragePathOf(reviewer) {
    return 'outputs/' + COVERAGE_FILE_PREFIX + reviewer + '.json';
}

/** Validates parsed coverage payload shape ({reviewer, covered[], pending[]}). */
function coverageShapeOk(parsed, reviewer) {
    if (!parsed || typeof parsed !== 'object') return false;
    if (String(parsed.reviewer || '') !== reviewer) return false;
    if (!Array.isArray(parsed.covered) || !Array.isArray(parsed.pending)) return false;
    return true;
}

function readCoverage(io, reviewer) {
    var raw;
    try {
        raw = io.readFile(coveragePathOf(reviewer));
    } catch (eRead) { return null; }
    if (!raw) return null;
    var parsed;
    try { parsed = JSON.parse(raw); } catch (eParse) { return null; }
    if (!coverageShapeOk(parsed, reviewer)) return null;
    return {
        reviewer: reviewer,
        head: String(parsed.head || ''),
        covered: parsed.covered.map(function(p) { return String(p); }),
        pending: parsed.pending.map(function(p) { return String(p); }),
        truncated: parsed.truncated === true
    };
}

module.exports = {
    SAFE_IDENTIFIER_RE: SAFE_IDENTIFIER_RE,
    DEFAULT_ROUND_BUDGET_SECONDS: DEFAULT_ROUND_BUDGET_SECONDS,
    buildBatchCommand: buildBatchCommand,
    coveragePathOf: coveragePathOf,
    readCoverage: readCoverage,
    roundTypeOf: roundTypeOf,
    selectSpecialists: selectSpecialists,
    buildSpecialistPrompt: buildSpecialistPrompt,
    coverageSection: coverageSection,
    candidatesPathOf: candidatesPathOf,
    buildSpecialistCommand: buildSpecialistCommand,
    runSpecialists: runSpecialists,
    readSpecialistOutcomes: readSpecialistOutcomes,
    memoryIo: memoryIo,
    DEFAULT_SPECIALIST_TIMEOUT_SECONDS: DEFAULT_SPECIALIST_TIMEOUT_SECONDS
};
