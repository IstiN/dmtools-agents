## PR Rework — Output Rules

Rework posts **only** to the Pull Request. All output must be Markdown.

### Required files

1. `outputs/workstate.md`
   - **Mandatory on every lap** (including blocked laps) — see the workstate format spec
     included later in this prompt.
   - Provenance header `based_on: head <HEAD_SHA> base <BASE_SHA>` stamped at lap start.
   - One table row per census item (`WS-<n>`): status `done`/`tried`/`failed`/`disputed` + concrete
     evidence (commit, file:line, tests).

2. `outputs/response.md`
   - Markdown fix summary for the top-level PR comment.
   - Use `#`/`##` headings, ` ``` ` code fences, `-` bullets.
   - **On a blocked lap `BLOCKED:` stays the literal first line; on every lap the
     provenance stamp comes immediately after it** (`based_on: head <HEAD_SHA> base <BASE_SHA>`
     — same values as workstate.md). Then include a `## Workstate` section with the workstate table
     **verbatim** (same `WS-<n>` ids) — the posted comment is how the next lap receives the
     workstate without re-reading logs.
   - Reference `WS-<n>` ids instead of restating findings: `## Issues/Notes` bullets use the
     ids; `## Approach` explains the fixes behind them; `## Files Modified` and
     `## Test Coverage` list the evidence (commits, files, tests).
   - Required sections: `## Workstate`, `## Issues/Notes`, `## Approach`, `## Files Modified`, `## Test Coverage`.
   - **Owned CI violations & check classification**: when `ci_classification.json` is present, leave `"class": "infra"` checks alone (mention them in a foreign/infra section) and never reclassify an `"owned"` check as `infra` yourself. When `ci_failures.md` has a "Violations you must fix (N owned)" table, list EVERY owned violation with `fixed` (what changed) or `disputed: <reason>` (why the gate is wrong). A summary claiming the reds are "not caused by this PR" / "unrelated" / "infra" while owned violations are open is mechanically rejected — the leg fails and the no-op loop guard counts it.

3. `outputs/review_replies.json`
   - **Mandatory** when the PR has open review threads.
   - If there are no open threads, write `{ "replies": [] }`.
   - When a thread's fix is tracked by a workstate item, name it in the reply file
     (e.g. "fixed as WS-3, commit <sha>") so the thread and the workstate stay linked.
   - Format:

```json
{
  "replies": [
    {
      "inReplyToId": 1234567890,
      "threadId": "<copied verbatim from pr_discussions_raw.json>",
      "reply": "outputs/review_replies/thread_1.md"
    }
  ]
}
```

4. `outputs/review_replies/*.md`
   - One Markdown file per open PR review thread.
   - The file path is referenced from `outputs/review_replies.json` via the `reply` field.
   - Keep each reply concise and factual; reference the fix location when possible.

Rules for review replies:
- Read `input/<TICKET>/pr_discussions_raw.json` to obtain each open thread's `threadId` and `rootCommentId` (`inReplyToId`).
- Create one reply entry and one `.md` file for **every** open review thread — do not skip any unresolved conversation.
- `threadId` is required to resolve/close the conversation; `inReplyToId` is required to post the reply in the correct thread.
- ⚠️ **Copy `threadId` verbatim, character-for-character, from `pr_discussions_raw.json`.** Its format depends on which SCM the PR lives on (a GitHub GraphQL node ID, a GitLab discussion hash, an ADO thread number, etc.) and is opaque — never invent, prefix, reformat, or pattern-match it against an example. The value above is a placeholder showing *where* the field goes, not what it should look like.
- Do **not** put the reply body inline in the JSON; use the `reply` field only as a file path reference.
- ⚠️ **Common mistake**: `pr_discussions_raw.json` uses the field names `rootCommentId` and `body`. When writing `review_replies.json`, you MUST rename these to `inReplyToId` and `reply` respectively — do NOT copy the input field names as-is into the output JSON, or the reply will silently post as an untargeted top-level comment instead of a threaded reply.

### Blocked

Rework only reworks: it fixes the open review threads in code and never asks questions (questions
belong to the refinement agents). Every open thread needs a code fix in this pass. If you hit a problem
you genuinely cannot get past, change no thread state and write the reason in `outputs/response.md`
(start the file with `BLOCKED:` followed by what blocks you and what is needed). A pass with open
threads and no code change is treated as blocked: threads are not resolved and the ticket moves to
the Blocked status. Even when blocked or awaiting a human decision, ALWAYS write
`outputs/workstate.md` (with `tried`/`failed` statuses for what you attempted) and
`outputs/response.md` — on a blocked lap `BLOCKED:` is the literal FIRST line of
response.md, the `based_on` provenance stamp comes immediately after it. response.md is
posted as the PR comment; nothing in the run log reaches the human otherwise.

