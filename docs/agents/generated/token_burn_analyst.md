# Token Burn Analyst

Token-burn analyst — the AI reasoning leg of the token-burn defense. The
deterministic defender (see `token_burn_defender`) raises strike families when
a dark-factory leg fails its own contract (burned provider tokens, nothing
landed); this agent is launched ONLY on a NEW family (the defender's `tb:`
dedup is its entire budget) and answers one question: **these tokens produced
no value — is the cause a defect in tracked files (repairable by a pull
request), something owned by the provider/humans, or no defect at all?** It
writes a strict verdict line (`active-burn` / `contained` / `clean`) plus a
report; the post action routes the suppression/report — the analyst itself
never fixes and never stops anything.

Teammate-type agent (REAL CLI run via `./agents/scripts/run-agent.sh`, the
`ci_analyst` shell precedent): preCliJS stages the strike-family dossier into
the input folder, the CLI agent reasons over it, postJS parses the verdict and
routes.

## Rollout contract (owner decisions, 2026-12-02)

- Ships **DORMANT to every repo**: `customParams.tokenBurnAnalyst.enabled`
  defaults to `false`, and the pack is STRUCTURALLY INERT then — the preJS
  stages nothing, probes nothing, and returns a falsy result that skips the
  CLI run entirely; the postJS (if ever reached) does zero io. Not even the
  result file is written when disabled.
- `enabled: true` exists ONLY in the owner repos (the agent-harness repo and
  the agents repo), flipped by the per-agent patch route
  (`.dmtools/config.js` → `jobParamPatches['token_burn_analyst']
  .customParams.tokenBurnAnalyst`) — deep-merged knob by knob over the job
  block, same route as `tokenBurnDefender`. Owner repos also carry
  `dryRun: false` (REAL). Everywhere else the workflow gate never launches the
  job and the in-pack gate keeps it inert even if something did.
- On/off = ONE config key (`enabled`), dryRun is the second (`dryRun`).

## Kit-lane launch contract (canonical workflow call)

- `customParams: {tokenBurnAnalyst: {dryRun, defenderVerdictPath}}`,
  `jobParams: {repo, machineAuthor}`, per-run `contextId:
  token-burn-analyst-<run_id>`.
- The defender tick's verdict arrives as the workflow artifact
  `token-burn-defender-verdict`, checked out to
  `outputs/token_burn_defender_result.json`; the preJS reads the verdict from
  `customParams.tokenBurnAnalyst.defenderVerdictPath` — ALWAYS honored, never
  hardcoded ('' falls back to that checkout location).
- A missing/unparsable verdict, or a verdict with no strikes, is a LOUD
  business failure (`{success:false}` skips the CLI): analyzing nothing would
  silently produce a bogus verdict (prompt hard rule 5 parity).

## preCliJSAction: `tokenBurnAnalystContext.js`

Stages two files (fixed paths, prompt Step 0 references them by name):

- `input/token_burn_analyst_params.json` — `{dryRun, machineAuthor,
  targetRepository, fuse}` (the proven fixture shape); `dryRun` resolution:
  knob block → legacy top-level → **default true** (the safe direction);
  machineAuthor/repo come from `jobParams` first (workflow contract), block
  and legacy customParams fall back.
- `input/token_burn_analyst_context.md` — the dossier, JSON, in the
  behavior-proven analyst-test fixture shape:
  - `strikeFamily` — keys, legType(s), predicates, launchedBy (the defender
    tick), strikeRecords (per-strike runs, tokenRows, missingPostconditions —
    **re-used verbatim from the verdict, never re-fetched**), keysOmitted;
  - `keyDossier` — per struck key: anchor (number/type/labels/state),
    anchorPr (state/mergedAt), concludedRuns, landingArtifacts (PRs, branch
    commits, labels, review objects, comment count), spendTotals (REQUEST
    counts + sources only — no token amounts; the analyst's `tokens: null`
    honesty is a proven behavior), tokenRows;
  - `containment` — filedIssues (this tick's verdict records + the open
    `tb:<key>` issues, deduped by number, never assigned), anchorLabels,
    agentSkipOnAnchor (labels read; the verdict's `anchorLabeled` trusted
    when a live label read fails), anchorPr (merged anchor ⇒ the
    anchor-silence note);
  - `providerSignals` — the family's token-row sources; the note states
    honestly that 429/402 transport signatures are NOT visible script-side.

Evidence reuse is capped and struck-keys-only: `tokenBurnIo.gatherEvidence` /
`fetchPrIndex` / `searchOpenIssuesByLabel` run for at most `CAP_KEYS` (25,
the defender `maxKeysPerTick` default) struck keys; `listRuns` /
`fetchTokenRows` are NEVER called (the verdict is the run/row source). The io
layer is `tokenBurnIo.defaultIo()` with the `jobParams.ioOverrides` test seam
(defender parity).

## postJSAction: `tokenBurnAnalystPost.js`

Parses the FIRST strict-JSON verdict line of `outputs/response.md` (tolerant
scan: fences, noise lines, whitespace; off-vocabulary shapes degrade to
`cause: unknown`), then routes — the loop acts, the analyst never did:

- `active-burn` → `agent:skip` stamped on each anchor named in `stopActions`
  (`#N` parsed first, `gh-N`/`pr-N` key tails as fallback, family keys as last
  resort; capped at 25) via `github_add_labels` with **owner/repo naming**
  (the tokenBurnIo round-4 write-bridge contract — `workspace`/`repository`
  dies on writes); then the full report commented onto the family's filed
  `[token-burn]` issues. Labeling failure is non-fatal and recorded loudly —
  the report must land regardless.
- `contained` → the report commented onto the filed issues for triage; no
  labels change. contained + a `tracked-file` shape is the **arming route**
  (prompt Step 6: the loop may arm a repair leg): an empty machineAuthor is a
  LOUD business failure — result record written, throw BEFORE any GitHub call
  (ciAnalystPost `requireMachineAuthor` parity).
- `clean` → the noise verdict commented onto the filed issue as closing
  rationale; the issue is NEVER closed/edited/reopened here (humans close).
- `dryRun` → zero GitHub calls; verdict + report recorded in
  `outputs/token_burn_analyst_result.json` only.
- Comments carry a `<!-- token-burn-analyst: <hash> -->` dedup marker (hash of
  the verdict line); a best-effort read of the issue's comments skips exact
  duplicates (a failed read posts anyway — duplicate beats silence). The
  comment bridge is a candidate chain (`github_create_comment` →
  `github_add_issue_comment` → `github_add_pr_comment`), ciAnalystPost
  parity. `github_assign_issue` does not exist in this pack — the filed
  issues stay unassigned by contract.

## customParams

The single knob block is `tokenBurnAnalyst` (patch route:
`jobParamPatches['token_burn_analyst'].customParams.tokenBurnAnalyst`);
every key below lives inside it:

- `enabled` — the owner gate; absent/falsey = structurally inert (default).
- `dryRun` — report-only; default `true`.
- `defenderVerdictPath` — the defender verdict JSON to read; the workflow
  always passes it; '' falls back to `outputs/token_burn_defender_result.json`.
- `machineAuthor` — the login the loop arms a contained+tracked-file repair
  leg on (jobParams.machineAuthor wins when the workflow passes it).
- `targetRepository` — `owner/repo` fallback for the evidence reads and the
  write naming (jobParams.repo wins); absent → unbound calls and the
  runtime's configured repo applies.

## Budget

One launch per NEW strike family (the defender's `tb:` dedup); no time-based
caps, no per-window quotas. The dossier bounds the context (struck keys only,
capped); the response is bounded by the prompt (~150 lines). Measured
behavior on real dossiers: ≈22k tokens/run upper bound, ~0.06% of one dev leg
(analyst-test report, 8/8 scenarios).

## Out of scope for this pack

No workflow/kit wiring lives here (separate `dmtools-agentic-workflows`
lane); no issue is ever closed or assigned by this pack; `clean` verdicts are
rationale comments only.

---
_Analyst v0.2.1 prompt (owner-reviewed); pack built on the ci_analyst shell +
tokenBurnIo round-4 contracts._

_Human doc: [`agents/docs/agents/token_burn_analyst.md`](agents/docs/agents/token_burn_analyst.md)_

## Attributes

| Attribute | Value |
|---|---|
| Job | `Teammate` |
| Config | `token_burn_analyst.json` |
| ContextId | `token_burn_analyst` |
| outputType | `none` |
| skipAIProcessing | `false` |

## Prompt snapshot

Full prompt / instruction set: [`agents/snapshots/token_burn_analyst.md`](agents/snapshots/token_burn_analyst.md)

## Actions


### preCliJSAction: `tokenBurnAnalystContext.js`

_Token-Burn Analyst — preCliJSAction: stage the strike-family dossier._

- Source: `agents/js/tokenBurnAnalystContext.js`
- Parameters (customParams):
  - `tokenBurnAnalyst`


### postJSAction: `tokenBurnAnalystPost.js`

_Token-Burn Analyst — postJSAction: parse the strict verdict line, route the report._

- Source: `agents/js/tokenBurnAnalystPost.js`
- Parameters (customParams):
  - `enabled`
  - `machineAuthor`
  - `tokenBurnAnalyst`


## LLM step

- outputType: `none`
- Prompt snapshot: `agents/snapshots/token_burn_analyst.md`

## Custom params

- `tokenBurnAnalyst`:

  ```json
  {
    "enabled": false,
    "dryRun": true,
    "defenderVerdictPath": "",
    "machineAuthor": "",
    "targetRepository": ""
  }
  ```
- `enabled` _(used by JS action)_
- `machineAuthor` _(used by JS action)_

---
_Generated by js/agentDocGenerator.js_