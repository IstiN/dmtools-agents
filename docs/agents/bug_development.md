# bug development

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
