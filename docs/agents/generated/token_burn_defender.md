# Token Burn Defender

Token-burn defender — the deterministic watchdog for the "agent works, tokens
burn, result never lands" defect class in the dark-factory loop. Every tick it
re-derives per-(entity, legType) strike streaks from run history (no durable
state, no calendar lookback), groups runs into ISSUE+PR FAMILY entities,
evaluates the P1–P6 landing predicates over workflow runs × factory-data
token rows × landing evidence, and files ONE deliberately unassigned
needs-human issue per burned entity — `agent:skip` sits in the factory's
notLabels, so nothing arms on it; only a human triages.

JSRunner-type agent (pure GraalJS via `action(params)`, machine-SM precedent):
**no AI CLI, no input folder, no tracker context anywhere** — the defender is
GitHub-only and runs from a cron kicker workflow.

## Detection contract (predicates.md §0–§5)

- run key = run displayTitle first token (`gh-<n>` / `pr-<n>`); token-row map key
  `issue-<n>` / `pr-<n>` on the `factory-data` data branch.
- **Family entities (D2):** the entity is the ANCHOR ISSUE `gh-<n>` when
  known, else the standalone `pr-<n>`. A `pr-<m>` run joins family `gh-<n>`
  when its PR's head branch matches `devBranchPrefix + n` (`ai/gh-n`) via
  the PR index (open + closed listings); a manual PR with no resolvable
  family stays its own entity — never dropped. Observations keep their
  source key (`gh-<n>` / `pr-<m>`) and join rows via their own spelling;
  the entity's row list is the union of every member's rows.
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
  same (entity, legType) ALL violating; a landing between violations resets the
  streak; the whole thing is derived from run history every tick.
- **Per-type window (D3):** `evalWindowRuns` applies AFTER the legType
  split — each type slice keeps its own newest N observations (a review
  flood can no longer dilute or bump out a dev streak), and rowless runs
  form their own `__untyped__` slice, windowed independently.
- **No time lookback (D1):** the removed day-based lookback knob is gone —
  the noise lever is the lifecycle guard below. An alive entity counts leg
  history of ANY age (a draft PR legitimately burns for a week+ when
  returned to work).
- **Lifecycle guard (D4):** an entity CLOSED (anchor issue closed AND no
  open PR in the family; a standalone PR not open) never flags and burns no
  evidence probes — it is skipped and named in `window.closedEntities`. An
  ALIVE entity flags on any leg age. The issue-state probe
  (`fetchIssueState`) failing NEVER closes the entity: it stays alive
  (flagging possible) and is surfaced in `window.keysWithoutLifecycle` —
  never silently blind.
- `graceMinutes` absorbs token-row landing lag (`at` ∈ [runEnd −
  `rowWindowBeforeMinutes`, runEnd + grace], closest row wins).

**Deterministic row↔run join (gh-1615):** rows published WITH a `runId`
(the producing leg's workflow run id — both producers carry it) join their
run DIRECTLY; the timestamp window never applies to them, so the
publish-time-`at` vs post-tail-`endedAt` race is gone for new rows. The
window remains the fallback for legacy runId-less rows only — a foreign
run's runId row can never be stolen into another run's window. The before
window itself is widened 2 → 10 minutes: the producer stamps `at` at
publish time while GitHub stamps `endedAt` only after ALL post steps land
(verdict + registry comments, thread resolution, artifact commits — the
live case landed 29 s outside the old 2-min window).

**No-op rows:** a guard latch-off / duplicate-dispatch leg exits fast
SUCCESS with zero usage and no row — the reporter projects a zero-token
row (`source: "no-op"`, `at` = run end, `runId` carried) for exactly that
population (fast success runs under 3 min = the `rowlessMinDurationMinutes`
default). The run then joins AND resets the P4b walk. `no-op` is a
legitimate source — never the P4a empty-source population.

| id | Fires when | Threshold |
|---|---|---|
| P1 | success ∧ leg=dev ∧ no PR on `ai/gh-<n>` ∧ no branch commit in window ∧ no `ai_developed` | strikeThreshold |
| P2 | success ∧ leg=review ∧ no review object (ANY state incl. COMMENTED) ∧ no verdict comment | strikeThreshold |
| P3 | success ∧ leg=rework ∧ no head-branch commit ∧ not merged ∧ no cycle-closing comment (rework set — review verdicts ∪ rework close markers) | strikeThreshold |
| P4a | latest `strikeThreshold` rows of (key, leg) all `source:""` (`estimated`/`reported`/`no-op` are legitimate) | strikeThreshold |
| P4b | latest `strikeThreshold` concluded runs of the key all rowless, older than grace | strikeThreshold |
| P5 | row.requests ≥ caps[leg], or short run at half-cap, ∧ no landing; storms (≥ caps × `stormMultiplier`) fire on one row; capped legs only | strikeThreshold / 1 |
| P6 | red (failure/timed_out) ∧ requests ≥ caps[leg] ∧ no landing (reds stay ci-heal's unless spend-stranded; capped legs only) | 1 |

P1–P3 and P5/P6 run only for keys whose landing evidence was actually probed
this tick (`evidence.coveredKeys`; keys beyond `maxKeysPerTick` are skipped
and reported in the verdict). P4a/P4b always run — they walk tick-wide data.

**Leg-scoped verdict markers (gh-1583):** the cycle-closing comment check is
per-leg. A REVIEW leg (P2) counts only the `verdictCommentMarkers` bodies
(review verdict comments). A REWORK leg (P3) counts a superset — those same
review markers ∪ the rework leg's OWN closing records: the visible
`Rework Complete` completion heading and the `dmtools:rework-lap` machine
lap record — so a properly closed no-op lap never reads as "no
cycle-closing verdict comment". `reworkVerdictCommentMarkers` replaces the
whole rework set when set.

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

- ONE unassigned issue per ENTITY per tick (D5 — never one per failing type):
  `[token-burn] <entityKey> <leg>: <reason> (needs-human)`; several strikes
  of an entity are grouped (mixed-type dev+rework file exactly ONE issue
  listing both), title from the highest-priority strike, body lists every
  strike (per-section source keys, run urls, token-row JSON,
  missing-postcondition list). No `Closes`, no assignee — ever.
- Labels exactly `token-burn`, `needs-human`, `agent:skip`, `tb:<entityKey>`.
- **Anchor labeling** (`labelAnchor`, default `true`): a successful filing
  ALSO stamps `agent:skip` on the family's ANCHOR ISSUE (gh-N) — the
  factory's leg gate reads the anchor's labels, so the filed issue alone
  does not stop legs from arming (live enforcing proof needed a manual stamp
  on the anchor). A STANDALONE pr-M entity has no anchor issue: the stamp is
  skipped and the skip is recorded in the verdict (`anchorNote`) — the
  PR-as-issue stamping of earlier rounds is gone. observeOnly-only entities
  file nothing and thus label nothing; dryRun touches neither surface; a
  failed anchor stamp is recorded (`anchorLabelError`) and is non-fatal.
- Dedup: an open issue labeled `tb:<entityKey>` suppresses the filing; when
  that label probe misses, an open issue with the exact title suppresses it
  too (a created-but-unlabeled issue from a failed `github_add_labels` must
  not be re-created every tick — `findOpenDuplicate` parity with
  ciAnalystPost). When the entity's strikes include red-after-spend (P6), an
  open issue labeled `wf:<workflowFile>` suppresses the whole entity (that
  surface is ci-heal's).
- `dryRun` (default `true`) emits the verdict only — no search, no create,
  no labels.
- A factory-data fetch miss skips the whole tick (tokens are decorative —
  a transient data-branch failure must never storm P4b false strikes).
- **Closed-issue epoch mute (2026-12-08, unconditional — no knob):** a human
  closing an entity's reaction issue means "fixed everything for this
  entity". Every tick the defender searches CLOSED issues carrying any of
  the entity's `tb:` dedup labels (`tb:<key>` ∪ `tb:<sourceKey>` —
  label-search ONLY, no title probe; `searchClosedIssuesByLabel`) and takes
  max(`closedAt`) as the entity's EPOCH. Runs concluded before the epoch
  (and their token rows) stop being evidence for THAT entity — the slicing
  happens at frame assembly, per-entity observation lists only; the shared
  tick-wide inputs (`rowsMap`, the run list) are never filtered, so no
  other entity's P4a/P4b walk sees a manufactured orphan. Post-epoch runs
  evaluate fresh (streak from zero): `strikeThreshold` fresh violations
  file a NEW reaction issue whose body carries the linkage line
  `Follows up #<oldIssueNumber> (closed at <ISO closedAt>)` (ci_analyst
  precedent), and the fresh-file path stamps the anchor as today. The epoch
  applies ONLY while the issue is closed — a REOPENED issue revokes it (the
  full history window returns; the probe re-checks `state`, not just
  `closedAt`). A closed issue that lost its `tb:` labels is an accepted
  blind spot (same non-atomicity class as the open dedup). The resume
  protocol is close-then-strip: the anchor stamp comment instructs closing
  the reaction issue FIRST, THEN removing `agent:skip` — no tick can
  re-stamp between the steps. An entity whose ENTIRE window is pre-epoch
  has zero observations → silent (stays in the frame, never dropped).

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
| `evalWindowRuns` | `10` | Per-(entity, legType) history depth — applied AFTER the legType split: each type slice keeps its own newest N (rowless runs form their own slice). |
| `caps` | `{dev:60, review:40, rework:50}` | Requests per leg for P5/P6. |
| `stormMultiplier` | `2` | P5 single-row fire at caps × this. |
| `volumeShortRunMinutes` | `20` | Short-run proxy bound for P5. |
| `observeOnly` | `{P4a,P5,P6:true}` | Strike recorded, never filed, per predicate. |
| `excludeWorkflows` | `[token-burn.yml, ci-chaos.yml, ci-code-chaos.yml]` | Chaos/self/other-lane exclusion. |
| `workflowFile` | `ai-teammate.yml` | Scope filter: only factory legs are monitored (@fa sessions and other workflows never enter the frame). |
| `maxKeysPerTick` | `25` | Evidence-gathering cap; keys beyond it are evidence-blind — their P1/P2/P3/P5/P6 checks are skipped (P4a/P4b still run) and the verdict names them in `window.keysWithoutEvidence`. |
| `perPage` | `100` | Run-listing page size. |
| `rowWindowBeforeMinutes` | `10` | Legacy row-join window before run end (rows carrying `runId` bypass it entirely — gh-1615; widen further if consumer post steps grow longer tails). |
| `dataBranch` | `factory-data` | Branch carrying the token-row asset. |
| `tokensAsset` | `agents-tokens.json` | Row map asset (never the legacy fa-tokens asset). |
| `verdictCommentMarkers` | `['Automated PR Review Completed', 'Automated Code Review']` | The REVIEW verdict-comment bodies that count as landing evidence (both verified live machine-verdict comments). Rework legs (P3) count these ∪ the rework closing markers below. |
| `reworkVerdictCommentMarkers` | `null` (derive: review markers ∪ `['Rework Complete', 'dmtools:rework-lap']`) | The REWORK cycle-closing comment bodies (gh-1583). A non-null list REPLACES the whole rework set; `null` derives the union above. |
| `devBranchPrefix` | `ai/gh-` | Dev-branch shape: the P1 branch probe head AND the D2 family-join rule (`pr-<m>` with head `ai/gh-<n>` joins family `gh-<n>`). |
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
  "window": {"runsScanned": 40, "entitiesScanned": 12, "keysScanned": 12,
             "keysWithoutEvidence": [], "keysWithoutLifecycle": [],
             "closedEntities": ["gh-155"], "evalWindowRuns": 10,
             "graceMinutes": 15, "strikeThreshold": 2},
  "epoch": {"muted": ["gh-123"],
            "sources": {"gh-123": {"issue": 77, "closedAt": "2026-12-08T11:20:00.000Z"}}},
  "strikes": [{"key": "gh-123", "legType": "dev", "predicate": "P1",
               "streak": 2, "threshold": 2, "runs": [], "rows": [],
               "missingPostconditions": ["no PR with head ai/gh-123"]}],
  "filed": [], "duplicates": [], "suppressedCiHeal": [],
  "observed": [], "planned": []
}
```

`epoch.muted` lists the entities filing under an active closed-issue epoch
(provenance per entity: the epoch-setting closed issue number + ISO
closedAt); the console summary line carries the same counter as
`epoch-muted N` next to `closed-skipped`.

_Human doc: [`agents/docs/agents/token_burn_defender.md`](agents/docs/agents/token_burn_defender.md)_

## Attributes

| Attribute | Value |
|---|---|
| Job | `JSRunner` |
| Config | `token_burn_defender.json` |
| ContextId | `token_burn_defender` |
| outputType | `—` |
| skipAIProcessing | `false` |

## Prompt snapshot

Full prompt / instruction set: [`agents/snapshots/token_burn_defender.md`](agents/snapshots/token_burn_defender.md)

## Actions






## LLM step

- outputType: `none`
- Prompt snapshot: `agents/snapshots/token_burn_defender.md`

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
    "rowWindowBeforeMinutes": 10,
    "dataBranch": "factory-data",
    "tokensAsset": "agents-tokens.json",
    "verdictCommentMarkers": [
      "Automated PR Review Completed",
      "Automated Code Review"
    ],
    "reworkVerdictCommentMarkers": null,
    "devBranchPrefix": "ai/gh-",
    "devLandedLabel": "ai_developed",
    "labelAnchor": true,
    "titlePrefix": "[token-burn]",
    "commitsPerPage": 10
  }
  ```

---
_Generated by js/agentDocGenerator.js_