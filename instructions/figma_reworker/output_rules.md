# Output rules — Figma reworker

## Files to write

```mermaid
flowchart TD
    O1["outputs/figma_rework.json — compact manifest (see schema)"]
    O2["outputs/response.md — human summary posted as a tracker comment"]
    O3["Validate: dmtools file_validate_json $(cat outputs/figma_rework.json)<br/>false → fix & rewrite"]
    O4["If blocked (no file, comments unreadable, no bridge and nothing describable):<br/>outputs/blocked.json + response.md per common/blocked_output_contract.md"]
```

### `outputs/figma_rework.json`

```json
{
  "ticket": "PROJ-123",
  "figmaFile": "https://www.figma.com/design/<file-key>/<file-name>",
  "fileName": "<exact open file name used as expectedFileName>",
  "mode": "bridge",
  "comments": [
    {
      "id": "123456",
      "status": "addressed",
      "nodeId": "12:34",
      "change": "Primary button padding 12 → 16; label 'Send' → 'Continue'"
    }
  ],
  "touchedFrames": ["12:30"],
  "notes": "Short free-text: truncated threads, conflicts, assumptions"
}
```

- `mode` is `bridge` when edits were applied with `figma_execute_actions`, `read-only` when only proposals could be produced.
- `comments[].id` is the Figma root comment id from `figma_comments.json`; `status` is one of `addressed`, `proposed`, `answered`, `needs_clarification`, `skipped` (see `rework_rules.md` §5). Every staged thread appears exactly once.
- Keep the manifest compact — long explanations go to `response.md`.
- Deep links: `https://www.figma.com/design/<file-key>/<file-name>?node-id=<nodeId with : replaced by ->`.

### `outputs/response.md`

Posted verbatim as a ticket comment. Structure:

1. **What was reworked** — one paragraph (counts: addressed / proposed / needs clarification).
2. **Comments** — table: `Comment | Author | Request | Outcome | Frame link`.
3. **Open questions** — every `needs_clarification` thread with the exact question for the reviewer.
4. **Not changed** — answered/skipped threads and threads beyond `maxThreads`, with reason.
5. **Next step for reviewers** — resolve the addressed threads in Figma (the agent cannot).

Do not include a title line like "Rework for PROJ-123"; start with the content.
