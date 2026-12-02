# Token Burn Defender

Token-burn defender — the deterministic watchdog for the "agent works, tokens
burn, result never lands" defect class in the dark-factory loop. Every tick it
re-derives per-(key, legType) strike streaks from run history (no durable
state), evaluates the P1–P6 landing predicates over workflow runs ×
factory-data token rows × landing evidence, and files ONE deliberately
unassigned needs-human issue per burned key — `agent:skip` sits in the
factory's notLabels, so nothing arms on it; only a human triages.

JSRunner-type agent (pure GraalJS via `action(params)`, machine-SM precedent):
**no AI CLI, no input folder, no tracker context anywhere** — the defender is
GitHub-only and runs from a cron kicker workflow.

## Detection contract (predicates.md §0–§5)

- key = run displayTitle first token (`gh-<n>` / `pr-<n>`); token-row map key
  `issue-<n>` / `pr-<n>` on the `factory-data` data branch.
- Workflow scope = the run's workflow FILENAME, derived from the raw REST
  record's `path` basename (`.github/workflows/ai-teammate.yml` →
  `ai-teammate.yml`) — the record's `name` is the run TITLE (raw template
  junk), never the workflow name; a `.yml`-shaped `name` is accepted as a
  legacy fallback; a record with neither is UNKNOWN and is dropped
  (fail-closed). Exact basename equality against `workflowFile` — no
  wildcards.
- legType = matched token row's `leg` ONLY — the run-title tail renders raw
  template junk and is never parsed.
- Concluded runs only (success | failure | timed_out); cancelled/queued never
  count NOR reset. Strike = the latest `strikeThreshold` concluded runs of the
  same (key, legType) ALL violating; a landing between violations resets the
  streak; the whole thing is derived from run history every tick.
- `graceMinutes` absorbs token-row landing lag (`at` ∈ [runEnd −
  `rowWindowBeforeMinutes`, runEnd + grace], closest row wins).

| id | Fires when | Threshold |
|---|---|---|
| P1 | success ∧ leg=dev ∧ no PR on `ai/gh-<n>` ∧ no branch commit in window ∧ no `ai_developed` | strikeThreshold |
| P2 | success ∧ leg=review ∧ no review object (ANY state incl. COMMENTED) ∧ no verdict comment | strikeThreshold |
| P3 | success ∧ leg=rework ∧ no head-branch commit ∧ not merged ∧ no cycle-closing comment | strikeThreshold |
| P4a | latest `strikeThreshold` rows of (key, leg) all `source:""` (`estimated`/`reported` are legitimate) | strikeThreshold |
| P4b | latest `strikeThreshold` concluded runs of the key all rowless, older than grace | strikeThreshold |
| P5 | row.requests ≥ caps[leg], or short run at half-cap, ∧ no landing; storms (≥ caps × `stormMultiplier`) fire on one row; capped legs only | strikeThreshold / 1 |
| P6 | red (failure/timed_out) ∧ requests ≥ caps[leg] ∧ no landing (reds stay ci-heal's unless spend-stranded; capped legs only) | 1 |

P1–P3 and P5/P6 run only for keys whose landing evidence was actually probed
this tick (`evidence.coveredKeys`; keys beyond `maxKeysPerTick` are skipped
and reported in the verdict). P4a/P4b always run — they walk tick-wide data.

**Post-merge landing-history anchor (drill night):** a MERGED PR is the
strongest landing evidence a review/rework leg can have — it resets the whole
key's streak (§5.2). Post-merge the formal review objects become invisible to
the API and gate-skipped no-op legs cannot commit, so without the anchor a
landed-clean key re-flagged as violations on every tick; with it, merged keys
are silent. Exact merged state at any time counts (runs started after the
merge are as terminal as those that predate it). P1 is unaffected — merged
dev PRs remain visible in the PR index.

**Verdict determinism:** every verdict is a pure function of the tick's
inputs (runs × token rows × landing evidence) — no durable state, identical
inputs reproduce identical strikes. Verdict changes BETWEEN ticks are always
data-driven (a newer concluded run, a landing row, a review object, a merge);
there is no other flip path. P6 is latest-observation-only (threshold 1); P5
is the streak walk with landing reset — the drill's pr-156 "observed 2 → 0"
flip is exactly the machine's clean review leg concluding between ticks.

Default `observeOnly: {P4a, P5, P6 = true}` — those strikes are recorded in
the verdict but not filed during the first week (cap tuning).

## Reaction

- ONE unassigned issue per key per tick: `[token-burn] <key> <leg>: <reason>
  (needs-human)`; several strikes of a key are grouped, title from the
  highest-priority strike, body lists every strike (run urls, token-row JSON,
  missing-postcondition list). No `Closes`, no assignee — ever.
- Labels exactly `token-burn`, `needs-human`, `agent:skip`, `tb:<key>`.
- **Anchor labeling** (`labelAnchor`, default `true`): a successful filing
  ALSO stamps `agent:skip` on the ANCHOR ticket (gh-N issue / pr-N
  PR-as-issue) — the factory's leg gate reads the anchor's labels, so the
  filed issue alone does not stop legs from arming (live enforcing proof
  needed a manual stamp on the anchor). observeOnly-only keys file nothing
  and thus label nothing; dryRun touches neither surface; a failed anchor
  stamp is recorded (`anchorLabelError`) and is non-fatal.
- Dedup: an open issue labeled `tb:<key>` suppresses the filing; when that
  label probe misses, an open issue with the exact title suppresses it too
  (a created-but-unlabeled issue from a failed `github_add_labels` must not
  be re-created every tick — `findOpenDuplicate` parity with ciAnalystPost).
  When the key's strikes include red-after-spend (P6), an open issue labeled
  `wf:<workflowFile>` suppresses the whole key (that surface is ci-heal's).
- `dryRun` (default `true`) emits the verdict only — no search, no create,
  no labels.
- A factory-data fetch miss skips the whole tick (tokens are decorative —
  a transient data-branch failure must never storm P4b false strikes).

## Parameters (the `tokenBurnDefender` customParams block)

Every value of the `tokenBurnDefender` block is patchable from the consuming
repo's `.dmtools/config.js`:
`tokenBurnDefender: {...}` (project section — wins), or
`jobParamPatches.token_burn_defender.customParams.tokenBurnDefender` (the
per-agent patch route), or CLI `--customParams` overrides. Arrays replace
wholesale; plain objects deep-merge knob by knob.

| Param | Default | Meaning |
|---|---|---|
| `dryRun` | `true` | Verdict only; never file. |
| `graceMinutes` | `15` | Token-row landing lag + landing-evidence window extension. |
| `strikeThreshold` | `2` | Consecutive violating runs/rows per (key, legType). |
| `evalWindowRuns` | `10` | Per-key history depth (ci-heal `-L` parity). |
| `caps` | `{dev:60, review:40, rework:50}` | Requests per leg for P5/P6. |
| `stormMultiplier` | `2` | P5 single-row fire at caps × this. |
| `volumeShortRunMinutes` | `20` | Short-run proxy bound for P5. |
| `observeOnly` | `{P4a,P5,P6:true}` | Strike recorded, never filed, per predicate. |
| `excludeWorkflows` | `[token-burn.yml, ci-chaos.yml, ci-code-chaos.yml]` | Chaos/self/other-lane exclusion. |
| `workflowFile` | `ai-teammate.yml` | Scope filter: only factory legs are monitored (@fa sessions and other workflows never enter the frame). |
| `maxKeysPerTick` | `25` | Evidence-gathering cap; keys beyond it are evidence-blind — their P1/P2/P3/P5/P6 checks are skipped (P4a/P4b still run) and the verdict names them in `window.keysWithoutEvidence`. |
| `perPage` | `100` | Run-listing page size. |
| `maxRunAgeDays` | `7` | Lookback bound for runs. |
| `rowWindowBeforeMinutes` | `2` | P4b row-join window before run end. |
| `dataBranch` | `factory-data` | Branch carrying the token-row asset. |
| `tokensAsset` | `agents-tokens.json` | Row map asset (never the legacy fa-tokens asset). |
| `verdictCommentMarkers` | `['Automated PR Review Completed', 'Automated Code Review']` | Comment bodies that count as landing evidence (both verified live machine-verdict comments). |
| `devBranchPrefix` | `ai/gh-` | Dev-branch shape for P1 branch probes. |
| `devLandedLabel` | `ai_developed` | Dev-landing label evidence. |
| `titlePrefix` | `[token-burn]` | Issue title prefix. |
| `commitsPerPage` | `10` | Branch-commit probe size. |
| `labelAnchor` | `true` | Stamp `agent:skip` on the anchor ticket when filing (the factory leg gate reads the anchor's labels). |

`jobParams.repo` (`owner/repo`) — or `.dmtools/config.js repository` — names
the monitored repository. `jobParams.ioOverrides` is a test seam
(machine-SM `ghRunner` parity): object whose members replace the io adapter's
methods; production runs never set it.

## Output

`outputs/token_burn_defender_result.json` + console summary + the action
return value:

```json
{
  "success": true,
  "dryRun": false,
  "repository": "owner/name",
  "window": {"runsScanned": 40, "keysScanned": 12, "evalWindowRuns": 10,
             "graceMinutes": 15, "strikeThreshold": 2},
  "strikes": [{"key": "gh-123", "legType": "dev", "predicate": "P1",
               "streak": 2, "threshold": 2, "runs": [], "rows": [],
               "missingPostconditions": ["no PR with head ai/gh-123"]}],
  "filed": [], "duplicates": [], "suppressedCiHeal": [],
  "observed": [], "planned": []
}
```

_Human doc: [`agents/docs/agents/token_burn_defender.md`](agents/docs/agents/token_burn_defender.md)_

## Attributes

| Attribute | Value |
|---|---|
| Job | `JSRunner` |
| Config | `token_burn_defender.json` |
| ContextId | `token_burn_defender` |
| outputType | `—` |
| skipAIProcessing | `false` |

## Actions






## LLM step

- outputType: `none`

## Custom params

- `tokenBurnDefender`:

  ```json
  {
    "dryRun": true,
    "graceMinutes": 15,
    "strikeThreshold": 2,
    "evalWindowRuns": 10,
    "caps": {
      "dev": 60,
      "review": 40,
      "rework": 50
    },
    "stormMultiplier": 2,
    "volumeShortRunMinutes": 20,
    "observeOnly": {
      "P1": false,
      "P2": false,
      "P3": false,
      "P4a": true,
      "P4b": false,
      "P5": true,
      "P6": true
    },
    "excludeWorkflows": [
      "token-burn.yml",
      "ci-chaos.yml",
      "ci-code-chaos.yml"
    ],
    "workflowFile": "ai-teammate.yml",
    "maxKeysPerTick": 25,
    "perPage": 100,
    "maxRunAgeDays": 7,
    "rowWindowBeforeMinutes": 2,
    "dataBranch": "factory-data",
    "tokensAsset": "agents-tokens.json",
    "verdictCommentMarkers": [
      "Automated PR Review Completed",
      "Automated Code Review"
    ],
    "devBranchPrefix": "ai/gh-",
    "devLandedLabel": "ai_developed",
    "labelAnchor": true,
    "titlePrefix": "[token-burn]",
    "commitsPerPage": 10
  }
  ```

---
_Generated by js/agentDocGenerator.js_