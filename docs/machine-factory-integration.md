# Machine Loop Factory — Integration Guide

How to install the AI development factory (dev → PR → CI → review → merge,
fully autonomous, human only files issues) into a GitHub repository using
dmtools + dmtools-agents. This setup powers autonomous PR loops on GitHub;
the same recipe ports to any repository, including non-dmtools
projects.

---

## 1. What you get

```
            ┌──────────────────────── the loop ────────────────────────┐
 issue with  │                                                          │
 agent:dev ──┤  dev leg ──► PR ──► CI (quality) ──► review leg ──┬─► APPROVE ─► merge ─► issue closed
             │   (fa)                (GitHub Actions)   (fa+kimi  │
             │                          │ red?           queue)   └─► CHANGES ─► rework leg ─┐
             │                          ▼                                              │
             │                    rework leg ◄───────────────────────────────────────────┘
             └──────────────────────────────────────────────────────────────────────────┘
 SM watchdog (cron */10, deterministic, no LLM): sees dead letters, stale
 labels, review-ready PRs, approved PRs → dispatches the right leg, merges
 (FIFO, 1 per tick), recovers stuck cycles.
```

Design invariants:

- **The tracker is the state machine.** GitHub issue labels + PR facts are
  the single source of truth. No SM-side database: every tick re-derives
  state from the API (level-triggered controller — a lost event cannot
  corrupt the loop; the next tick heals it).
- **Two state carriers**: an issue (the normal case — label lifecycle on
  the issue, the linked PR enriches observations like `prChecks`), or a PR
  alone (`type: 'pr'` rules — for PRs born without an issue).
- **SM is deterministic** (JSRunner, no LLM): the loop can always converge
  even when every AI leg is down.

---

## 2. Components

| Component | Where | Role |
|---|---|---|
| **factory/teammate.yml** | **dmtools-agents** (`.github/workflows/factory/`, reusable) | the legs: `guard → dev/review/rework` jobs, dmtools + `fa` agent |
| **factory/sm.yml** | **dmtools-agents** (reusable) | SM watchdog tick: rules → reconcile |
| thin stubs (~15 lines each) | target repo `.github/workflows/` | ONLY triggers + concurrency + `uses:` call |
| `smAgent.js` + `sm/` | dmtools-agents (`js/smAgent.js`, `js/sm/sources/`, `js/common/smProvider.js`) | engine: rules → state query → dispatch/local execution |
| `sm_github.json` | dmtools-agents (repo root) | default GitHub rule pack |
| runners (`fa-*.json`) | dmtools-agents (`configs/runners/`) | per-leg agent configs (prompts, models, timers) |
| `.dmtools/config.js` | target repo root | repo-specific overrides (rules, repository, workflow names) |
| `merge-trigger.yml` | target repo (optional fast-path) | merges on `pr_approved` + green main (`workflow_run` cannot live in a reusable) |
| `auto-update-prs.yml` | target repo (optional) | blanket branch updates — see §9 before enabling |

The factory workflows are **reusable** (`workflow_call`): they execute in
the CALLER's context — `github.repository`, `vars.*` and `secrets.*`
resolve from the target repo, and the engine is self-pinned via
`github.workflow_ref` (runners/scripts always match the invoked ref). The
dmtools CLI installs from its release asset (version-locked), so the
target repo needs no copies of anything.

Per-repo config acquisition is **SCM-neutral** (gh-1421): when a job runs
checkout-less, the engine fetches `.dmtools/config.js` from the repo's
default branch through its own scm layer (`js/common/remoteProjectConfig.js`
— the `github_get_file_contents` / `gitlab_get_file_contents` bridge
primitives, one fetch per run, fail-open to defaults; local candidates keep
absolute precedence). **Deletion note** — this retires the workflow-side
`gh api repos/{repo}/contents/...` config-fetch step (the
dmtools-agentic-workflows#91 stopgap in `factory-merge-trigger.yml`):
workflows no longer fetch per-repo config themselves, so delete the
stopgap step when upgrading the engine past gh-1421 — a GitLab (or any
future provider) funnel needs no per-SCM fetch.

---

## 3. Prerequisites

### 3.1 Repo settings
- **Branch protection on `main`, strict**: required checks = your quality
  workflow's jobs; require branches up to date. The machine only merges
  `CLEAN` PRs, so protection defines "ready".
- Actions → Allow all actions (or allowlist `dmtools`, `sub-mod`, `ephm`).

### 3.2 Secrets (repo or org)

| Secret | Used by | Notes |
|---|---|---|
| `SOURCE_GITHUB_TOKEN` | ai-teammate legs, auto-update | **PAT of the machine account** (not the default `GITHUB_TOKEN`): labels added with `GITHUB_TOKEN` do not fire `issues:` events (#116 lesson), and bot pushes must not be `github-actions[bot]` (non-collaborator → runs land in `action_required`). |
| `PAT_TOKEN` | auto-update (first choice) | owner PAT; pushes with it definitely trigger downstream CI |
| `ENV_KEY_1..6` | all fa legs | generic provider key slots: a queue entry references one by name via `apiKeyEnv: "ENV_KEY_n"` — provider/model/baseUrl stay in the queue JSON, only the key env name is generic. Slot numbering convention: **slot 1 = primary coding key**. `ENV_KEY_n_BASE64` twins accepted. Multi-account failover for generic slots = explicit extra queue entries in failover order (§6). |
| `CUSTOM_PROVIDER_KEY1..3` (+ `_NAME`) | *(workflows-repo pass-through only)* | **DEPRECATED** — superseded by the `ENV_KEY_1..6` generic slots + queue `apiKeyEnv` mapping above; pass-through still wired during the transition, removal pending the deprecation window. |
| `JIRA_KEY` / `CONFLUENCE_KEY` / `FIGMA_KEY` / `TESTRAIL_KEY` / `XRAY_KEY` / `SHAREPOINT_KEY` / `TEAMS_KEY` | tool integrations (as wired by the workflow pass-through) | **well-known tool secrets, self-describing names** — the `<TOOL>_KEY` pool of the two-pool convention: `ENV_KEY_1..6` = AI-provider key slots (slot→provider mapping lives in the provider queue JSON `apiKeyEnv`); `<TOOL>_KEY` = tool secrets whose name says what they are. Absent secret = empty env = harmless; future integrations read the env without workflow edits. Workflow pass-through lives in the workflows repo (dmtools-agentic-workflows#103). Existing `JIRA_LOGIN_PASS_TOKEN` / `JIRA_AUTH_TYPE` / `ADO_PAT_TOKEN` / `GITLAB_TOKEN` / `BITBUCKET_TOKEN` are **untouched** and remain the wired auth for those trackers. |
| `ZAI_CODE_KEY` | dev/rework legs | z.ai API key (glm) — legacy provider-named key, **deprecated for migration** to the generic slots above |
| `KIMI_REVIEW_KEY` | review leg | kimi API key — legacy provider-named key, **deprecated for migration** to the generic slots above |

### 3.3 Variables (repo or org)

| Var | Example | Notes |
|---|---|---|
| `FA_VERSION_MACHINE` | `v0.1.392` | pins the `fa` CLI for the machine; falls back `FA_VERSION` (org) → `latest` |
| `DMTOOLS_VERSION` | `v0.1.14` | pins the dmtools CLI release bundle the workflows install |
| `FLUTTER_VERSION` | `stable` | Flutter SDK for agent work, cached per version (flutter-action). Empty string opts out — pure-Dart targets provision `dart` instead (see `DART_VERSION`) |
| `DART_VERSION` | *(auto)* | Dart SDK for legs on Dart repos (gh-918): hosted runner images ship **no** `dart`, and without it a rework leg cannot run `dart analyze/test/format` or `crap4dart check` to see or verify gate violations. `setup/dart.sh [stable\|beta\|dev\|<version>]` resolves the target the way the repo's own toolchain intent does (gh-1137) — explicit value, else a `.dart-version` pin at the repo root, else the `dart-lang/setup-dart` step's `sdk:`/`channel:` inputs in the repo's own quality workflow, else stable **with a loud warning** that local format/analyzer results may differ from CI. A repo with no `pubspec.yaml` at all skips the install (no SDK is fetched for non-Dart legs). Installs from the same dart-archive CDN under `~/.dart-sdk` and puts it on PATH for the leg session. `DART_VERSION` is a pure input pin: `dart.sh` exports only `DART_HOME`, so a later bare `dart.sh` in the same job still re-resolves (and `setup/cache.sh dart` keys restore/save identically). Dart-repo runners add `bash agents/setup/dart.sh` to `customParams.setupCommands`; the cache key is `DART_CACHE_*` (`setup/cache.sh dart`). `dart.sh summary` (network-free) prints the leg-summary line `toolchain: dart <version> (CI: <pin>, match: yes/no)` — the dev/rework post actions append it to `outputs/response.md` via `js/common/toolchainSummary.js`, so every format/analyzer claim in the summary is checkable against the SDK the leg actually verified with |
| `SM_AGENTS_REF` | `<sha>` | pin of dmtools-agents the SM uses (a branch **hash**, not a mutable ref) |
| `MERGE_TRIGGER_ENABLED` | `true` | fuse for merge-trigger.yml |

### 3.4 dmtools.env (repo root, git-ignored) — for local runs
```
SOURCE_GITHUB_TOKEN=<pat>
SOURCE_GITHUB_WORKSPACE=<owner>
SOURCE_GITHUB_REPOSITORY=<repo>
DMTOOLS_TRACKER_REPO=<owner>/<repo>
DEFAULT_TRACKER=github
```
CI gets the same values from secrets/vars; the file is only for local
dry runs of the engine.

---

## 4. Step-by-step integration

### Step 1 — workflows (two thin stubs)
Drop these into the target repo `.github/workflows/` — nothing else:

```yaml
# factory-teammate.yml
name: 'AI Teammate'
on:
  issues: { types: [assigned, labeled] }
  workflow_dispatch:
    inputs:
      issue: { description: Issue number, required: true, type: number }
      leg: { description: 'dev | review | rework (empty = derive)', required: false, type: string }
concurrency:
  # gh-1540: the dispatch path keys on the ITEM BRANCH the SM passes
  # (inputs.branch — same head = one group); branch-less lanes fall back to
  # the issue / pr-<N> anchors, manual dispatches to a per-run group.
  group: ${{ github.event_name == 'issues' && format('ai-teammate-issue-{0}', github.event.issue.number) || format('ai-teammate-{0}', github.event.inputs.branch || github.event.inputs.issue || (github.event.inputs.pr && format('pr-{0}', github.event.inputs.pr)) || github.run_id) }}
  cancel-in-progress: false
jobs:
  factory:
    uses: IstiN/dmtools-agents/.github/workflows/factory-teammate.yml@main
    with:
      issue: ${{ github.event.issue.number || inputs.issue }}
      leg: ${{ inputs.leg || '' }}
    secrets: inherit
```

```yaml
# factory-sm.yml
name: 'Machine SM'
on:
  schedule: [{ cron: '*/10 * * * *' }]
  workflow_dispatch:
    inputs:
      dryRun: { description: Log only, required: false, type: boolean, default: true }
concurrency:
  group: machine-sm
  cancel-in-progress: false
jobs:
  sm:
    uses: IstiN/dmtools-agents/.github/workflows/factory-sm.yml@main
    with:
      dryRun: ${{ inputs.dryRun || false }}
    secrets: inherit
```

Pin `@main` to a tag/sha of dmtools-agents for production (the factory
version then moves in lockstep with the engine).

### Step 2 — rules
Start from `configs/sm_github.json`. The default pack encodes the loop:

```jsonc
[
  // red CI + agent:rework label, no run in flight → rework leg
  { "description": "red CI → rework",
    "source": "github",
    "query": { "type": "issue", "labels": ["agent:rework"], "prChecks": "red" },
    "configFile": "configs/runners/fa-rework-zai.json" },

  // dev finished (ai_developed), PR green, not yet reviewed → review leg
  { "description": "green after dev → review",
    "query": { "type": "issue", "labels": ["ai_developed"],
               "notLabels": ["ai_pr_reviewed"], "prChecks": "green" },
    "configFile": "configs/runners/fa-review-kimi.json" },

  // approved + green + mergeable → merge, oldest first, one per tick
  { "description": "approved → merge (FIFO, 1/tick)",
    "query": { "type": "pr", "labels": ["pr_approved"],
               "checks": "green", "mergeable": true },
    "configFile": "configs/retry_merge_github.json",
    "localExecution": true, "limit": 1 }
]
```

Repo-specific tuning goes to `.dmtools/config.js` in the target repo:

```js
module.exports = {
  machineSm: {
    repository: { owner: 'epam', repo: 'dmtools-dart' },
    workflowFile: 'ai-teammate.yml',
    workflowBudget: { maxWorkflows: 1 },
    rules: [ /* full rules or per-description overrides */ ]
  }
};
```

### Step 3 — labels
The pack relies on this taxonomy (all configurable via rules):

| Label | Set by | Meaning |
|---|---|---|
| `agent:dev` / `agent:review` / `agent:rework` | human / SM | leg request (dead-letter safe: SM re-fires) |
| `ai_developed` | dev leg | PR exists, hands to review |
| `ai_pr_reviewed` | review leg | review verdict produced |
| `pr_approved` / `agent:rework` | review leg | verdict |
| `needs-human` | SM / review leg | round cap exceeded or unrecoverable |
| `rework-round-<n>` | rework leg | round counter (cap 2) |
| `blocked` | human | **freeze switch** — the machine skips the item entirely (all rules, all legs: no dispatch, no branch refresh, no validation, no merge, no close) until a human removes the label. Honored engine-level by the SM rule source, the machine-SM reconciler, the merge bot and the teammate guard |

### Step 4 — verification (dry tick)
```bash
gh workflow run machine-sm.yml -f dryRun=true
```
Expect a log like:
```
SM Agent — <owner>/<repo> (3 rules)
══ red CI → rework ══
Query[github]: {...} → no items
...
{"success":true,"processed":0,"skipped":0}
```
File a real issue with `agent:dev`, watch the dev leg fire, then let the
tick schedule take over. The loop is self-driving from here.

---

## 5. Rule language reference

**Query** (issue carrier):
- `type: 'issue'`, `labels: [...]` (ANY-of), `notLabels: [...]` (NONE-of),
  `branchPrefix`, `prChecks: 'green'|'red'|'pending'|'none'` — evaluated
  against the **linked PR** (matched by `Closes #N` body link first, then
  `ai/<key>`-style branch), `linkedOnly: true` to require a PR.

**Query** (PR carrier): `type: 'pr'`, `labels`/`notLabels` on the **PR**,
`checks`, `mergeable`, `mergeState`, `draft`, `author`, `branchPrefix`.

**Effects**: `configFile` + `workflowFile` (dispatch a leg with the
ticket key), `localExecution: true` (run the config's action in-process —
merges, label moves; no runner spent), `limit: N` (per tick), `addLabels`
/ `removeLabel` (idempotency marks), `inputs` (extra workflow_dispatch
inputs).

**Semantics worth knowing**:
- **FIFO**: PR candidates are sorted oldest-first (`github_list_prs`
  returns newest-first; the source re-sorts). With `limit: 1` the merge
  rule drains the oldest MERGEABLE PR — blocked candidates (conflict /
  red / pending) are guard-filtered and never starve the queue.
- **In-flight dedup**: before dispatching, the engine lists workflow runs
  matching `<configFile> : <ticketKey>`; a running leg is never double-fired.
  The stub-anchor tokens include the factory run-title shapes — `· <key>`
  and the event-echo `#<issue>` (gh-944).
- **Dev re-derive (gh-944)**: the `dev-on-assignment` rule is the safety net
  for the event-driven derive — an `issues.assigned` factory run whose guard
  derives `run=false` (a burst, a race, a lost event) would otherwise starve
  the item. The rule matches OPEN issues assigned to the machine
  (`assignee: '{machineAuthor}'`, no loop labels, no OPEN linked PR) and
  dispatches `leg=dev`, limit-bounded per tick; the in-flight dedup and the
  label guards keep it idempotent. Disable per deployment with
  `smRuleOverrides['dev-on-assignment'].enabled = false`.
- **Stale local locks**: `localExecution` failures recover automatically
  on the next tick (the trigger-label guard is reset).
- **Budget**: `workflowBudget.maxWorkflows` caps concurrent dispatched
  legs repo-wide.

---

## 5a. Runners and instructions — who owns what

- **The factory ships NO repo-specific runners.** Runner configs (agent
  providers, models, queue, tracker wiring) live in the TARGET repo at
  `.dmtools/runners/*.json` and are wired via `.dmtools/config.js`:

```js
module.exports = {
  sm: {
    runners: {
      bug:    '.dmtools/runners/fa-bug-dev.json',
      story:  '.dmtools/runners/fa-story-dev.json',   // or a single 'dev' for both
      review: '.dmtools/runners/fa-review-kimi.json',
      rework: '.dmtools/runners/fa-rework-zai.json'
    }
  }
};
```

  The factory guard fails fast with a pointer to this section when the
  config or a slot is missing. Parent pipelines (bug_development /
  story_development / pr_review / pr_rework) resolve by SLOT inside the
  agents checkout, so a custom runner inherits session and verdict
  semantics automatically.

- **Instruction files are part of dmtools-agents** (extensions of the
  default agents): `instructions/common/github_comment_format.md`,
  `instructions/pr_review/base/review_verdict_rules.md`. Runner configs
  reference them through the agents checkout mount:
  `./factory-agents/instructions/…`.

### Pack launch surface (Wave 2 — self-sufficient teammate packs)

The four teammate packs (`pr_review`, `pr_rework`, `story_development`,
`bug_development`) carry their own launch contract inside the release zip
(owner decision 2026-10-01):

| Zip entry | Content | Consumers |
|---|---|---|
| `launch.json` | verbatim copy of the root entry config (`pr_review.json`, …) | the factory's parent-config selection (pack wins, tree copy is the fallback) |
| `loop/verdict.sh` | verbatim copy of `setup/review-verdict.sh` | the review-verdict step (pack wins, tree copy is the fallback) — review packs only |

`install.sh` / `cache.sh` deliberately stay in the dmtools-agents tree:
they install toolchain dependencies, they do not describe the agent. The
unpack cache lives at `~/.dmtools/packs/<agent>-<version>/` (populated by
`dmtools run` resolving a `<agent>@latest` parent), so on fresh hosted
runners the legacy `factory-agents/<agent>.json` tree copy serves until
the pack is unpacked. Config-path audit: every tree reference in the four
launch configs (`descriptionPath`, `cliCommands`, JS actions, prompts)
already resolves INSIDE the zip — the compiler embeds the referenced
files and the runtime resolver rewrites the paths to the pack root.

### Shared CLI runner in `factory-setup` (gh-1601)

Custom Teammate agents running in a pack-based factory without a `dmtools-agents`
checkout can invoke the shared CLI runner directly from the unpacked
`factory-setup` asset (`$RUNNER_TEMP/factory-setup`, or `factory-setup/`):

```json
{
  "name": "Teammate",
  "params": {
    "cliCommands": [
      "bash \"$RUNNER_TEMP/factory-setup/scripts/run-agent.sh\""
    ]
  }
}
```

`factory-setup` ships `scripts/run-agent.sh`, `scripts/providers/*`,
`scripts/loop_guard.py`, `scripts/git-push-guard.sh`, and `setup/*`.

- **Required**: a supported AI CLI provider (`AI_AGENT_PROVIDER` + its
  credentials, e.g. `fa`, `copilot`, `claude-code`, `cursor`, `kimi`, `codemie`)
  and `bash`.
- **Optional**: `python3` (used by `scripts/loop_guard.py` / usage helpers),
  `node` (used by `fa` queue derivation and npm-based CLIs), and `setup/*`
  session helpers (`setup/fa-session.sh`, `setup/copilot-session.sh`, etc.)
  when session resume is enabled.

### Pack release integrity (gh-812) and the rollback contract

Two releases with differing pack content must never share a version
string. Live 2026-10-09 (gh-812): the version ledger (`versions.json`)
push back to main is best-effort and never landed, so consecutive
releases recomputed the same bump and shipped two different
`sm_github-0.1.36.zip` files (075526 vs 091304); version-keyed consumer
caches ran mixed content and every fa machine-sm tick went red for
~25 min. The pipeline now guarantees:

- **Shipped-version-first base** — `ci/release_packs.mjs` reads each
  agent's base version from the PREVIOUS release's `catalog.json`
  (append-only release history; `--prev-release-tag`). A failed
  shipped-state read FAILS the release — a gh outage is transient (the
  next push retries) while a silently degraded base re-opens the
  collision; `--allow-unverified-base` opts into the versions.json ledger
  fallback as a deliberate operator decision. A failed ledger push can no
  longer make a release reuse a version that is already out there.
- **Payload-drift re-versioning** — a rebuilt-but-unbumped agent whose
  payload differs from the zip its version already shipped is re-versioned
  one patch up (manifest `files` fingerprints — path + sha256 + mode;
  metadata like `sourceCommit` never counts as a content change), and the
  first-built zip at the already-shipped version is deleted from `dist/`
  before the rebuild so the release ships exactly one zip per agent per
  version. Byte-identical rebuilds keep their version — no churn.
- **Require sanity gate** — every built zip is unpacked and every literal
  relative `require` in every packed `.js` must resolve to a file inside
  the zip (file-relative OR js/-root-relative base — dmtools resolves
  both). Unresolved requires fail the release (exit != 0) before the
  ledger commit and the publish. This is defense-in-depth on top of
  `dmtools compile`'s own require-closure check of the repo sources: the
  gate verifies the produced ARTIFACT, whatever CLI version built it.

Rollback contract: registry consumers pin a release-tag base URL instead
of `latest` — exactly the live mitigation used during the incident. Set
the registry/base vars (`DMTOOLS_PACK_REGISTRY`,
`AGENTS_VERSION`) to the known-good tag, e.g.
`DMTOOLS_PACK_REGISTRY=https://github.com/<owner>/<repo>/releases/download/agents-rel-YYYYMMDD-HHMMSS`,
and the packs resolve from that release's assets + catalog regardless of
what newer releases publish. Cut a fresh release (never re-tag) to move
forward: content changes always produce a new version string.

### Patching rules — `smRuleOverrides`

Rules carry stable ids (`rework-on-red-ci`, `review-after-dev`,
`silent-update-behind`). Patch any field or disable a rule entirely:

```js
module.exports = {
  smRuleOverrides: {
    'validate-armed':       { limit: 2 },     // validate two PRs per tick
    'rework-on-red-ci':     { enabled: false } // manual rework only
  }
};
```

Jira-style rules still match by `configFile` key.

### PR lifecycle rules (#687) — test once per state

The merge loop is PR-carried (issue labels stay the dev→review contract):
`silent-update-behind` (ANY behind open non-draft PR → silent `github.token`
refresh, no CI — free freshness, the retired auto-update-prs workflow's
replacement; validating PRs excluded so their head never moves mid-run),
`validate-armed` (merge window: PAT update fires validation CI on the
final head + `ai_validating` marker), `fail-validation` (red → unarm,
report, re-arm `agent:rework` on the linked issue), `merge-validated`
(green + CLEAN → squash-merge, markers cleared). Note `labels` in SM
queries are **OR**-matched — the validating rules key on `ai_validating`
alone because it only ever lands on armed (`pr_approved`) PRs. Reviews of
PRs born without an issue: `review-external-once` (any non-machine author,
green checks, once — `ai_pr_reviewed` blocks re-review on later pushes),
`review-machine-unlinked` (the machine-author twin: a validated MACHINE PR
whose branch/body carry no OPEN linked issue — `develop-done` only
backfills open issues and `review-after-dev` rides the issue carrier, so
without this rule such PRs starve validated-but-never-reviewed; no checks
requirement because silent-updated heads read `none`, dedup rides the
leg's own check run flipping the rollup to `pending`; `prMachineAuthor`
fails closed when no machineAuthor is configured) and `review-on-label`
(`agent:review` on the PR, any author; the review runner consumes the
label). PR-anchored factory dispatches pass `pr`
instead of `issue`; the anchor rides the `pr-N` contextId into the agent
scripts (`preparePRForReview` / `postPRReviewComments`).

**Machine author is a deployment knob, never a rule field:** the agents
repo carries no bot login. Every machine-keyed guard (the `notMachine`
filter in `review-external-once`, the `pr_approved` arming gate, the
rework re-arm in PR-anchored reviews, the sticky-park RESET) resolves
through one helper — `js/common/machineAuthor.js` →
`resolveMachineAuthor(jobParams, config)`. The knob is a **comma-separated
LIST of logins** since gh-728 (owner directive 2026-10-05:
`'ai-teammate,github-actions[bot]'` — the CI bot authors its own PRs,
live fa PR #1249): `resolveMachineAuthor` returns the raw string,
`machineAuthorLogins()` splits it (trim + drop empties), and the
predicates (`isMachineAuthored` for PR authors — case-sensitive exact
match per entry; `isMachineLogin` for commit actors — case-insensitive)
match ANY entry. Resolution order:

1. `jobParams.machineAuthor` — **the JSON parameter at factory setup**.
   The factory-sm reusable workflow takes a `machine-author` input; it
   lands in the `dmtools run` override as
   `{"params":{"jobParams":{...,"machineAuthor":"<login>"}}}`. This is the
   global level: set once by the harness (machine-sm.yml
   `machine-author:`), valid for every repo the factory runs against.
2. `config.machineAuthor` — **the per-repo `.dmtools/config.js` knob**,
   for fleets where different repos run different bots:
   `module.exports = { machineAuthor: 'my-bot' };`
3. `null` — unconfigured. All guards keyed on it are inert: every green
   PR is reviewable, and a PR-anchored APPROVE never arms `pr_approved`
   nor re-arms `agent:rework` (external semantics — the verdict comment
   is the whole report).

**Deploy note — TC triage (gh-1345):** the bug-level TC run registry and
maintenance ledger markers are authored by the machine identity and parse
**fail-closed** against the allowlist: with `machineAuthor` unconfigured
every bug reads fresh bookkeeping, so validated-guard streaks, earned
bounces, escalations and differential dispatches never trigger. **Set
`machineAuthor` (`params.jobParams.machineAuthor` at factory setup, or
per-repo `config.machineAuthor` in `.dmtools/config.js`) BEFORE enabling
the TC triage legs** (`postStoryTestAutomationResults` /
`tcDifferentialDispatcher`). A deployment that runs TC triage with an
empty allowlist logs a startup warning once per triage run — configure
the knob to silence it.

## 5b. Human-to-Factory Handoff: `autopilot`, `po_accept`, and `TRUSTED_ACTORS` Security (gh-1636)

Everything the factory does on a HUMAN's say-so — assigning `ai-teammate`,
arming `autopilot` on a PR, accepting an external fork PR (`po_accept`),
manually arming `ai_validating` / `agent:rework` — is gated by ONE actor
whitelist. An actor off the list is IGNORED (fail closed): no assignment,
no transplant, no CI, no rework, no merge.

### How the factory routes a PR

```mermaid
flowchart TD
    PR[Open PR #N] --> Q{Author / label routing}
    Q -->|"machine-authored<br/>(machineAuthor login, release bump,<br/>or enrolled autopilot PR)"| NATIVE["Native machine loop<br/>pr_review → pr_rework → ai_validating → merge<br/>(PR keeps its number/branch/history)"]
    Q -->|"same-repo human/bot PR<br/>+ autopilot label"| GATE1{Arm actor ∈<br/>TRUSTED_ACTORS?}
    GATE1 -->|no| REFUSE1["REFUSED (audit only)<br/>an existing enrollment is DISENROLLED<br/>label off + notice"]
    GATE1 -->|yes| ENROLL["enroll_autopilot_pr:<br/>machine marker comment<br/>&lt;!-- dmtools-autopilot: … --&gt;<br/>+ machine login added to PR assignees"]
    ENROLL --> NATIVE
    Q -->|"cross-repo fork PR<br/>+ po_accept or autopilot"| GATE2{Arm actor ∈<br/>TRUSTED_ACTORS ∪ machineAuthor?}
    GATE2 -->|no| REFUSE2["REFUSED (audit only, reason:<br/>machine-actor / actor-unverified /<br/>untrusted-actor)"]
    GATE2 -->|yes| GT["guestTransplant: snapshot head SHA<br/>→ branch ai/guest-&lt;N&gt; (base-repo merges API)<br/>→ Security Gate → machine PR → source closes<br/>with bidirectional SHA links"]
    GT --> NATIVE
    Q -->|"unlabeled external PR<br/>(no autopilot / po_accept)"| STANDBY["Review-once / standby only:<br/>no auto-rework, no secret-consuming legs,<br/>nothing merges"]
```

### Configuration reference — the trusted-actor whitelist

One module (`js/common/trustedActors.js`), one precedence chain. The knob
accepts BOTH spellings everywhere — a comma-separated string and a JSON
array:

| Source (highest wins) | Example | Notes |
|---|---|---|
| env `DMTOOLS_TRUSTED_ACTORS` | `"IstiN, alice"` or `'["IstiN","alice"]'` | set from repo/org var `FACTORY_TRUSTED_ACTORS` by the factory runner leg |
| env `FACTORY_TRUSTED_ACTORS` | `"IstiN,teammate"` | the GitHub repo/org var spelling |
| `jobParams.trustedActors` | `"dave"` | factory-sm input override |
| `.dmtools/config.js` `trustedActors` | `['erin','frank']` or `'erin'` | per-repo knob |
| *(default when unset)* | `[repoOwner]` | ONLY the repository owner is trusted |

**Fail-closed semantics (never fail open):**

- a value starting with `[`/`{` that fails `JSON.parse`, parses to a
  non-array, or yields no usable entries → the factory trusts NOBODY
  (`[]`) and logs a loud error naming the knob;
- a SET-but-empty parse result is a hard `[]` — it never silently
  degrades to the owner default;
- logins normalize: trimmed, leading `@` stripped, case-insensitive;
  a `machineAuthor` login listed under `trustedActors` NEVER counts as a
  human voucher (machine actions ride `machineAuthor`, human arming rides
  `trustedActors`).

Per-repo project knobs (`.dmtools/config.js`):

```js
module.exports = {
  trustedActors: ['IstiN', 'teammate'],        // the whitelist (or env, above)
  smGuestTransplant: {                          // po_accept + autopilot (fork PRs)
    enabled: true,                              // absent/false = lane off
    label: 'po_accept',                         // primary trigger label
    labels: ['po_accept', 'autopilot'],         // trigger ALIASES (autopilot reuses the engine)
    parkedLabel: 'blocked',
    branchPrefix: 'ai/guest-',
    baseBranch: 'main',
    carryLabels: ['ai_pr_reviewed', 'pr_approved'],
    gate: { gateJobs: ['security-gate'], secretJobs: ['validate'] }
  },
  smAutopilot: {                                // same-repo in-place takeover
    enabled: true,                              // absent/false = lane off
    label: 'autopilot'
  }
};
```

**The same-repo wall (fork exclusion is enforced three deep):** the
`autopilot-enroll` query carries `sameRepo: true` (a head the PR payload
cannot attribute FAILS CLOSED — the lane never touches a head it cannot
attribute), the enroll decision core re-checks `base` vs the PR's
`headRepo` (a foreign or unattributable head SKIPS — audit only, never a
refusal, so a fork labeled `autopilot` stays in the `po_accept` lane with
its Security Gate), and `isAutopilotManaged` ignores fork heads entirely
(label + machine assignee on a fork head reads NOT machine-managed). A
fork head can therefore never enter the native machine loop — its path to
secrets always goes through the guest-transplant `gate.gateJobs` first.

The workflow-side gate reads repo/org **variables** (not secrets): set
`FACTORY_TRUSTED_ACTORS = "IstiN,teammate"` (JSON `'["IstiN","teammate"]'`
works too) on the target repo; optionally `FACTORY_MACHINE_AUTHOR` to
mirror the `machineAuthor` allowlist (defaults to the `ai-teammate`
handle). On the `issues: assigned` event path the `github.actor` (who
PERFORMED the assignment) must be in `TRUSTED_ACTORS ∪ machineAuthor`,
otherwise the workflow logs `::notice::untrusted actor — ignored` and
skips before any secret is exposed (`js/common/trustedActors.js`
`decideTrustedActorGate` — the pure, unit-tested decision; the stub's
dedup probe and the template's guard job are transport only, and the
template's bash gate re-checks a JSON-headed knob with `JSON.parse` —
a malformed knob trusts NOBODY (fail closed, machine identities
included), exactly like the module).

### Operator playbook — hand off your own WIP PR (`autopilot`, same-repo)

1. Push your branch and open a (draft) PR as usual — same repository.
2. When you want the machine to take over, add the **`autopilot`** label.
3. On the next SM tick, IF you are on the whitelist: a
   `<!-- dmtools-autopilot: {"state":"active",...} -->` marker comment is
   stamped and the machine login is assigned to the PR. From there the PR
   is an ordinary machine PR — review verdicts, rework pushes,
   validation, merge — on your PR's own number, branch and history.
4. Want the wheel back? **Remove the `autopilot` label.** Recognition
   keys on the label, so machine rework/merge actions stop on the next
   tick. (Adding `blocked` freezes any PR against the machine too.)

### Operator playbook — accept an external contributor's fork PR (`po_accept` / `autopilot`)

1. Review the fork PR yourself; it stays read-only for the machine until
   you decide.
2. Add the **`po_accept`** label (or `autopilot` — same engine). You must
   be on the whitelist; the labeled timeline event is the voucher.
3. The SM snapshots the exact head SHA at arm time, cuts `ai/guest-<N>`
   in the base repo through the merges API, runs the Security Gate
   (secret-free jobs green before any secret-consuming job), opens the
   machine PR `[guest #N] …`, and closes the fork PR with links in both
   directions. If the transplanted diff is byte-identical to the reviewed
   diff, existing review verdicts carry; anything else runs a fresh
   pipeline.
4. A merge conflict parks the source (`blocked` + a distinct-reason
   comment); a force-push after arming transplants the RECORDED sha
   (no TOCTOU) and re-arms on the new head.

### Operator playbook — pause / reclaim a PR

- **Reclaim a same-repo autopilot PR:** remove the `autopilot` label
  (immediate — recognition keys on the label). The marker comment stays
  as provenance.
- **Pause ANY machine-managed PR:** add **`blocked`** (or `agent:skip`)
  — the machine legs defer to it, and a guest transplant never completes
  on a `blocked` source.
- **Re-arm after a pause:** remove the hold label; the loop resumes from
  the PR's current state. A guest-transplant park with an unchanged head
  stays parked; a human push re-arms it automatically.

## 6. The legs (runners)

| Runner | Model | What it does |
|---|---|---|
| `fa-bug-dev.json` / `fa-story-dev.json` | z.ai glm | reads the issue body as spec, TDD, PR + summary |
| `fa-review-kimi.json` | kimi (queue head) | reviews the linked PR; posts verdict comment + labels; formal `APPROVE` when tokens allow (own-PR → falls back to labels) |
| `fa-rework-zai.json` | z.ai glm | reads review threads + CI logs, fixes, re-pushes |
| `retry_merge_github.json` | — (deterministic) | squash-merge + issue close + comment |

Review queue (provider failover) is configured in the runner's
`envVariables`: `FA_PROVIDERS_QUEUE="$ENV_VAR_REVIEW_QUEUE"` (where `ENV_VAR_REVIEW_QUEUE='[{"provider_type":"openai-completions","provider_config":{"baseUrl":"https://api.kimi.com/coding/v1","model":"k2p5","apiKeyEnv":"KIMI_CODE_KEY"}},{"provider_type":"zai","provider_config":{"model":"glm-5.3","apiKeyEnv":"ZAI_CODE_KEY"}}]'`)

**Dev-queue key failover (gh-1381):** the same failover works for the dev/rework queue —
and since gh-1381 `scripts/providers/fa.sh` builds it automatically: for every queue
entry whose `apiKeyEnv` is `E`, any set environment variable `E_1` .. `E_5` (and
`E_N_BASE64` twins) is appended as a failover entry cloning that entry's provider and
model. Deployment: add a repo secret **`ZAI_CODE_KEY_1`** (same provider, same model, separate
account/billing). The factory workflow passes `ZAI_CODE_KEY_1.._5` through to the job env
(literal mapping in dmtools-agentic-workflows#86), so the resolver sees it automatically —
no queue-JSON editing, no stub changes. Up to five fallback keys are supported; slot
`_2`..`_5` activate the same way when their secrets are added. Order is primary first,
fallbacks in index order; unset/empty variants are skipped; variants already referenced
by an existing queue entry are not duplicated. The harness walks the enriched queue at
runtime, so a 429 on the primary key fails over to the fallback key mid-leg.
— first healthy provider wins.

**Generic key slots (gh-1591):** queue entries may reference the generic
`ENV_KEY_1..6` slots instead of provider-named secrets — set `apiKeyEnv: "ENV_KEY_n"`
in the queue entry; provider/model/baseUrl stay described in the entry (the queue JSON
is the descriptor, no new config concepts). Slot numbering convention: slot 1 = primary
coding key; slots 2..6 are additional accounts/providers. Multi-account failover for
generic names = **explicit extra queue entries in failover order** (duplicate the
entry, change `apiKeyEnv`, order entries head-first). The gh-1381 `E_1..E_5`
auto-append above keeps working for legacy provider-named keys only and is a no-op
for `ENV_KEY_n` (it derives variant names from the entry's key env — `ENV_KEY_1_1.._5`
are not part of the deployment convention). The `_BASE64` twin support applies to any
referenced key env, generic included: a leg can carry the key as `ENV_KEY_n_BASE64`.
Quota probing selects targets by `provider_type` + host (zai entries on api.z.ai), not
by env-var name — generic-slot entries are probed/re-ordered exactly like legacy ones.

All runners share the `timerAutoCommitAndSave` WIP timer (5 min commits,
`[skip ci]`-able — see §9) and tracker-aware comment formatting
(`commentMarkup.js`: jira wiki vs markdown by ticket-key shape).

---

## 7. What each tick does (deterministic SM)

1. Load rules (pack → `.dmtools/config.js` deep-merge).
2. For each rule: query the carrier (issues / PRs), filter by guards,
   sort FIFO, apply `limit`.
3. For each item: skip if a leg is already in flight for it; dispatch the
   leg (workflow_dispatch with the ticket key + leg) or execute locally
   (merge/labels).
4. Emit `{"success":true,"processed":N,...}` and exit. Ticks are cheap
   (seconds, no LLM).

---

## 8. Troubleshooting (field-tested)

| Symptom | Cause | Fix |
|---|---|---|
| Legs never fire from labels | labels added with `GITHUB_TOKEN` don't emit events | use `SOURCE_GITHUB_TOKEN` PAT in legs; SM re-fires dead letters anyway |
| SM tick dies instantly, `Bad substitution` | script run via `sh` (dash) | call installers with `bash` |
| `github_*` tools "not found" in tick | `SOURCE_GITHUB_TOKEN` not in the job env → tools not exposed | add env to the reconcile job |
| Tool works locally, missing on CI | version drift: pinned `DMTOOLS_VERSION` older than the tool | bump the var / cut a release |
| Merge declined: `2 of 2 required status checks` | branch BEHIND after a parallel merge | update-branch, let checks re-run (or SM's FIFO + limit:1 to serialize) |
| PR branch update doesn't trigger CI | update pushed with `github.token` | PAT chain in auto-update (§2 comments) |
| Review leg completes, no verdict | runner died mid-run (old fa bug) | fa ≥ 0.1.387 (headless compaction fix); queue failover also helps |
| Stale `agent:rework` with no run | dead letter | SM recovers on the next tick by design |

---

## 9. CI cost policy (choose deliberately)

> **Dependency (gh-711, live fa 2026-10-04):** commit messages pushed to
> **validation-bound PR branches must never carry a CI-skip directive**
> (`[skip ci]` / `[ci skip]` / `[no ci]` / `[skip actions]`). A skipped CI
> run means the ruleset-required check never registers on the new head —
> the PR sits BLOCKED with green latches until a manual `ci.yml` dispatch.
> The rework push path (`js/pushReworkChanges.js`) strips these directives
> from the rework commit message regardless of the configured template.
> Keep `[skip ci]` only for branches no ruleset requires checks on (e.g.
> the factory-data publish branch).

After every merge to main, three things can re-run CI:

1. quality on main (unavoidable, ×1);
2. branch updates of open PRs (each = a full matrix);
3. the next merge in the cascade (its main run).

Options for (2):

- **A. dm.ai heritage**: `auto-update-prs.yml` updates **every** open
  non-draft PR after every main push. Fastest merges, cost O(N) matrices
  per merge (the fa#523 problem at small scale).
- **B. Approved-only updates**: same workflow + a label filter
  (`pr_approved`). Halves the burn, keeps approved PRs always mergeable.
- **C. SM-driven (recommended)**: retire the blanket bot; the SM rule
  `approved + BEHIND → update` with `limit: 1` refreshes only the head of
  the merge queue, oldest first. Cost ~2 runs per merge; merge latency
  bounded by the tick cadence (10 min). This is the policy to port to
  repositories with many open PRs.

---

## 10. Porting beyond GitHub

`smProvider.js` already speaks GitLab (`gitlab_*` tools: issues, MRs,
pipelines, rebase/merge/approve). Set `scm.provider: 'gitlab'` in the
config; dispatch effects become pipeline triggers with variables
(`issue`, `leg`). Known conservative gaps (documented in the provider):
issue-close and pipeline→issue mapping need runner-side handling.
Jira-backed state is the original smAgent path (`source: 'jira'`, JQL
rules) — the same engine drives both, so a mixed fleet is fine.

---

## 11. Merge policy on `main` (rulesets, dmtools-agents — verified)

`main` is changed **only** by PRs merged by the SM merge app
**dmtools-factory-bot** (GitHub App id `5357829`, token minted from
`secrets.APP_ID` / `secrets.APP_PRIVATE_KEY` in `machine-merge.yml` /
`machine-sm.yml`) after review and the quality gates — the single exception is the
agent-pack release's `versions.json` ledger, which the same bot pushes
directly. Two rulesets enforce it:

| Ruleset | Rules | Bypass |
|---|---|---|
| `main-protection` | `pull_request` (0 approvals), `required_status_checks` strict: `crap`, `gate`, `docs-freshness`, `docs-coverage-tests`; `non_fast_forward`; `deletion` | dmtools-factory-bot (Integration `5357829`, `always`) — used only for the direct ledger push; content PRs still run every check before the bot merges |
| `main-merge-only-sm` | `update` (restrict updates) | dmtools-factory-bot (Integration `5357829`, `always`) |

Consequences:

- Humans (including repo admins) and every other app/`github-actions[bot]`
  cannot push to or merge into `main`; label the PR (`pr_approved` +
  `ai_validating`) and let the merge bot conclude it.
- The required checks must report on **every** PR: `quality.yml` and
  `agent-docs.yml` have no `pull_request` path filters — never add one.
- The agent-pack release pushes its `versions.json` ledger **directly** to
  `main` with the dmtools-factory-bot token (`agent-pack-release.yml`):
  commit `chore(release): bump agent versions [skip ci]`, nothing-changed
  guards before the push and on every retry, fetch + rebase onto fresh
  `origin/main` and up to 3 retries on a non-fast-forward rejection. No PR.


---

## 12. Unified Self-Learning Agent Memory (`flutter_agent_memory` + Rolling `ai/memory-sync`)

All factory CLI providers (`fa`, `claude-code`, `copilot`, `cursor`, `kimi`) share one canonical `flutter_agent_memory` store (`.fah/memory/` — per-record `notes/*.md` with union-merge `.gitattributes`, `deleted/` tombstones, and consolidated `MEMORY.md`):

1. **Tag taxonomy:**
   - **Role tags:** `test-gap` (must become an explicit unit/IT edge-case test during TDD), `dev-self-check` (checked before `outputs/response.md`), `review-watch` (checked by `pr_review` on matching diffs).
   - **Subsystem tags:** concrete lowercase hyphenated tags (`timers`, `git-ops`, `sm-rules`, `flutter-shell`, …).
2. **Provider bridge:**
   - **`fa` (`AI_AGENT_PROVIDER=fa`):** receives pre-matched role/subsystem tag hints via `.dmtools/agent-memory-appendix.md` (`js/common/agentMemorySync.js` direct `notes/*.md` frontmatter scan + `isAgentMemoryAvailable.js`) AND queries/updates `.fah/memory/` natively via `memory_search`, `memory_list`, `memory_add`, and `memory_delete` (steered by `scripts/providers/fa.sh`).
   - **Non-`fa` providers:** install prebuilt `agent_memory` via `setup/install.sh agent-memory`; `js/common/agentMemorySync.js` materializes tag-matched hints + `MEMORY.md` into `.dmtools/agent-memory-appendix.md` (with direct `notes/*.md` scan fallback when `agent_memory` CLI is absent).
3. **Zero-PR rolling branch (`ai/memory-sync`) & piggyback landing (`js/sm/memoryBranchSync.js`):**
   - Post-leg (`scripts/persist-fa-memory.sh`) and `pr_knowledge_update` / `memory_revisit` push `.fah/memory/**` deltas onto `origin/ai/memory-sync` (never staging `.fah/memory` into product PR branches).
   - Before every leg, `agentMemorySync.overlayFromSyncBranch` overlays `origin/ai/memory-sync` unstaged so new legs immediately read unmerged lessons.
   - `smAgent` merges `ai/memory-sync → main` (verifying 100% of changed files live inside `.fah/memory/`) **only right after a product PR merges** (`piggyback-after-merge`) **or when `0` product PRs are open** (`empty-pr-queue`) — zero open memory PRs and zero extra `BEHIND`/CI resets!
4. **Scheduled curation (`memory_revisit.json`):** runs `agent_memory memory revisit --apply` + semantic consolidation + codebase-drift pruning.