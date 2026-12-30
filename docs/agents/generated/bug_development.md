# Bug Development

Implements a bug fix end to end: checks out the repository, analyzes the root cause, writes the fix with tests, and opens a pull request.

## Parameters

Configured via `customParams` in the agent JSON or the project `.dmtools/config.js` (project values win).

- `branchCreateFnPath` — path to a JS hook that creates the feature branch (two-branch flow customization).
- `cacheToReleases` — when enabled, the autocommit timer also snapshots accumulated CLI output into a git release asset (restore point on a killed run).
- `autoSaveCommitMessage` — optional template for the periodic WIP auto-save commit made by the timer (default `{ticketKey} WIP auto-save {timestamp}`; also `formats.commitMessage.autoSave` in the project config). Use it when the target repo's commit-msg hook requires a tracker key, e.g. `AB#{ticketKey} WIP auto-save {timestamp}`.
- `checkOpenPR` — when `true`, skip tickets that already have an open pull request for this work.
- `scmProvider` — SCM provider override (`github`, `gitlab`, …) for this run (autocommit timer and release snapshots route through it).
- `developmentMode` / `developmentModeConfig` — `default` | `plan` | `adaptive` (missing/unknown ⇒ `default`); `adaptive` = estimates in-leg, self-selects plan at `developmentModeConfig.adaptive.planThreshold` (default `3`), stamps `dev-plan-escalated`, records `outputs/<KEY>/scope_estimate.json`. Details: `docs/development-mode.md` §2.3.
- `removeLabel` — label removed from the ticket after a successful run (idempotency cleanup).
- `legResponseContract` — this agent inherits the dev response-contract gate by delegation: the normal-fix path hands off to `developTicketAndCreatePR`, which validates `outputs/response.md` before cutting the PR (`{ mode: 'shadow' | 'enforce', minBodyChars: 200 }`; `shadow` warns via `RESPONSE-CONTRACT-SHADOW:` and proceeds, `enforce` fails the run via `RESPONSE-CONTRACT-REJECTED:` before any PR exists). This agent's own half of the contract is propagation: the marked `legResponseInvalid` error is rethrown, never converted into a returned failure. Per-repo patchable via config deepMerge.
- `providerTransientBackoffSec` — backoff seconds before the one bounded resume of the persisted fa session when the leg died in a whole-provider-chain outage (HTTP 5xx/429 "Provider chain exhausted"; default `90`). The outage resume fires even with the feedback loop disabled globally; `feedbackLoop.missingResponse.enabled: false` opts out. When the resume fails, the reset comment names the failing models and codes instead of guessing a rate limit.
- `targetRepository` — repository override block (`owner`, `repo`, `baseBranch`, `workingDir`) — run the work against this repository instead of the project default.

- `responseTarget`: `"scm"` — `outputs/response.md` becomes the PR body/comment, so the output-format prompt is GitHub-Flavored Markdown even on Jira (conditions `isResponseToScm.js` / `isResponseToTracker.js`).

_Human doc: [`agents/docs/agents/bug_development.md`](agents/docs/agents/bug_development.md)_

## Attributes

| Attribute | Value |
|---|---|
| Job | `Teammate` |
| Config | `bug_development.json` |
| ContextId | `bug_development` |
| outputType | `none` |
| skipAIProcessing | `true` |

## Prompt snapshot

Full prompt / instruction set: [`agents/snapshots/bug_development.md`](agents/snapshots/bug_development.md)

## Actions

### preJSAction: `checkWipLabel.js`

_Check WIP Label Pre-Action_

- Source: `agents/js/checkWipLabel.js`
- Parameters (customParams):
  - `branchCreateFnPath`
  - `checkOpenPR`
  - `dryRun`
  - `knowledgeRepoDir`

### preCliJSAction: `preCliDevelopmentSetup.js`

_Pre-CLI Development Setup Action_

- Source: `agents/js/preCliDevelopmentSetup.js`
- Writes:
  - `input/<KEY>/merge_conflicts.md`
  - `outputs/pr_base_branch.txt`
- Side effects:
  - post ticket comment (via tracker)
  - git push
  - git checkout
  - git merge
- Parameters (customParams):
  - `aiRepository`
  - `artefactRepository`
  - `branchCreateFnPath`
  - `childQuestions`
  - `commentMarkup`
  - `contexts`
  - `developmentMode`
  - `developmentModeConfig`
  - `developmentModeConfig.adaptive`
  - `developmentModeConfig.plan`
  - `dryRun`
  - `feedbackLoop`
  - `feedbackLoop.qualityGates.gates`
  - `fields`
  - `jql`
  - `knowledgeRepoDir`
  - `parentContextFetch`
  - `restoreFromReleases`
  - `scmProvider`
  - `setupCommands`
  - `squashReworkWip`
  - `targetRepository`
  - `targetRepository.workingDir`


### postJSAction: `developBugAndCreatePR.js`

_Develop Bug and Create PR Post-Action_

- Source: `agents/js/developBugAndCreatePR.js`
- Side effects:
  - post ticket comment (via tracker)
  - move ticket to status (via tracker)
  - git push
  - git checkout
- Parameters (customParams):
  - `aiRepository`
  - `artefactRepository`
  - `autoStartReview`
  - `autoStartReviewConfigFile`
  - `cacheToReleases`
  - `commentMarkup`
  - `configPath`
  - `contentOutput`
  - `contentOutput.target`
  - `customStatuses`
  - `developmentMode`
  - `developmentModeConfig`
  - `developmentModeConfig.adaptive`
  - `developmentModeConfig.plan`
  - `dryRun`
  - `feedbackLoop`
  - `legResponseContract`
  - `localTeammate`
  - `managedSubmodules`
  - `projectKey`
  - `providerTransientBackoffSec`
  - `pushSubmodules`
  - `removeLabel`
  - `removeLabels`
  - `removeLabels.forEach`
  - `scmProvider`
  - `smFallback`
  - `squashReworkWip`
  - `targetRepository`
  - `targetRepository.workingDir`
  - `trackerProvider`

### timerJSAction: `timerAutoCommitAndSave.js`

_Timer JS Action — Auto-commit, push, and save session artefacts_

- Source: `agents/js/timerAutoCommitAndSave.js`
- Side effects:
  - git push
  - git merge
- Parameters (customParams):
  - `aiRepository`
  - `artefactRepository`
  - `autoSaveCommitMessage`
  - `cacheToReleases`
  - `cacheToReleases.releaseNameTemplate`
  - `cacheToReleases.releaseTagTemplate`
  - `scmProvider`
  - `targetRepository`

## LLM step

- outputType: `none`
- Prompt snapshot: `agents/snapshots/bug_development.md`

## Custom params

- `responseTarget`: `"scm"`
- `removeLabel`: `"sm_bug_development_triggered"`
- `developmentMode`: `"adaptive"`
- `developmentModeConfig`:

  ```json
  {
    "adaptive": {
      "planThreshold": 3
    }
  }
  ```
- `legResponseContract`:

  ```json
  {
    "mode": "shadow",
    "minBodyChars": 200
  }
  ```
- `branchCreateFnPath` _(used by JS action)_
- `checkOpenPR` _(used by JS action)_
- `dryRun` _(used by JS action)_
- `knowledgeRepoDir` _(used by JS action)_
- `aiRepository` _(used by JS action)_
- `artefactRepository` _(used by JS action)_
- `childQuestions` _(used by JS action)_
- `commentMarkup` _(used by JS action)_
- `contexts` _(used by JS action)_
- `feedbackLoop` _(used by JS action)_
- `feedbackLoop.qualityGates.gates` _(used by JS action)_
- `fields` _(used by JS action)_
- `jql` _(used by JS action)_
- `parentContextFetch` _(used by JS action)_
- `restoreFromReleases` _(used by JS action)_
- `scmProvider` _(used by JS action)_
- `setupCommands` _(used by JS action)_
- `squashReworkWip` _(used by JS action)_
- `targetRepository` _(used by JS action)_
- `targetRepository.workingDir` _(used by JS action)_
- `autoStartReview` _(used by JS action)_
- `autoStartReviewConfigFile` _(used by JS action)_
- `cacheToReleases` _(used by JS action)_
- `configPath` _(used by JS action)_
- `contentOutput` _(used by JS action)_
- `contentOutput.target` _(used by JS action)_
- `customStatuses` _(used by JS action)_
- `localTeammate` _(used by JS action)_
- `managedSubmodules` _(used by JS action)_
- `projectKey` _(used by JS action)_
- `providerTransientBackoffSec` _(used by JS action)_
- `pushSubmodules` _(used by JS action)_
- `removeLabels` _(used by JS action)_
- `removeLabels.forEach` _(used by JS action)_
- `smFallback` _(used by JS action)_
- `trackerProvider` _(used by JS action)_
- `autoSaveCommitMessage` _(used by JS action)_
- `cacheToReleases.releaseNameTemplate` _(used by JS action)_
- `cacheToReleases.releaseTagTemplate` _(used by JS action)_

---
_Generated by js/agentDocGenerator.js_