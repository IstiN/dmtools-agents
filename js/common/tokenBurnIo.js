/**
 * tokenBurnIo — the dmtools-globals transport for the token-burn defender.
 *
 * Every snake_case bridge call the defender makes lives here: workflow-run
 * listing, the factory-data token-row read (one gh Contents probe via
 * cli_execute_command — the data branch never exists in local clones),
 * the PR index (open + closed, via `gh api --paginate` NDJSON on
 * cli_execute_command — r4: `gh pr list` has no --paginate flag and the
 * github_list_prs MCP tool ignores the page param, so neither transport
 * could list past the first page/bound; family resolution needs every head
 * ref and the lifecycle guard reads the state), the anchor issue-state probe
 * (D4 — null on failure = ALIVE + surfaced blind-spot), issue labels, PR reviews, issue/PR comments, branch commits,
 * the tb:/wf: dedup search, the closed-issue epoch-mute search
 * (searchClosedIssuesByLabel — `is:closed` + tb: label, the owner-Q4
 * label-only probe; GitHub REST search items are SNAKE_CASE —
 * closed_at — and are normalized to the epoch module's camelCase shape) and the needs-human issue creation (create →
 * add labels, ciAnalystPost flow; `github_assign_issue` is NEVER called —
 * the reaction files deliberately unassigned issues).
 *
 * Payloads normalize through mcpParse (bridge tools return objects, JSON
 * strings or error bodies). Every read fails open to an empty result except
 * fetchTokenRows, whose miss returns null — the entry then skips the whole
 * tick (tokens are decorative, factoryState parity; a transient factory-data
 * failure must never storm P4b "rowless run" false strikes).
 *
 * Tests replace these functions wholesale (jobParams.ioOverrides on the
 * entry, or loadModule mocks shadowing the globals here).
 *
 * GraalJS-compatible: var/plain functions, hoisted requires (gh-823).
 */

'use strict';

var mcpParse = require('./mcpParse.js');
// labelNames: the live-proven REST `{name}`/string label-shape normalizer
// (tokenBurnLandingEvidence) — shared verbatim so the duplication gate sees
// ONE implementation, not a parity copy.
var labelNames = require('./tokenBurnLandingEvidence.js').labelNames;

var DEFAULT_DATA_BRANCH = 'factory-data';
var DEFAULT_TOKENS_ASSET = 'agents-tokens.json';
var DEFAULT_COMMITS_PER_PAGE = 10;

// ── small payload helpers ────────────────────────────────────────────────────

function asList(parsed) {
    if (Array.isArray(parsed)) return parsed;
    if (!parsed) return [];
    return mcpParse.payloadList(parsed) || [];
}

function textOf(execResult) {
    return String((execResult && (execResult.output || execResult.stdout)) || execResult || '');
}

function repoOwner(cfg) { return String((cfg && cfg.owner) || ''); }
function repoName(cfg) { return String((cfg && cfg.name) || ''); }

// ── runs ─────────────────────────────────────────────────────────────────────

/** Concluded-run candidates for the monitored workflow (one listing).
 * The bridge returns RAW GitHub REST records: `name` is the RUN TITLE
 * (raw template junk), the workflow file lives in `path`
 * (`.github/workflows/<file>.yml`), fields are snake_case. Scope
 * derivation happens in tokenBurnEval.runWorkflowName (path basename
 * first, fail-closed). */
function listRuns(cfg) {
    var parsed = mcpParse.parseMcp(github_list_workflow_runs({
        workspace: repoOwner(cfg),
        repository: repoName(cfg),
        workflowId: String((cfg && cfg.workflowFile) || 'ai-teammate.yml'),
        perPage: (cfg && cfg.perPage) || 100
    }));
    return asList(parsed.workflow_runs || parsed.workflowRuns || parsed);
}

// ── factory-data token rows ──────────────────────────────────────────────────

/**
 * `gh api repos/O/R/contents/data/<asset>.json?ref=<branch> --jq .content |
 * base64 -d` → JSON map (keyed issue-N / pr-N), or null on ANY miss
 * (404, transport error, invalid JSON, non-map shape).
 */
/** The gh api fetch command for the factory-data tokens asset. */
function tokensFetchCommand(cfg) {
    var branch = String((cfg && cfg.dataBranch) || DEFAULT_DATA_BRANCH);
    var asset = String((cfg && cfg.tokensAsset) || DEFAULT_TOKENS_ASSET);
    var repo = repoOwner(cfg) + '/' + repoName(cfg);
    return 'gh api repos/' + repo +
        '/contents/data/' + asset + '?ref=' + branch + ' --jq .content | base64 -d';
}

/** The parsed rows map (null on empty/garbage — the skip-the-tick contract). */
function fetchTokenRows(cfg) {
    /** null on empty/garbage/non-map (the skip-the-tick contract; inner —
     *  single caller, module-size ratchet). */
    function parsedTokensMap(raw) {
        if (!raw || !raw.trim()) return null;
        var parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        return parsed;
    }
    try {
        return parsedTokensMap(textOf(cli_execute_command({ command: tokensFetchCommand(cfg) })));
    } catch (e) {
        console.error('token-burn: token-row fetch failed — skipping tick (' + e + ')');
        return null;
    }
}

// ── PR index ─────────────────────────────────────────────────────────────────

function prHeadRefOf(pr) {
    if (!pr) return null;
    var ref = pr.headRefName || (pr.head && pr.head.ref) || pr.head_ref;
    return ref ? String(ref) : null;
}

function indexPrs(index, list) {
    for (var i = 0; i < list.length; i++) {
        var pr = list[i];
        if (!pr || pr.number === undefined || pr.number === null) continue;
        var num = String(pr.number);
        if (!index.byNumber[num]) index.byNumber[num] = pr;
        var head = prHeadRefOf(pr);
        if (head) {
            (index.byHead[head] = index.byHead[head] || []).push(pr);
        }
    }
}

/** The gh CLI command for one state's PR listing (rework r5 quoting):
 *  `gh pr list` has NO --paginate flag (CI run 47034433657, 'unknown
 *  flag'), and the r4 composed string was not shell-safe: dmtools
 *  cli_execute_command runs through /bin/sh, and the UNQUOTED `&` inside
 *  `pulls?state=open&per_page=100` backgrounded the gh command — sh then
 *  tried to execute `--jq` as a command (exit 127, run 47035616957). BOTH
 *  the URL and the jq program are single-quoted; owner/repo/state/perPage
 *  are config strings without quotes (safe to interpolate), and the jq
 *  program contains no single quotes. gh api DOES support --paginate
 *  (verified live: it concatenated the polygon's 100+8 closed pages) and
 *  fetches EVERY page, all-or-throw — a successful call is a COMPLETE
 *  listing by construction. Output is NDJSON via --jq (one line per PR;
 *  --slurp is rejected with --jq, do not add it). per_page reuses
 *  cfg.perPage (default 100). */
function prListCommand(cfg, state) {
    var perPage = cfg && cfg.perPage;
    if (typeof perPage !== 'number' || perPage <= 0) perPage = 100;
    return 'gh api --paginate ' +
        "'repos/" + repoOwner(cfg) + '/' + repoName(cfg) +
        '/pulls?state=' + state + '&per_page=' + perPage + "'" +
        " --jq '.[] | [.number, .state, .head.ref] | @json'";
}

/** One NDJSON line `[162,"closed","feat/token-burn-005"]` → the index row
 *  {number, state, headRefName}; null when the line does not parse. */
function prRowOfLine(line) {
    var row = null;
    try {
        row = JSON.parse(line);
    } catch (eParse) {
        return null;
    }
    if (!Array.isArray(row) || row.length < 3) return null;
    return { number: row[0], state: row[1], headRefName: row[2] };
}

/** The full NDJSON stdout → rows, or null when ANY line fails to parse
 *  (the slice is UNKNOWN — the caller flags listingFailed, never
 *  fail-closed). Empty output is a COMPLETE-EMPTY row list, not a failure
 *  (a repo with zero PRs of that state prints nothing through --jq). */
function parsedPrRows(raw) {
    var text = String(raw === null || raw === undefined ? '' : raw);
    var lines = text.split('\n');
    var rows = [];
    for (var i = 0; i < lines.length; i++) {
        var line = lines[i].replace(/\r$/, '');
        if (!line) continue;
        var row = prRowOfLine(line);
        if (row === null) return null;
        rows.push(row);
    }
    return rows;
}

/** The first of `fields` present (not undefined/null) on the exec result,
 *  stringified — null when none is ('' IS a valid present value: r4, gh
 *  prints NOTHING for zero rows through --jq). */
/** The command stdout, honoring an EXPLICIT empty string (r4: gh prints
 *  NOTHING for zero rows through --jq — '' is a complete-empty listing,
 *  not junk; textOf would stringify the whole result object instead).
 *  Explicit `output` wins over `stdout`; a bare result stringifies. The
 *  first-present-field probe is an inner helper (single caller,
 *  module-size ratchet). */
function commandStdout(execResult) {
    function presentFieldOf(execResult, fields) {
        if (!execResult) return null;
        for (var i = 0; i < fields.length; i++) {
            var v = execResult[fields[i]];
            if (v !== undefined && v !== null) return String(v);
        }
        return null;
    }
    var out = presentFieldOf(execResult, ['output', 'stdout']);
    if (out !== null) return out;
    return execResult ? String(execResult) : '';
}

/** Open + closed PRs indexed by number and head ref (D2: state `closed`
 *  includes merged AND closed-without-merge — the family resolution needs
 *  every PR's head ref, and the lifecycle guard reads the open/closed
 *  state). The result carries two JSON-safe flags the lifecycle guard
 *  consumes as ground truth:
 *    listingFailed    — a state listing threw / returned unparseable output:
 *                       the slice is UNKNOWN, open-PR absence proves nothing;
 *    listingTruncated — kept in the flag CONTRACT for future transports,
 *                       never fired (r3/r4: an unbounded gh api --paginate
 *                       call is complete by construction — no row bound).
 *  Either flag makes 'no open family PR' unprovable — entityLifecycle then
 *  treats the entity as ALIVE and the entry surfaces it in
 *  window.keysWithoutLifecycle (never silently closed, M1b). Absent flags
 *  (hand-built test indexes) mean a complete, trusted index. */
function fetchPrIndex(cfg) {
    var index = { byNumber: {}, byHead: {} };
    var states = ['open', 'closed'];
    var failed = false;
    var truncated = false;
    for (var i = 0; i < states.length; i++) {
        try {
            var rows = parsedPrRows(commandStdout(cli_execute_command({ command: prListCommand(cfg, states[i]) })));
            if (rows === null) {
                failed = true; // unparseable output — the slice is UNKNOWN
                console.error('token-burn: PR listing (' + states[i] + ') returned unparseable output');
                continue;
            }
            indexPrs(index, rows);
        } catch (e) {
            failed = true; // this state's slice is unknown — never fail-closed
            console.error('token-burn: PR listing (' + states[i] + ') failed (' + e + ')');
        }
    }
    index.listingFailed = failed;
    index.listingTruncated = truncated;
    return index;
}

// ── issue labels / reviews / comments / commits ──────────────────────────────

/** The anchor issue's parsed payload, or null on error-body / shape miss
 *  (the bridge returns the error BODY on 404 — guard with the `message`
 *  check, same as sm githubSource gh-601). Throws on transport failure —
 *  the caller owns its catch and its log wording. */
function parsedIssuePayload(cfg, number) {
    var res = github_get_issue({
        workspace: repoOwner(cfg),
        repository: repoName(cfg),
        issueNumber: number
    });
    var obj = (typeof res === 'string') ? mcpParse.parseMcp(res) : res;
    if (!obj || typeof obj !== 'object' || obj.message) return null;
    return obj;
}

/** Issue labels by name ([] when the read fails). */
function fetchIssueLabels(cfg, number) {
    try {
        var obj = parsedIssuePayload(cfg, number);
        return obj ? (Array.isArray(obj.labels) ? obj.labels : []) : [];
    } catch (e) {
        console.error('token-burn: label read failed for #' + number + ' (' + e + ')');
        return [];
    }
}

function fetchReviews(cfg, prNumber) {
    try {
        var parsed = mcpParse.parseMcp(github_list_pr_reviews({
            workspace: repoOwner(cfg),
            repository: repoName(cfg),
            pullRequestId: String(prNumber)
        }));
        return asList(parsed);
    } catch (e) {
        console.error('token-burn: review read failed for PR #' + prNumber + ' (' + e + ')');
        return [];
    }
}

/** The anchor issue's lifecycle state ('open' | 'closed'), or null on ANY
 *  probe failure (transport error, error body, absent state — D4). The
 *  defender treats null as ALIVE (flagging stays possible) and surfaces the
 *  entity in the tick's lifecycle-blind list — never silently blind. */
function fetchIssueState(cfg, number) {
    try {
        var obj = parsedIssuePayload(cfg, number);
        if (!obj) return null;
        return obj.state ? String(obj.state).toLowerCase() : null;
    } catch (e) {
        console.error('token-burn: issue-state probe failed for #' + number + ' (' + e + ')');
        return null;
    }
}

function fetchComments(cfg, ticketNumber) {
    try {
        var parsed = mcpParse.parseMcp(github_get_pr_comments({
            workspace: repoOwner(cfg),
            repository: repoName(cfg),
            pullRequestId: String(ticketNumber)
        }));
        if (Array.isArray(parsed)) return parsed;
        if (parsed && Array.isArray(parsed.comments)) return parsed.comments;
        return asList(parsed.items);
    } catch (e) {
        console.error('token-burn: comment read failed for #' + ticketNumber + ' (' + e + ')');
        return [];
    }
}

/** Recent branch commits (one bounded probe per branch; window filtering
 * happens in the predicates over the returned dates). */
function fetchBranchCommits(cfg, branch) {
    var repo = repoOwner(cfg) + '/' + repoName(cfg);
    var perPage = (cfg && cfg.commitsPerPage) || DEFAULT_COMMITS_PER_PAGE;
    try {
        var raw = textOf(cli_execute_command({ command: 'gh api "repos/' + repo +
            '/commits?sha=' + encodeURIComponent(String(branch)) +
            '&per_page=' + perPage + '"' }));
        return parseCommitList(JSON.parse(raw), branch);
    } catch (e) {
        console.error('token-burn: commit read failed for ' + branch + ' (' + e + ')');
        return [];
    }
}

/** The commit stamp: author date first, committer date second, else null. */
/** One REST commit entry -> {sha, date, message} row (the author/committer
 *  date stamp is an inner helper — single caller, module-size ratchet). */
function commitRowOf(entry) {
    function commitDateOf(commit) {
        return (commit.author && commit.author.date) ||
            (commit.committer && commit.committer.date) || null;
    }
    var e = entry || {};
    var commit = e.commit || {};
    return { sha: e.sha || null, date: commitDateOf(commit),
        message: String(commit.message || '') };
}

/** REST commit list → [{sha, date, message}] rows for the landing-window
 * check; non-array payloads degrade to an empty list (caller logs). */
function parseCommitList(parsed, branch) {
    if (!Array.isArray(parsed)) return [];
    var commits = [];
    for (var i = 0; i < parsed.length; i++) {
        commits.push(commitRowOf(parsed[i]));
    }
    return commits;
}

// ── reaction io (dedup search + creation + anchor ensure) ────────────────────
// Arg-naming split (live-tick fix): the READ bridges above tolerate
// `workspace`/`repository` and stay as-is; the WRITE bridges below
// (github_create_issue / github_add_labels / issue-comment candidates)
// validate `owner`/`repo` and MUST NOT be renamed back. Write bridges:
// createIssue, labelAnchor, commentAnchor (no assignee anywhere — the
// reaction files deliberately unassigned issues).

/** Open issues carrying one label — the tb:/wf: dedup probe. */
function searchOpenIssuesByLabel(cfg, label) {
    try {
        var parsed = mcpParse.parseMcp(github_search_issues({
            query: 'is:open is:issue label:"' + String(label) + '"',
            workspace: repoOwner(cfg),
            repository: repoName(cfg)
        }));
        return asList(parsed.items || parsed);
    } catch (e) {
        console.error('token-burn: issue search failed for ' + label + ' (' + e + ')');
        return [];
    }
}

/** Open issues whose title contains the exact phrase (quoted) — the
 * label-miss dedup fallback (ciAnalystPost findOpenDuplicate parity): an
 * issue created last tick whose github_add_labels FAILED carries no tb:
 * label and would otherwise be re-created every tick. */
function searchOpenIssuesByTitle(cfg, title) {
    try {
        var parsed = mcpParse.parseMcp(github_search_issues({
            query: 'is:open is:issue in:title "' + String(title) + '"',
            workspace: repoOwner(cfg),
            repository: repoName(cfg)
        }));
        return asList(parsed.items || parsed);
    } catch (e) {
        console.error('token-burn: title search failed (' + e + ')');
        return [];
    }
}

/** CLOSED issues carrying one label — the closed-issue epoch-mute probe
 * (owner Q4, 2026-12-08: LABEL-SEARCH ONLY over the entity's tb: dedup
 * label set, NO title probe). `is:closed` filters server-side; the epoch
 * computation (tokenBurnEpoch.strongestEpochFrom) re-checks an EXPLICIT
 * `state` defensively — reopen revokes; a MISSING state accepts (the
 * server filter is the authority). The adapter OWNS the bridge-shape →
 * module-shape translation: GitHub REST search items are SNAKE_CASE
 * (closed_at/created_at — the live polygon drill 2026-12-08 found the
 * camelCase assumption silently rejecting every hit) and the envelope
 * varies (items directly, under .data.items, or a bare list), so every
 * hit is normalized here to { number, state, closedAt } (the 3 keys the
 * epoch module consumes) and stays shape-tolerant — a non-object item
 * passes through as-is, never throws. Fails open to [] on ANY miss (a
 * probe failure = no epoch = the entity keeps its full history window —
 * the pre-feature behavior; never fatal). */
function searchClosedIssuesByLabel(cfg, label) {
    /** ONE hit, dmtools/REST shape → module shape (inner — single caller,
     *  module-size ratchet): closedAt accepts BOTH spellings, extras are
     *  dropped, a non-object passes through untouched (never throws). */
    function normalizedClosedIssue(item) {
        if (!item || typeof item !== 'object') return item;
        return {
            number: item.number,
            state: item.state,
            closedAt: item.closedAt || item.closed_at
        };
    }
    try {
        var parsed = mcpParse.parseMcp(github_search_issues({
            query: 'is:closed is:issue label:"' + String(label) + '"',
            workspace: repoOwner(cfg),
            repository: repoName(cfg)
        }));
        var items = parsed.items || (parsed && parsed.data && parsed.data.items) || asList(parsed);
        var list = Array.isArray(items) ? items : [];
        var out = [];
        for (var i = 0; i < list.length; i++) out.push(normalizedClosedIssue(list[i]));
        return out;
    } catch (e) {
        console.error('token-burn: closed-issue search failed for ' + label + ' (' + e + ')');
        return [];
    }
}

/** Create the needs-human issue, then label it. The label call is
 * non-fatal (the issue exists), but it is NOT self-healing: an unlabeled
 * issue is invisible to the tb: label dedup, so the reaction's dedup
 * falls back to the exact-title search (searchOpenIssuesByTitle,
 * ciAnalystPost findOpenDuplicate parity). NO assignee — unassigned IS
 * the contract; github_assign_issue is never called.
 *
 * Arg naming (live-tick fix): the WRITE bridges (github_create_issue /
 * github_add_labels) validate `owner`/`repo` — `workspace`/`repository`
 * is tolerated by the READ bridges but dies on writes with
 * "requires owner/repo or a composite key/project 'owner/repo'".
 * Parity: trackers.js githubCreateTicket, ciAnalystPost githubIssueArgs. */
function createIssue(cfg, args) {
    /** The created-issue number out of the bridge payload (null when
     *  absent; inner — single caller, module-size ratchet). */
    function createdNumber(created) {
        if (created && created.number !== undefined && created.number !== null) return created.number;
        return null;
    }

    /** The label stamp after creation — non-fatal (the issue exists), but
     *  NOT self-healing: an unlabeled issue is invisible to the tb: label
     *  dedup, so the next tick's exact-title search finds it instead of a
     *  duplicate (inner — single caller, module-size ratchet). */
    function labelCreatedIssue(cfg, number, labels) {
        if (typeof github_add_labels !== 'function' || !labels || labels.length === 0) return;
        try {
            github_add_labels({
                owner: repoOwner(cfg),
                repo: repoName(cfg),
                number: number,
                labels: labels
            });
        } catch (eLabel) {
            console.error('token-burn: labeling #' + number + ' failed (' + eLabel + ')' +
                ' — the next tick\'s exact-title dedup will find this unlabeled issue instead of creating a duplicate');
        }
    }

    if (typeof github_create_issue !== 'function') {
        throw new Error('github_create_issue unavailable');
    }
    var created = mcpParse.parseMcp(github_create_issue({
        owner: repoOwner(cfg),
        repo: repoName(cfg),
        title: String(args.title),
        body: String(args.body)
    }));
    var number = createdNumber(created);
    if (number === null) {
        throw new Error('github_create_issue returned no issue number');
    }
    labelCreatedIssue(cfg, number, args.labels);
    return { number: number, url: created.html_url || created.url || null };
}

/** Stamp labels on the ANCHOR ticket (fix round 5): the factory's leg gate
 * reads the anchor's labels, so `agent:skip` must land on the burning
 * ticket itself, not only on the filed reaction issue. WRITE bridge —
 * `owner`/`repo` naming (same contract as createIssue). */
function labelAnchor(cfg, anchorNumber, labels) {
    if (typeof github_add_labels !== 'function') {
        throw new Error('github_add_labels unavailable');
    }
    return github_add_labels({
        owner: repoOwner(cfg),
        repo: repoName(cfg),
        number: anchorNumber,
        labels: labels
    });
}

/** The anchor ticket's current LABEL NAMES (2026-12-08 ensure-anchor probe):
 *  the reaction skips the stamp when `agent:skip` is already present
 *  (tick idempotent). Read bridge — github_get_issue (workspace/repository
 *  naming tolerated); fails open to [] so a transient read error never
 *  blocks the stamp (re-adding the label is idempotent). REST payloads mix
 *  label shapes ({name} objects and plain strings) — normalized to names
 *  (tokenBurnLandingEvidence labelNames parity). */
function fetchAnchorLabels(cfg, number) {
    var bucket = {};
    bucket[String(number)] = fetchIssueLabels(cfg, number);
    return labelNames({ labels: bucket }, number);
}

/** Comment the ANCHOR ticket once per fresh `agent:skip` stamp (2026-12-08):
 *  the explanation block linking the reaction issue, with the reason and
 *  the human resume instruction. Candidates tried in order (ciAnalystPost
 *  postIssueComment parity); args built ONCE (owner/repo + pullRequestId —
 *  write-bridge naming, ciAnalystPost commentArgs parity); returns
 *  {via, error} — exactly one is set — and never throws (a failed comment
 *  is non-fatal: the stamp holds). */
function commentAnchor(cfg, number, body) {
    var args = {
        owner: repoOwner(cfg),
        repo: repoName(cfg),
        pullRequestId: String(number),
        body: String(body)
    };
    var candidates = [];
    if (typeof github_create_comment === 'function') candidates.push(['github_create_comment', github_create_comment]);
    if (typeof github_add_issue_comment === 'function') candidates.push(['github_add_issue_comment', github_add_issue_comment]);
    if (typeof github_add_pr_comment === 'function') candidates.push(['github_add_pr_comment', github_add_pr_comment]);
    if (candidates.length === 0) {
        return { via: null, error: 'no issue-comment bridge available' };
    }
    var lastError = null;
    for (var cand = 0; cand < candidates.length; cand++) {
        try {
            candidates[cand][1](args);
            return { via: candidates[cand][0], error: null };
        } catch (candErr) {
            lastError = candidates[cand][0] + ': ' + candErr;
            console.error('token-burn: anchor comment via ' + candidates[cand][0] +
                ' failed (' + candErr + ') — trying next candidate');
        }
    }
    return { via: null, error: lastError };
}

// ── evidence orchestration ───────────────────────────────────────────────────

/**
 * Gather the landing-evidence map for the frame's entities (bounded by
 * maxKeysPerTick). `prIndex` is the ALREADY-FETCHED PR index (the entry
 * fetched it for family resolution — reusing it avoids a third listing);
 * omit it and the index is fetched here (call-site parity).
 * Shape (consumed by tokenBurnPredicates):
 *   { prs: {byNumber, byHead}, labels: {<n>: [...]},
 *     reviews: {<n>: [...]}, comments: {<n>: [...]},
 *     commits: {<branch>: [{sha, date, message}]} }
 */
function gatherEvidence(cfg, keyList, prIndex) {
    var evidence = {
        prs: prIndex || fetchPrIndex(cfg),
        labels: {},
        reviews: {},
        comments: {},
        commits: {},
        // MAJOR-1 (review): the coverage set — keys the predicates may
        // evaluate landing evidence for. Keys beyond maxKeysPerTick are
        // NOT covered: their P1/P2/P3/P5/P6 checks would read empty
        // evidence as "nothing landed" and fabricate strikes. findStrikes
        // skips landing predicates for uncovered keys (P4a/P4b stay —
        // tick-wide rowsMap needs no per-key probing). Absent coveredKeys
        // (hand-built evidence) means "everything covered".
        coveredKeys: {}
    };
    probeKeysWithinCap(evidence, cfg, keyList, (cfg && cfg.maxKeysPerTick) || 25);
    return evidence;
}

/** The covered-key probes: the first `cap` keyFrames with a resolvable
 *  number get their landing evidence probed (MAJOR-1: keys beyond the cap
 *  are NOT covered — findStrikes skips their landing predicates). */
function probeKeysWithinCap(evidence, cfg, keyList, cap) {
    var keys = Array.isArray(keyList) ? keyList : [];
    for (var i = 0; i < keys.length && i < cap; i++) {
        var keyFrame = keys[i];
        if (keyFrame.number === null || keyFrame.number === undefined) continue;
        evidence.coveredKeys[keyFrame.key] = true;
        probeKeyEvidence(evidence, cfg, keyFrame);
    }
}

/** Per-key landing probes: labels, comments, review objects and branch
 * commits for ONE key. Review objects: pr-N keys review their own PR;
 * gh-N keys review the dev PR the factory opened (head ai/gh-N) — its
 * review objects are P2 landing evidence exactly like the ticket verdict
 * comment. All probes are memoized per number/branch (twin keys share). */
/** Memoized fetch: write the probe result once per map slot. */
function memoFetch(map, key, fetch) {
    if (map[key] === undefined) map[key] = fetch();
}

/** The family dev branch for one config (r2 FINDING 1): devBranchPrefix is
 *  the ONE prefix knob — the family join, the review targets, the merged
 *  anchor and the branch-commit probes all derive from it. */
function familyBranch(cfg, n) {
    return String((cfg && cfg.devBranchPrefix) || 'ai/gh-') + n;
}

/** The PR numbers whose review objects are landing evidence for one key:
 *  pr-N keys review their own PR; gh-N keys review the dev PR the factory
 *  opened (head devBranchPrefix + N). */
function reviewNumbersFor(keyFrame, evidence, n, cfg) {
    if (keyFrame.kind === 'pr') return [n];
    return (evidence.prs.byHead[familyBranch(cfg, n)] || []).map(function (p) { return p.number; });
}

/** The family's MEMBER PR conversation numbers (r2 FINDING 2): the pr-M
 *  source keys other than the entity's own number — PR-titled runs may
 *  post their verdict comments on the PR conversation, so those threads
 *  are landing-evidence surfaces too. */
function memberPrNumbers(keyFrame, n) {
    var keys = keyFrame.sourceKeys || [];
    var numbers = [];
    for (var i = 0; i < keys.length; i++) {
        var m = /^pr-(\d+)$/.exec(String(keys[i]));
        if (m && parseInt(m[1], 10) !== n) numbers.push(parseInt(m[1], 10));
    }
    return numbers;
}

/** Probe the member PR conversations' comments (r2 FINDING 2): the marker-
 *  comment landing probe unions the anchor issue AND the member threads. */
function probeMemberComments(evidence, cfg, keyFrame, n) {
    var members = memberPrNumbers(keyFrame, n);
    for (var i = 0; i < members.length; i++) {
        memoFetch(evidence.comments, String(members[i]), function () {
            return fetchComments(cfg, members[i]);
        });
    }
}

/** Per-key landing probes: labels, comments, review objects and branch
 * commits for ONE key. All probes are memoized per number/branch (twin keys
 * share). */
function probeKeyEvidence(evidence, cfg, keyFrame) {
    var n = keyFrame.number;
    memoFetch(evidence.labels, String(n), function () { return fetchIssueLabels(cfg, n); });
    memoFetch(evidence.comments, String(n), function () { return fetchComments(cfg, n); });
    probeMemberComments(evidence, cfg, keyFrame, n);
    var reviewNumbers = reviewNumbersFor(keyFrame, evidence, n, cfg);
    for (var r = 0; r < reviewNumbers.length; r++) {
        memoFetch(evidence.reviews, String(reviewNumbers[r]), function () {
            return fetchReviews(cfg, reviewNumbers[r]);
        });
    }
    var branch = keyFrame.kind === 'pr' ? null : familyBranch(cfg, n);
    if (branch) memoFetch(evidence.commits, branch, function () { return fetchBranchCommits(cfg, branch); });
}

// ── the io object (entry replaces methods via jobParams.ioOverrides) ─────────

function defaultIo() {
    return {
        listRuns: function (cfg) { return listRuns(cfg); },
        fetchTokenRows: function (cfg) { return fetchTokenRows(cfg); },
        fetchPrIndex: function (cfg) { return fetchPrIndex(cfg); },
        fetchIssueState: function (cfg, n) { return fetchIssueState(cfg, n); },
        fetchIssueLabels: function (cfg, n) { return fetchIssueLabels(cfg, n); },
        fetchReviews: function (cfg, n) { return fetchReviews(cfg, n); },
        fetchComments: function (cfg, n) { return fetchComments(cfg, n); },
        fetchBranchCommits: function (cfg, branch) { return fetchBranchCommits(cfg, branch); },
        searchOpenIssuesByLabel: function (cfg, label) { return searchOpenIssuesByLabel(cfg, label); },
        searchOpenIssuesByTitle: function (cfg, title) { return searchOpenIssuesByTitle(cfg, title); },
        searchClosedIssuesByLabel: function (cfg, label) { return searchClosedIssuesByLabel(cfg, label); },
        createIssue: function (cfg, args) { return createIssue(cfg, args); },
        labelAnchor: function (cfg, anchorNumber, labels) { return labelAnchor(cfg, anchorNumber, labels); },
        fetchAnchorLabels: function (cfg, n) { return fetchAnchorLabels(cfg, n); },
        commentAnchor: function (cfg, n, body) { return commentAnchor(cfg, n, body); },
        gatherEvidence: function (cfg, keyList, prIndex) { return gatherEvidence(cfg, keyList, prIndex); }
    };
}

// ── exports ──────────────────────────────────────────────────────────────────

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        defaultIo: defaultIo,
        listRuns: listRuns,
        fetchTokenRows: fetchTokenRows,
        fetchPrIndex: fetchPrIndex,
        fetchIssueState: fetchIssueState,
        fetchIssueLabels: fetchIssueLabels,
        fetchReviews: fetchReviews,
        fetchComments: fetchComments,
        fetchBranchCommits: fetchBranchCommits,
        searchOpenIssuesByLabel: searchOpenIssuesByLabel,
        searchOpenIssuesByTitle: searchOpenIssuesByTitle,
        searchClosedIssuesByLabel: searchClosedIssuesByLabel,
        createIssue: createIssue,
        labelAnchor: labelAnchor,
        fetchAnchorLabels: fetchAnchorLabels,
        commentAnchor: commentAnchor,
        gatherEvidence: gatherEvidence,
        prHeadRefOf: prHeadRefOf
    };
}
