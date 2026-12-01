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
- `base` — the merge-base with the target branch (`git merge-base HEAD <target>`).
- If head/base moved mid-lap, note the move at the bottom of the file — do NOT rewrite the stamp.

### Item table (markdown, one row per census item)

Number items `WS-1`, `WS-2`, … covering every census item you acted on or evaluated:
open review threads (from `pr_discussions_raw.json` `threadId`), owned CI violations
(from `ci_failures.md` / `ci_classification.json`), and merge conflicts (file per conflict).

```
| id | item | status | evidence |
|----|------|--------|----------|
| WS-1 | thread <threadId>: <short finding> | done | commit <sha> — <file>:<line>, test <test-name> |
| WS-2 | owned <check> <rule> <path>:<line> | done | commit <sha> — dart format, verified --set-exit-if-changed |
| WS-3 | conflict <path> | tried | marker resolved but <reason it is still failing> |
| WS-4 | thread <threadId>: <short finding> | failed | <what was attempted, exact error> |
```

### Rules

- **status** is exactly one of `done` (verified fixed — name the commit and the proof),
  `tried` (attempted, not complete — say what remains), `failed` (attempt blocked — say why).
- **evidence** must be concrete: commit sha, file:line, test name/command result. Never write
  "fixed" without a pointer a reader can check.
- Keep the finding text short (≤ one line per row); the full story belongs in `response.md`.
- `outputs/response.md` **must reference the same `WS-<n>` ids** and **must embed this table
  verbatim** under a `## Workstate` heading — the response is posted as a PR comment and is
  how the NEXT lap receives this workstate.
- When a previous lap's workstate exists in the input (PR comments), start your table from
  its item ids and update the statuses you changed; do not renumber already-published ids.
