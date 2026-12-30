# Pr Review

Reviews a pull request like a senior reviewer: analyzes the diff, checks conventions and risks, and posts inline review comments plus a verdict.

## Parameters

Configured via `customParams` in the agent JSON or the project `.dmtools/config.js` (project values win).

- `cacheToReleases` — when enabled, the autocommit timer snapshots accumulated CLI output into a git release asset.
- `scmProvider` — SCM provider override (`github`, `gitlab`, …) for this run.
- `targetRepository` — repository override block (`owner`, `repo`, `baseBranch`, `workingDir`) — run the review against this repository instead of the project default.

- `aiRepository` — repository the AI CLI works in when it differs from the PR repository.
- `allowApproveWithSuggestions` — legacy knob: policy-derived now; setting it against the resolved `reviewPolicy` logs a conflict audit line and the policy wins.
- `autoStartRework` — when `true`, automatically trigger the rework workflow when the review asks for changes.
- `autoStartReworkConfigFile` — agent config file used for the auto-started rework workflow.
- `checkOpenPR` — when `true`, skip tickets that already have an open pull request for this work.
- `configPath` — path to the project `.dmtools/config.js` to load for this run.
- `customStatuses` — legacy per-invocation override for individual `STATUSES` keys (e.g. `{ "IN_REWORK": "Ready For Development" }`); prefer the project-wide `jira.statuses` override in `.dmtools/config.js` for a project-wide remap instead.
- `formalGithubReview` — when `true`, in addition to the existing `pr_approved` label, formally submit a native GitHub PR review: `REQUEST_CHANGES` when the AI does not approve, or dismiss any prior `REQUEST_CHANGES` review when the AI approves. Does not change the `pr_approved` label lifecycle.
- `maxAutoReworkRounds` — maximum auto-started rework rounds (`rework-round-N` on the ticket, default `3`; values `<= 0` warn and fall back to `3` — use `autoStartRework: false` to disable) before the ticket is labeled `needs-human` and no further rework is chained.
- `maxReviewThreadsBeforeForceApprove` — maximum open review threads before the reviewer is forced to an approve/reject verdict.
- `onApproved` — action to run when the review approves (e.g. trigger merge).
- `projectKey` — tracker project key override.
- `removeLabel` — label removed from the ticket after a successful run (idempotency cleanup).
- `moveOnStart` — per-agent override for `jira.moveOnStart` (`false` prevents moving the ticket back to `In Progress` when review starts).

## Review policy: `reviewPolicy.verification`

Set in the project `.dmtools/config.js` (e.g. `reviewPolicy: { verification: 'filter' }`); jobParams `reviewPolicy` overrides per run. The resolved table stamped into `review_policy.md` documents the active value.

- `none` (default) — findings post exactly as the review leg raised them. No extra cost, no extra risk.
- `filter` — a second, FRESH-context CLI pass re-verifies each file-referenced finding against the actual PR diff before it is posted, and rewrites the review:
  - `demote` — a still-valid finding loses its tier (no longer gates approval), its body is kept and prefixed with the machine-parsed provenance marker `dmtools:demoted-from-BLOCKING` / `dmtools:demoted-from-IMPORTANT`, the thread is resolved.
  - `drop` — a non-finding is removed, its thread resolved.
  - `keep` (default) — the finding posts unchanged. Round-none tiers (🪶 under the default preset) never enter the filter.
  - Verdict reconciliation: when the filter removed every rework-tier thread, a surviving `BLOCK`/`REQUEST_CHANGES` token is advisory — the machine verdict follows the post-filter census (logged as a machine-enforcement reconciliation). Without an applied filter the token rules stand: a model `BLOCK` is never silently overridden.
  - Anti-over-suppression guard: when every candidate of a run is dropped or demoted (nothing kept — a fully-demoted round flips every gated finding to non-gating too), a ⚠️ warning is stamped into the review summary — a miscalibrated filter must not silently erase real findings.

**Trial opt-in**: this repository opts in via `.dmtools/config.js` — post-merge, once a pack release cut from this main is out (the knob ships blockless until then: a `reviewPolicy` block, even with `'none'`, crashes released older packs at leg setup). The trial bar is fewer rework laps per PR AND higher precision AND ≈ 0 wrongly-dropped findings. Revert to `none` if the trial fails.

## Reviewer pool

The review leg is a POOL of reviewer legs: the generalist (`base`) plus specialists (factory ships `security`; repos add their own). Every leg assembles `[roleLine → instructions/pr_review/base/* → lens → repo appends → few-shots + verdict rules]` and produces candidate findings only — the census and verdict stay the machine's (one census, one verdict).

- Skill files: factory `instructions/review/<name>.json`; repo `.dmtools/review/<name>.json`. Required fields `name` + `lens`; everything defaults (all tiers, `filterWeight: "normal"`, `isFiltered: true`, `rounds: ["all"]`, `triggerPaths: []`). A same-name repo file may only TUNE a factory reviewer (`isEnabled`, `rounds`, `triggerPaths`, `options`, `model`) — contract fields cannot be re-defined, and duplicate names fail the load.
- Pool config: `reviewPolicy: { required: ['base', 'security'], reviewers: { security: { isEnabled: true } }, promptAppend: { base: ['.dmtools/review/base.append.md'] } }` — `promptAppend` is additive-only (appends after the lens).
- `rounds: ["first","hunks"]` (specialist default) — full pass up front; later rounds only when new hunks touch `triggerPaths` (`first` counts completed passes, not attempts: a 429-failed leg re-fires until its completion marker exists).
- `reviewPolicy.required` (factory default `['base', 'security']`) gates the MERGE: every listed reviewer needs a same-head PASS marker, else the merge lane withholds it — retry with backoff, owner escalation past budget, never a silent merge. The list is repo-owned (`required: []` gates nothing — merge rules are repo rules); an explicit entry naming an unknown reviewer is a hard error (a misspelled gate silently gates nothing), while the factory DEFAULT list degrades to a warning for reviewers that did not load. The default list adapts when the io degrades; every reviewer still stamps its PASS marker — it doubles as the `first`-rounds completion counter.
- Validation: `node scripts/validate-review-skills.js .` — deterministic config check (schema, lens existence, duplicate names, tuning limits, prompt targets); wire it into CI next to the docs-coverage gate. Worked example (repo-defined legal reviewer + appends): the [`example/reviewer-pool`](https://github.com/ajaxspace/dm_tools_worflow_test_example/tree/example/reviewer-pool) branch of the factory test repo.
- Execution: the round runs INSIDE the single review job. The pre-cli action resolves the pool, selects the specialists for this round (round type, rounds scope, triggerPaths; the posting reviewer `base` never runs as a specialist) and executes each as a bounded child session (`bash scripts/run-agent.sh <prompt-file>` under a hard wall-clock timeout) writing a candidates FILE `outputs/pr_review_candidates-<reviewer>.json`. The post action is the round's aggregation point: it recomputes the selection deterministically, reads the candidates files (stale/invalid/absent → the specialist is `unavailable`, fail-open), merges them into ONE census (cross-reviewer dedup, severity escalates only, weighted retention for high-weight reviewers), runs the finding filter over the merged census, stamps the completed specialists' PASS markers itself (single writer — the merge gate keeps its same-head semantics) + ONE pool-outcome marker + the required-reviewer hold, and posts the merged review. No dispatch, no PR-comment marker transport, no poll/wait.

- `responseTarget`: `"scm"` — `outputs/response.md` becomes the PR body/comment, so the output-format prompt is GitHub-Flavored Markdown even on Jira (conditions `isResponseToScm.js` / `isResponseToTracker.js`).

_Human doc: [`agents/docs/agents/pr_review.md`](agents/docs/agents/pr_review.md)_

## Attributes

| Attribute | Value |
|---|---|
| Job | `Teammate` |
| Config | `pr_review.json` |
| ContextId | `pr_review` |
| outputType | `none` |
| skipAIProcessing | `true` |

## Prompt snapshot

Full prompt / instruction set: [`agents/snapshots/pr_review.md`](agents/snapshots/pr_review.md)

## Actions

### preJSAction: `checkWipLabel.js`

_Check WIP Label Pre-Action_

- Source: `agents/js/checkWipLabel.js`
- Parameters (customParams):
  - `branchCreateFnPath`
  - `checkOpenPR`
  - `dryRun`
  - `knowledgeRepoDir`

### preCliJSAction: `preparePRForReview.js`

_Prepare PR for Review Action (preCliJSAction for pr_review agent)_

- Source: `agents/js/preparePRForReview.js`
- Side effects:
  - post ticket comment (via tracker)
  - git checkout
- Parameters (customParams):
  - `allowApproveWithSuggestions`
  - `branchCreateFnPath`
  - `childQuestions`
  - `commentMarkup`
  - `contexts`
  - `dryRun`
  - `fields`
  - `importantBlocksApproval`
  - `jql`
  - `knowledgeRepoDir`
  - `maxReviewThreadsBeforeForceApprove`
  - `parentContextFetch`
  - `reviewPolicy`
  - `reviewPolicy.identity`


### postJSAction: `postPRReviewComments.js`

_Post PR Review Comments Action — posts the assembled review._

- Source: `agents/js/postPRReviewComments.js`
- Side effects:
  - add label "sm_story_rework_triggered" (via tracker)
  - add label "agent:rework" (via tracker)
  - post ticket comment (via tracker)
  - move ticket to status (via tracker)
  - assign ticket (via tracker)
- Parameters (customParams):
  - `aiRepository`
  - `allowApproveWithSuggestions`
  - `autoStartRework`
  - `autoStartReworkConfigFile`
  - `branchCreateFnPath`
  - `commentMarkup`
  - `configPath`
  - `contentOutput`
  - `contentOutput.target`
  - `customStatuses`
  - `dryRun`
  - `formalGithubReview`
  - `importantBlocksApproval`
  - `knowledgeRepoDir`
  - `localTeammate`
  - `maxAutoReworkRounds`
  - `maxReviewThreadsBeforeForceApprove`
  - `onApproved`
  - `projectKey`
  - `removeLabel`
  - `reviewPolicy`
  - `reviewPolicy.identity`
  - `smFallback`
  - `trackerProvider`


## LLM step

- outputType: `none`
- Prompt snapshot: `agents/snapshots/pr_review.md`

### Output schemas

- `pr_review.json`
  - required: `recommendation`, `summary`, `generalComment`, `inlineComments`, `issueCounts`


## Custom params

- `responseTarget`: `"scm"`
- `removeLabel`: `"sm_story_review_triggered"`
- `checkOpenPR`: `true`
- `moveOnStart`: `false`
- `branchCreateFnPath` _(used by JS action)_
- `dryRun` _(used by JS action)_
- `knowledgeRepoDir` _(used by JS action)_
- `allowApproveWithSuggestions` _(used by JS action)_
- `childQuestions` _(used by JS action)_
- `commentMarkup` _(used by JS action)_
- `contexts` _(used by JS action)_
- `fields` _(used by JS action)_
- `importantBlocksApproval` _(used by JS action)_
- `jql` _(used by JS action)_
- `maxReviewThreadsBeforeForceApprove` _(used by JS action)_
- `parentContextFetch` _(used by JS action)_
- `reviewPolicy` _(used by JS action)_
- `reviewPolicy.identity` _(used by JS action)_
- `aiRepository` _(used by JS action)_
- `autoStartRework` _(used by JS action)_
- `autoStartReworkConfigFile` _(used by JS action)_
- `configPath` _(used by JS action)_
- `contentOutput` _(used by JS action)_
- `contentOutput.target` _(used by JS action)_
- `customStatuses` _(used by JS action)_
- `formalGithubReview` _(used by JS action)_
- `localTeammate` _(used by JS action)_
- `maxAutoReworkRounds` _(used by JS action)_
- `onApproved` _(used by JS action)_
- `projectKey` _(used by JS action)_
- `smFallback` _(used by JS action)_
- `trackerProvider` _(used by JS action)_

---
_Generated by js/agentDocGenerator.js_