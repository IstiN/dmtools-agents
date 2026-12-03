# pr rework

Reworks a pull request after review: reads review comments, implements the requested fixes, and pushes updates to the PR branch.

## Parameters

Configured via `customParams` in the agent JSON or the project `.dmtools/config.js` (project values win).

- `autoStartReview` — when `true`, automatically trigger the PR review workflow after this agent finishes.
- `autoStartReviewConfigFile` — agent config file used for the auto-started review workflow.
- `branchCreateFnPath` — path to a JS hook that creates the feature branch (two-branch flow customization).
- `branchSyncFnPath` — path to a JS hook that syncs the base branch before rebasing.
- `cacheToReleases` — when enabled, caches the workspace into a git release so later runs restore instead of re-cloning.
- `autoSaveCommitMessage` — optional template for the periodic WIP auto-save commit made by the timer (default `{ticketKey} WIP auto-save {timestamp}`; also `formats.commitMessage.autoSave` in the project config). Use it when the target repo's commit-msg hook requires a tracker key, e.g. `AB#{ticketKey} WIP auto-save {timestamp}`.
- `squashReworkWip` — folds the timer's `WIP auto-save` commits (and the rework commit) since the rework base into ONE commit with the `formats.commitMessage.rework` message before the push, using `--force-with-lease`. Skipped (with a warning, history untouched) when the base is unknown, a non-self-heal merge or a foreign commit is in the range, or there is only one commit. Default on (`true`); set `false` to disable.
- `checkOpenPR` — when `true`, skip tickets that already have an open pull request for this work.
- `workstateDiet` — when strictly `true`, the rework leg runs the **workstate-diet prompt set** (`instructions/pr_rework_v2/*`) instead of the legacy set (`instructions/pr_rework/*`): the agent writes a per-lap machine ledger `outputs/workstate.md` (`WS-<n>` items, `done`/`tried`/`failed`/`disputed`, evidence), stamps `based_on: head/base` provenance, reads workstate-first (full CI logs only when `ci_classification.json` demands them, diff as the lap delta), and runs the full test suite once per lap. Default off — the flag is absent or any value other than strict `true` keeps the legacy behavior, so merging/rolling back this variant is a one-line config flip. The two prompt sets cannot mix: `js/conditions/isWorkstateDiet.js` / `isLegacyReworkPrompts.js` assemble exactly one variant per run.
- `removeLabel` — label removed from the ticket after a successful run (idempotency cleanup).
- `removeLabels` — list of labels removed from the ticket after a successful run.
- `scmProvider` — SCM provider override (`github`, `gitlab`, …) for this run.
- `targetRepository` — repository override block (`owner`, `repo`, `baseBranch`, `workingDir`) — run the work against this repository instead of the project default.

- `responseTarget`: `"scm"` — `outputs/response.md` becomes the PR body/comment, so the output-format prompt is GitHub-Flavored Markdown even on Jira (conditions `isResponseToScm.js` / `isResponseToTracker.js`).

## Workstate diet variant — how to enable / disable

The diet prompt set ships in the same pack as the legacy set; which one a leg uses is decided per run by `customParams.workstateDiet` (strict `true` = diet, anything else = legacy default).

**Enable** — either in the repo's runner config (`.dmtools/runners/fa-rework.json`):

```json
{
  "parent": { "path": ".dmtools/packs/pr_rework-0.1.389.zip" },
  "params": {
    "customParams": {
      "workstateDiet": true,
      "targetRepository": { "workingDir": ".", "baseBranch": "main" }
    }
  }
}
```

or centrally in the project config (`.dmtools/config.js`), which patches every pr_rework run:

```js
module.exports = {
  agentParamPatches: {
    pr_rework: { customParams: { workstateDiet: true } }
  }
};
```

**Disable / roll back** — set `"workstateDiet": false` or remove the key entirely: the leg assembles the legacy prompt set (`instructions/pr_rework/*`, byte-identical to the pre-diet pack) and behaves exactly as before. No pack swap, no revert, no redeploy — the other variant rides in the same zip.

**Verify which set a run used:** the diet leg posts `outputs/response.md` carrying a `based_on: head <sha> base <sha>` stamp and a `## Workstate` table, and writes `outputs/workstate.md`; a legacy leg writes neither. `dmtools compile pr_rework.json --version X.Y.Z` packs both sets (`instructions/pr_rework_v2/*` + `js/conditions/is{WorkstateDiet,LegacyReworkPrompts}.js` are part of the manifest).
