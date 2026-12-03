# Figma Designer

Designs the UI screens and interface elements described in a ticket (story, task, bug with a UI aspect) and publishes the result as a ticket comment with Figma deep links.

When the DMTools Figma plugin bridge is connected, the agent **creates the screens directly in the open Figma file** via `figma_execute_actions` (Figma REST cannot edit canvas nodes, so DMTools routes edits through a development plugin + authenticated loopback bridge). When the bridge is unavailable the agent falls back to detailed ASCII/layout-spec wireframes in the comment and marks the manifest `mode: read-only`.

## Inputs

- Ticket description, acceptance criteria, comments, `existing_questions.json` (confirmed answers are binding for copy, limits and states).
- Figma links on the ticket or in project config — read first (`figma_get_file_structure`, `figma_get_layers`, `figma_get_library_components`) to reuse components, tokens and spacing.
- Attachments and screenshots in the input folder (mockups to follow).

## Outputs

- `outputs/figma_design.json` — compact manifest: `ticket`, `figmaFile`, `fileName`, `page`, `mode` (`bridge` | `read-only`), `screens[]` (`name`, `frameId`, `width`, `height`, `state`), `components[]`, `notes`.
- `outputs/response.md` — posted as a tracker comment: what was designed, screens table with deep links, design decisions, assumptions/open questions, out of scope.
- `outputs/blocked.json` — when neither canvas editing nor a readable design context is available.

No tracker field is written and no status transition is performed; the agent only comments. Compose follow-up transitions (e.g. assign for review) in the project's `.dmtools/config.js` via `agentParamPatches.figma_designer` or a dedicated `postJSAction` if a project needs them.

## Parameters (`customParams`)

- `figma.designFileKey` — Figma file key to target when the ticket has no Figma link. Empty → use the ticket link, else the currently open file in the bridge.
- `figma.teamProjectUrl` — team-level Figma URL for top-down resolution (`figma_list_team_projects` → `figma_list_project_files`) when only a team link is known.
- `figma.defaultPlatform` — `desktop` (default) | `mobile` | `tablet` — used when the ticket does not state a platform.

`preCliJSAction` (`js/figmaDesignerContext.js`) stages these into `input/figma_designer_params.json`, which the prompt and workflow read by name — `customParams` are a JS-runtime surface and never reach the CLI prompt on their own.

## Conditional prompt sections

- `figmaBridge` (`js/conditions/isFigmaPluginBridgeAvailable.js`) — injects `instructions/figma_designer/figma_bridge_actions.md` only when `dmtools figma_plugin_status` reports the plugin connected, so runs without the bridge never attempt canvas edits.
- `codegraph` (`js/conditions/isCodeGraphAvailable.js`) — standard optional code-graph tools.

## Setup for canvas editing

1. Generate a token (`openssl rand -hex 32`) and set `FIGMA_PLUGIN_BRIDGE_TOKEN` in `dmtools.env` (never commit it).
2. Run `dmtools figma-plugin-bridge` on the designer's workstation.
3. Import the `figma-plugin/manifest.json` from the DMTools source checkout as a development plugin in Figma desktop, open the target file, run **DMTools Figma Bridge**, paste the token, **Connect**, keep the panel open.
4. `dmtools figma_plugin_status` → `pluginConnected: true`.

The bridge is loopback-only and requires the plugin panel open — canvas editing is **not** available in headless CI; schedule `figma_designer.json` via SM `localExecution` or run it manually on a workstation.

## Dispatch

Not part of the default `sm.json` rules. Add a project rule, e.g.:

```js
{
  description: "Design UI for stories in Design status",
  jql: "project = {jiraProject} AND issuetype = Story AND status = 'Design'",
  configFile: "agents/figma_designer.json",
  skipIfLabel: "sm_figma_designer_triggered",
  addLabel: "sm_figma_designer_triggered",
  localExecution: true,
  enabled: true
}
```

_Human doc: [`agents/docs/agents/figma_designer.md`](agents/docs/agents/figma_designer.md)_

## Attributes

| Attribute | Value |
|---|---|
| Job | `Teammate` |
| Config | `figma_designer.json` |
| ContextId | `figma_designer` |
| outputType | `none` |
| skipAIProcessing | `true` |

## Prompt snapshot

Full prompt / instruction set: [`agents/snapshots/figma_designer.md`](agents/snapshots/figma_designer.md)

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
- Prompt snapshot: `agents/snapshots/figma_designer.md`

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