# Figma Designer Mcp

Same job as [figma designer](./figma_designer.md) — designs the UI screens and interface elements described in a ticket and publishes the result as a ticket comment with Figma deep links — but writes to the canvas through the **Figma MCP server** (`use_figma` tool, Plugin API JavaScript) instead of the local DMTools plugin bridge. No `dmtools figma-plugin-bridge`, no development plugin and no open Figma desktop app are needed, so it can run on any host where the AI CLI has the Figma MCP server configured.

## Inputs

- Ticket description, acceptance criteria, comments, `existing_questions.json` (confirmed answers are binding for copy, limits and states).
- Figma links on the ticket or in project config — read first (`get_metadata`, `get_design_context`, `get_variable_defs`, `search_design_system`) to reuse components, tokens and spacing.
- Attachments and screenshots in the input folder (mockups to follow).

## Outputs

- `outputs/figma_design.json` — compact manifest: `ticket`, `figmaFile`, `fileKey`, `fileName`, `page`, `mode` (`mcp` | `read-only`), `screens[]` (`name`, `frameId`, `width`, `height`, `state`), `components[]`, `notes`.
- `outputs/response.md` — posted as a tracker comment: what was designed, screens table with deep links, design decisions, assumptions/open questions, out of scope.
- `outputs/blocked.json` — when the MCP server is unavailable/unauthorized or no editable target file can be determined.

No tracker field is written and no status transition is performed; the agent only comments. Compose follow-ups in the project's `.dmtools/config.js` via `agentParamPatches.figma_designer_mcp` or a dedicated `postJSAction`.

## Parameters (`customParams`)

Identical to `figma_designer`:

- `figma.designFileKey` — Figma file key to target when the ticket has no Figma link. With MCP there is no "currently open file": when empty and the ticket has no link, the agent creates a new file via `create_new_file` (single-team accounts only) or writes `outputs/blocked.json`.
- `figma.teamProjectUrl` — team-level Figma URL for top-down resolution (`figma_list_team_projects` → `figma_list_project_files`, dmtools REST tools).
- `figma.defaultPlatform` — `desktop` (default) | `mobile` | `tablet`.

`preCliJSAction` (`js/figmaDesignerContext.js`, shared) stages these into `input/figma_designer_params.json`.

## Setup

1. Add the Figma MCP server to the AI CLI that `scripts/run-agent.sh` launches, e.g. remote server `https://mcp.figma.com/mcp` (OAuth, requires an account/seat with edit access to the target file). See <https://developers.figma.com/docs/figma-mcp-server/>.
2. Make sure the CLI allows the Figma MCP tools non-interactively (`use_figma`, `get_metadata`, `get_design_context`, `get_variable_defs`, `search_design_system`, `get_screenshot`, `create_new_file`).
3. Keep `FIGMA_TOKEN` configured for the dmtools REST read fallbacks. A personal access token does **not** authenticate the remote MCP server (HTTP 401) — it only needs OAuth.
4. **Copilot CLI:** OAuth tokens are bound to the session that performed `/mcp auth figma`, so a fresh headless `copilot -p` run reports `sign-in required`. Create a fixed session (`copilot --session-id=<uuid> -p "ok"`), authenticate inside it (`copilot --resume=<uuid>` → `/mcp auth figma`), then set `COPILOT_RESUME_SESSION=<uuid>` **only for the `figma_designer_mcp` invocation** — `scripts/providers/copilot.sh` then runs with `--resume <uuid>` instead of a derived per-ticket session. An explicit `--resume` argument wins; `COPILOT_SESSION_ENABLED=false` disables the pin. Verified locally with Copilot CLI 1.0.117.

   Constraints of the pin (local runs only, not for shared CI): all runs share **one conversation history**, so ticket content can carry over between runs — use a dedicated session for this agent only and never export the variable globally (e.g. not in a shared `dmtools.env` used by other agents). The pin also skips the isolated per-ticket `COPILOT_HOME`; the session then lives in the default Copilot home, which holds all MCP OAuth grants. To limit exposure, set `COPILOT_HOME` to a dedicated profile that contains only the Figma grant (the pin respects an explicitly set `COPILOT_HOME`).

## Trust boundary

The agent renders ticket text into Figma by running Figma Plugin API JavaScript (`use_figma`) with the edit rights of the OAuth account, and may create files in that account's drafts. Ticket content is attacker-influenceable, so: authenticate with a **dedicated Figma account/seat limited to the project's files**, keep dispatch rules (`jql`) restricted to trusted ticket sources, and treat the prompt-level guardrails ("never edit unrelated frames or pages") as a soft control only.

`use_figma` is a remote-server tool; the desktop server exposes only a subset (check the tools list). Prompt sections are static — there is no availability condition, the agent self-checks in its preflight.

## Dispatch

Not part of the default `sm.json` rules. Add a project rule, e.g.:

```js
{
  description: "Design UI for stories in Design status (Figma MCP)",
  jql: "project = {jiraProject} AND issuetype = Story AND status = 'Design'",
  configFile: "agents/figma_designer_mcp.json",
  skipIfLabel: "sm_figma_designer_mcp_triggered",
  addLabel: "sm_figma_designer_mcp_triggered",
  enabled: true
}
```

_Human doc: [`agents/docs/agents/figma_designer_mcp.md`](agents/docs/agents/figma_designer_mcp.md)_

## Attributes

| Attribute | Value |
|---|---|
| Job | `Teammate` |
| Config | `figma_designer_mcp.json` |
| ContextId | `figma_designer_mcp` |
| outputType | `none` |
| skipAIProcessing | `true` |

## Prompt snapshot

Full prompt / instruction set: [`agents/snapshots/figma_designer_mcp.md`](agents/snapshots/figma_designer_mcp.md)

## Actions

### preJSAction: `requireTicket.js`

_Require Ticket Pre-Action_

- Source: `agents/js/requireTicket.js`
- No detected file I/O or side effects.

### preCliJSAction: `figmaDesignerContext.js`

_figma_designer — preCliJSAction: stage the Figma launch knobs into the input folder._

- Source: `agents/js/figmaDesignerContext.js`
- Parameters (customParams):
  - `figma`




## LLM step

- outputType: `none`
- Prompt snapshot: `agents/snapshots/figma_designer_mcp.md`

## Custom params

- `figma`:

  ```json
  {
    "designFileKey": "",
    "teamProjectUrl": "",
    "defaultPlatform": "desktop"
  }
  ```

---
_Generated by js/agentDocGenerator.js_