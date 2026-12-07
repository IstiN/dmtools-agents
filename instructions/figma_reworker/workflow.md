# Figma reworker — workflow

```mermaid
flowchart TD
    S1["1. Read input/<KEY>/: request.md, comments.md, existing_questions.json,<br/>figma_reworker_params.json, figma_comments.json, attachments (view images)"]
    S2{"2. figma_comments.json status == ok?"}
    S3["3a. Use staged threads"]
    S4["3b. Resolve file (ticket link → fileKey)<br/>dmtools figma_get_file_comments → group into threads"]
    S5["4. For each thread: read root + all replies,<br/>locate nodeId (+ x/y pin), render it, classify the request"]
    S6{"5. Bridge available?<br/>figma_plugin_status.pluginConnected"}
    S7["6a. Bridge: apply minimal in-place edits<br/>(update_node / create_instance / …), batches ≤30,<br/>verify each touched frame via image download"]
    S8["6b. Read-only: describe every change precisely,<br/>mode: read-only, status: proposed"]
    S9["7. Quality pass (design_quality_rules.md §6) on touched frames only"]
    S10["8. Write outputs/figma_rework.json + outputs/response.md<br/>per instructions/figma_reworker/output_rules.md"]
    S1 --> S2
    S2 -->|yes| S3 --> S5
    S2 -->|no| S4 --> S5
    S5 --> S6
    S6 -->|yes| S7 --> S9
    S6 -->|no| S8 --> S9
    S9 --> S10
```

## Step details

**1 — Context.** Read every input file and view images. Confirmed answers in `existing_questions.json` are binding. `figma_reworker_params.json` carries `fileKey` (may be empty), `includeResolved`, `commentsSince`, `maxThreads`.

**2/3 — Comments.** `figma_comments.json` is produced by the preCliJSAction from `figma_get_file_comments` (requires a dmtools build that ships that tool and a Figma token with comment-read access). `status: ok` is authoritative; `truncated: true` means more threads exist than `maxThreads` — handle the staged ones and mention the rest in `response.md`. For `no_file` / `fetch_failed`, resolve the file yourself (Figma link on the ticket → `fileKey`) and fetch with `dmtools figma_get_file_comments`; if the call is unavailable or fails, write `outputs/blocked.json` — never rework without having read the comments.

**4 — Understand each thread.** Root message + all replies in order; the last word wins (a reviewer may retract or refine). Classify each thread:
- `change` — an unambiguous visual/copy/layout/state change to apply;
- `question` — a question or discussion that needs no canvas change (answer it in `response.md`);
- `unclear` — ambiguous or contradictory → do not guess, list it under open questions.

**5/6 — Apply.** Follow `instructions/figma_reworker/rework_rules.md`. Locate the node by `nodeId` first, then confirm visually via `figma_download_image_of_file` (`node-id=<nodeId>`); the pin offset `x`/`y` (relative to the node) tells which element inside the frame the comment is about. Apply with the bridge when connected; otherwise describe the change and mark it `proposed`.

**7 — Quality.** Walk the touched frames through `instructions/figma_designer/design_quality_rules.md` §6 — a fix must not introduce contrast, touch-target or naming regressions.

**8 — Outputs.** Per `instructions/figma_reworker/output_rules.md`. Never leave `figma_rework.json` unvalidated.
