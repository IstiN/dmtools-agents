## PR Rework — Workstate Format (`outputs/workstate.md`)

The workstate is the compact machine-readable carrier of **what this lap did**: one entry per
census item, with status and evidence. It replaces session history: the next lap (and any
machine reconcile step) reads the workstate instead of re-deriving what was done from
transcripts, full diffs, or CI logs. **Always write it, even when blocked** — a lap that
tried and failed must record `tried`/`failed` so the next lap does not repeat the attempt
blindly.

### Provenance header (first lines of the file)

Stamp the SHAs you observed at the START of the lap (before making changes):

```
based_on: head <HEAD_SHA> base <BASE_SHA>
```

- `head` — current tip of the PR branch (`git rev-parse HEAD` at lap start).
- `base` — the merge-base with the PR's target branch (`git merge-base HEAD <target>`);
  `<target>` is the base branch recorded in `input/TICKET/pr_info.md` (same branch the PR
  merges into — `customParams.targetRepository.baseBranch` of the runner).
- If head/base moved mid-lap, note the move at the bottom of the file — do NOT rewrite the stamp.

### Item table (markdown, one row per census item)

Number items `WS-1`, `WS-2`, … covering every census item you acted on or evaluated:
open review threads (from `pr_discussions_raw.json` `threadId`), owned CI violations
(from `ci_failures.md` / `ci_classification.json`), and merge conflicts (file per conflict).

```
| id | kind | item | status | evidence |
|----|------|------|--------|----------|
| WS-1 | thread | thread <threadId>: <short finding> | done | commit <sha> — <file>:<line>, test <test-name> |
| WS-2 | owned | <check> <rule> <path>:<line> | done | commit <sha> — dart format, verified --set-exit-if-changed |
| WS-3 | owned | <check> <rule> <path>:<line> | disputed | gate disputed: <reason — same justification as response.md> |
| WS-4 | conflict | <path> | tried | marker resolved but <reason it is still failing> |
| WS-5 | thread | thread <threadId>: <short finding> | failed | <what was attempted, exact error> |
```

### Rules

- **status** is exactly one of `done` (verified fixed — name the commit and the proof),
  `tried` (attempted, not complete — say what remains), `failed` (attempt blocked — say why),
  or `disputed` (ONLY for owned-violation rows you are disputing per the response rules —
  the evidence carries `gate disputed: <reason>` and the same justification must appear in
  `response.md`).
- **Carry-forward:** when a previous lap's workstate table exists, start from it — keep
  every previous row (ids and statuses) unchanged unless THIS lap changed the item's state;
  append new rows for newly acted census items. The latest posted table is always the
  complete ledger of all items, not just this lap's.
- **evidence** must be concrete: commit sha, file:line, test name/command result. Never write
  "fixed" without a pointer a reader can check. Thread rows must carry the real `threadId`
  in the item column (it is the machine join key to `review_replies.json`).
- Keep the finding text short (≤ one line per row); the full story belongs in `response.md`.
- `outputs/response.md` **must reference the same `WS-<n>` ids** and **must embed this table
  verbatim** under a `## Workstate` heading — the response is posted as a PR comment and is
  how the NEXT lap receives this workstate.
- When a previous lap's workstate exists in the input (PR comments), start your table from
  its item ids and update the statuses you changed; do not renumber already-published ids.
