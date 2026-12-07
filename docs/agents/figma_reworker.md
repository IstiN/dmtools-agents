# figma reworker

Reads the review comments left in a Figma file and reworks the design in that file accordingly, then reports per-comment outcomes as a ticket comment.

When the DMTools Figma plugin bridge is connected, the agent **applies the changes directly in the open Figma file** via `figma_execute_actions` (minimal in-place edits of the nodes the comments point to). When the bridge is unavailable it describes every required change precisely in the comment and marks the manifest `mode: read-only` (each thread `proposed`).

Companion of [figma_designer](figma_designer.md): the designer creates screens from a ticket, the reworker iterates on them from reviewer feedback.

## Inputs

- Ticket description, comments, `existing_questions.json` (confirmed answers are binding and override conflicting Figma comments).
- Figma comments of the target file — fetched by `preCliJSAction` via `figma_get_file_comments` and staged as threads (root comment + replies, anchored `nodeId` and pin offset) in `input/figma_comments.json`.
- The Figma file itself — ticket link, else `figma.designFileKey`.

## Outputs

- `outputs/figma_rework.json` — compact manifest: `ticket`, `figmaFile`, `fileName`, `mode` (`bridge` | `read-only`), `comments[]` (`id`, `status`, `nodeId`, `change`), `touchedFrames[]`, `notes`.
- `outputs/response.md` — posted as a tracker comment: what was reworked, per-comment table with deep links, open questions, untouched threads.
- `outputs/blocked.json` — when the file/comments cannot be read or nothing can be applied or described.

No tracker field is written and no status transition is performed; the agent only comments. The agent cannot resolve or reply to Figma comments — reviewers resolve addressed threads, and resolved threads are skipped on the next run.

## Parameters (`customParams`)

- `figma.designFileKey` — Figma file key or URL to rework when the ticket has no Figma link. Empty → first Figma link in the ticket's `request.md` / `comments.md`.
- `figma.includeResolved` — `false` (default) skips threads already resolved in Figma.
- `figma.commentsSince` — ISO timestamp; only threads with activity at/after it are staged.
- `figma.maxThreads` — cap on staged threads, oldest first (default 50); `truncated: true` is reported to the agent.

`preCliJSAction` (`js/figmaReworkerContext.js`) stages the resolved knobs into `input/figma_reworker_params.json` and the threads into `input/figma_comments.json`. It never fails the run: on `no_file` / `fetch_failed` the agent resolves the file and fetches comments itself, or writes `blocked.json`.

## Requirements

- A dmtools build that ships `figma_get_file_comments`, and a Figma token with comment-read access.
- Canvas editing needs the plugin bridge — see [figma_designer](figma_designer.md) "Setup for canvas editing". It is loopback-only, so schedule this agent via SM `localExecution` or run it manually on a workstation.

## Conditional prompt sections

- `figmaBridge` (`js/conditions/isFigmaPluginBridgeAvailable.js`) — injects `instructions/figma_designer/figma_bridge_actions.md` only when the plugin is connected.
- `codegraph` (`js/conditions/isCodeGraphAvailable.js`) — standard optional code-graph tools.

## Dispatch

Not part of the default `sm.json` rules. Add a project rule, e.g.:

```js
{
  description: "Rework Figma design from review comments",
  jql: "project = {jiraProject} AND status = 'Design Rework'",
  configFile: "agents/figma_reworker.json",
  skipIfLabel: "sm_figma_reworker_triggered",
  addLabel: "sm_figma_reworker_triggered",
  localExecution: true,
  enabled: true
}
```
