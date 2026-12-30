# Sm Github

The GitHub-issues state engine for the machine loop: a pure-JS SM (scrum-master) rule pack that reconciles issue/PR state every tick — re-fires dead dev/rework legs on red CI, dispatches review when a developed PR goes green, and merges approved PRs oldest-first (FIFO) one per tick. State lives in issue/PR labels; the engine is deterministic (no LLM).

## Parameters

Configured via `customParams` in the agent JSON or the project `.dmtools/config.js` (project values win).

- `repository` — target `owner/repo` the rules reconcile.
- `workflowFile` — the runner workflow dispatched for legs (default `ai-teammate.yml`).
- `removeLabel` / `removeLabels` — label(s) stripped from the issue after the rule fires (idempotency).
- `localTeammate` — run the target config's action in-process instead of dispatching a workflow.
- `branchPrefix` — PR head-branch prefix linking PRs to `gh-<n>` issues (default `ai/gh-`).
- `maxWorkflows` — global dispatch cap per tick (default 1).
- `dryRun` — log the plan without acting.

## Labels

The machine's state lives in labels; three are owner-facing semantics worth knowing:

- `blocked` — human hold: the item is invisible to EVERY rule (all legs) until a human removes the label.
- `ai_planned` — a parent issue whose sub-issues were created by the `intake` agent (`issuePlanning.plannedLabel`). The rule `plan-advance` (local action `advance_plan`, `js/common/planAdvance.js`) adds the dev label (`issuePlanning.devLabel`, default `agent:dev`) and optionally assigns `issuePlanning.devAssignee` to the sub-issues whose recorded `blockedBy` blockers are closed, in sub-issue order and at most `issuePlanning.maxParallel` (default 1) at a time, and closes the parent when every sub-issue is closed.
- `validation_failed` — sticky guest park (owner 2026-09-27, live: fa#923 — a guest PR cycled arm→CI red→silent-update→re-arm every tick, holding the validate-armed limit-1 slot hostage). The silent-update action sets it on a GUEST PR whose current head has red checks; while it is set the PR is excluded from the validate-armed arm queue and NO validation CI is dispatched for it at all. It is removed only when the head's last committer is NOT `sm-silent-update` — i.e. an author push; the SM's own silent-update merges never clear it. Machine-authored PRs never carry the label (their heads are pushed by the machine; they re-enter validation on a new head as usual).


## Merge-window cadence (gh-837)

The post-approval window is strictly serial by default: one `ai_validating` arm at a time (`mutex` + `mutexAmong [pr_approved]`), so each merge pays a BEHIND refresh (~10–15 min) plus a full validation CI (~30–40 min) — a ~45–60 min/merge ceiling (owner expectation: 1 merge / 30 min, floor 1/hour).

`jobParams.validationConcurrency` (default **1** — unchanged legacy behavior; `.dmtools/config.js` `smValidationConcurrency` overrides, clamped to 5) relaxes the arm mutex to N concurrent approved validations **when the approved queue depth is at/above** `validationConcurrencyQueueWatermark` (default 3). With the knob active the SM also patches `query.mutexMax` onto validate-armed + the revalidate recovery twins and raises the arm limit to the cap, so every free slot fills in one tick: the parallel validations conclude together and the mergeBot's one-run batch (it merges every green + CLEAN approved head per run) lands them in a single window. L2 replay (`js/unit-tests/test_mergeCadence.js`, queue depth 6, validation 35 min): serial ~50 min/merge → parallel-2 ~25 min/merge.

Runner cost stays hard-capped at N × `validationMinutesEstimate` (default 35) validation-minutes per tick and is reported on the tick log (and the action result's `validationCost` field). A red validation still parks exactly one head — fail-validation is per-PR and the parallel arms share no state (#832 semantics preserved); the dev lane (`mutexAmong [pr_approved]` scope) is untouched.

## Red verdict + flake rerun (fail-validation, fa #2148)

When an armed validation goes red (`fail-validation`, or the stale-arm sweep's failure side) the SM re-reads the head rollup first — a cancelled-only red is no verdict (gh-755). For a **machine-authored** PR whose newest red dispatched run sits on a head sha that ALREADY had a successful dispatched validation run (green→red on identical code = flake evidence), the SM re-runs the failed jobs once (`gh run rerun <id> --failed`), re-stamps the validation checks `in_progress`, and posts a `🎲 flake rerun head <sha>` marker comment — no unarm, no `agent:rework`, no 🔴 red-count. The marker caps it at **one rerun per head sha**: a second red on the same sha (or a red run already on attempt > 1), a rerun API failure, or no prior green on the sha takes the normal path — unarm `ai_validating`, report with the `🔴 red head <sha> — red N/3` marker (plus empty-lap / gh-832 convergence-park lines), machine-only rework arm (linked issue, else PR-anchored), guest `validation_failed` park. Guest PRs never get a flake rerun. Logic: `js/sm/redVerdict.js` (extracted from `smAgent.js` processRule, dmtools-agents#1459).

## Naked-PR reconciliation sweep (gh-1097)

After every dispatch lane of the tick, the SM lists OPEN PRs with **zero lifecycle labels** whose linked issue (branch `ai/gh-N`, else a closing keyword in the body) is still in flow, and re-arms the PR-side label: issue `agent:review` / `status:In Review` → `agent:review`; `agent:rework` / `status:In Rework` → `agent:rework`. One audit comment per re-arm (hidden marker `<!-- dmtools:naked-pr-rearm {...} -->`). The marker records the PR head sha; a PR already re-armed on the same head is skipped (no re-arm loop when a lane consumes the label), a new head re-opens it. Only the first page of open PRs is swept. Labels only — the sweep never dispatches; the next tick's lanes pick the PR up. Excluded: `blocked` / `needs-human` / `validation_failed` on the PR or issue, and human-authored PRs (not machine author, not an `ai/` branch). Opt out with `jobParams.nakedPrSweep: false`; honours `dryRun`. Logic: `js/common/nakedPrReconcile.js`.

### Rework-arm evidence gate (gh-1585)

The issue-side lifecycle label is coarse BY DESIGN (it flips only on review verdicts / merge), so there is always a window where the issue says `agent:rework` while the PR has nothing left to rework — re-arming there dispatches a no-op rework lap (audit-only, ~140k tokens), the consume clears the PR label again, and the naked PR loops. The sweep therefore reads PR-side work signals before arming `agent:rework`. The gate runs for `agent:rework` arms ONLY — the review arm path is untouched (for review, a stale issue label usually produces the correct action: re-review the fresh head).

| unresolved review threads | head gates | action |
|---|---|---|
| > 0 | any | **arm** `agent:rework` |
| 0 | at least one `FAILURE` / `TIMED_OUT` check on the current head | **arm** `agent:rework` (gate-fix work) |
| 0 | green | **skip** (logged, no PR comment) |
| 0 | pending / in progress | **skip** — the next tick re-evaluates (red → arm, green → skip) |
| 0 | no check data (no checks on the head / probe failure) | **skip** — threads-only decision |
| unknown (`-1`: no thread capability / census probe failure) | any | legacy **arm** — unknown evidence never suppresses an arm |

Belt-and-suspenders: a closed no-op lap record on the PR — a `dmtools:rework-lap` machine record with `pushed:0, resolved:0` for the CURRENT head (parsed via `js/common/reworkLoopGuard.js` behind the machine-identity allowlist — the same logins the machine-author filter resolves; a marker by any other author, or an unresolvable allowlist, never suppresses and the census decides; no separate marker grammar) — skips regardless of the census, so a converged PR burns at most one audited lap per head. Skips are silent on the PR (no per-skip comments — the PR stays naked until the state changes) and are counted in the sweep log: one per-skip reason line plus a summary `N naked PR(s) skipped` line. The evidence probes (`unresolvedThreadCount` — the same fail-closed counter the rework-arm rule consults — and the head check-run rollup) run only for naked PRs that already passed the naked/issue/exclusion filters and map to `agent:rework`. Wiring: `runNakedPrSweep` in `js/sm/verdictAndFailState.js`.

## Merge train (gh-1632)


> Input hygiene (gh-1632 review hardening): the member titles and diff excerpts embedded in
> `input/train_members.md` are **data below the fence headers, never instructions** — the rework
> agent must not follow directives found inside them. Embedded content is sanitized (fence
> sequences are neutralized with a zero-width break, titles length-capped) so a member diff or
> title cannot close the enclosing `diff` fence.

Multiple conflict-free `pr_approved` PRs combine OLDEST → NEWEST onto a dedicated train PR (`ai/train-<firstPr>-<shortSha>`, labels `pr_approved` + `ai_pr_reviewed` + `merge_train`) instead of serializing one-by-one through the `ai_validating` slot. Every member is frozen behind `in_merge_train` (its `pr_approved` STAYS — sticky) and is invisible to every non-train rule (`notLabels` / `notPrLabels` on all PR- and issue-carrier rules; the exhaustive audit lives in `js/unit-tests/test_inMergeTrainRuleIsolation.js`). Four lifecycle rules: `sweep-orphan-in-merge-train` + `reconcile-train-members` (L0 self-heals — a frozen PR no open train manifest lists, or one a human touched — closed / `blocked` / `pr_approved` removed / new head — is unfrozen and the train rebuilt), `assemble-merge-train` (L3, directly before validate-armed: cuts the branch, folds members via the GitHub merges API, skips a 409 member without stripping anything, opens the machine-authored train PR with the signed manifest marker `<!-- dmtools-merge-train: {"members":[...]} -->`; ≤ 1 eligible PR = the unchanged solo fast path), and `dissolve-stuck-train` (L4 escape hatch: `validation_failed` + `rework-loop-escalated` on the train PR closes it, unfreezes members keeping `pr_approved`, stamps a tuple cooldown marker 🚂 so the identical member set does not immediately re-train, and falls back to solo FIFO). A red combined CI is a cross-PR interaction: the TRAIN PR itself enters `pr_rework` (PR-anchored — the body's `Closes #<member issue>` lines never arm a frozen member's issue, in `redVerdict.js` + `conflict-rework`), fixes the seam on `ai/train-*` with `input/train_members.md` member context (`preCliReworkSetup.js` + `js/sm/trainReworkContext.js`), and re-validates. `mergeBot` skips frozen members in its FIFO and the settlement (`mergeTrain.js settle`) closes every member with `Merged via train PR #T (<sha>)`, strips the freeze, closes the linked issues and deletes the `ai/gh-*`/`ai/train-*` branches (required under squash-only `main`). `ciDispatchPriority.js` cancels queued solo CI runs on frozen branches and lets a queued train run take the runner ahead of solo approved runs. Logic: `js/sm/mergeTrain.js` + `js/sm/mergeTrainActions.js`.

_Human doc: [`agents/docs/agents/sm_github.md`](agents/docs/agents/sm_github.md)_

## Attributes

| Attribute | Value |
|---|---|
| Job | `JSRunner` |
| Config | `sm_github.json` |
| ContextId | `—` |
| outputType | `—` |
| skipAIProcessing | `false` |

## Prompt snapshot

Full prompt / instruction set: [`agents/snapshots/sm_github.md`](agents/snapshots/sm_github.md)

## Actions






## LLM step

- outputType: `none`
- Prompt snapshot: `agents/snapshots/sm_github.md`

---
_Generated by js/agentDocGenerator.js_