---
name: figma-designer
description: >
  Design Figma screens and UI elements from a ticket description and write them
  into Figma through the DMTools plugin bridge (figma_execute_actions,
  figma_get_selection, figma_plugin_status) or, when the bridge is down,
  produce layout-spec wireframes. Use when asked to run, configure or extend
  the figma_designer agent, author Figma batch actions, or set up the
  DMTools Figma development plugin bridge.
---

# Figma designer (dmtools agents)

Agent config: `figma_designer.json` (contextId `figma_designer`). Companion docs:
`docs/agents/figma_designer.md`, `instructions/figma_designer/*.md`.

## When to use

- Generate screens/UI elements for a ticket (`PROJ-123`) into a Figma file.
- Author or debug `figma_execute_actions` batches (frames, Auto Layout, text, components, variables).
- Decide between canvas editing (bridge connected) and read-only wireframes.

## Workflow

1. **Read context** — ticket description, AC, comments, `existing_questions.json`; view attachments/mockups.
2. **Read design system first** — any Figma link on the ticket or in project config: `figma_get_file_structure` → `figma_get_layers` → `figma_get_library_components`. Reuse components via `create_instance`.
3. **Preflight the bridge** — `dmtools figma_plugin_status`; require `pluginConnected: true`. Otherwise fall back to wireframes (`mode: read-only`).
4. **Build parent-first** — `create_page` named `<TICKET> — <Feature>`; containers (Auto Layout frames) first, then children by returned `parentId`; batches ≤ 30 actions; one screen per batch.
5. **Verify** — `figma_get_selection`, then `figma_download_image_of_file` with `node-id=<frameId>`; fix with `update_node`.
6. **Report** — `outputs/figma_design.json` (compact manifest) + `outputs/response.md` (comment with deep links).

## Action contract (canvas-editing bridge)

```json
{
  "expectedFileName": "<exact open file name>",
  "actions": [
    { "type": "create_node", "nodeType": "frame",
      "properties": { "name": "Login / Default", "width": 1440, "height": 900,
                      "layoutMode": "VERTICAL", "paddingTop": 32, "itemSpacing": 16,
                      "fills": "#FFFFFF", "cornerRadius": 12 } },
    { "type": "create_node", "nodeType": "text", "parentId": "<id from result 0>",
      "properties": { "name": "Title", "characters": "Sign in",
                      "fontName": { "family": "Inter", "style": "Semi Bold" }, "fontSize": 24,
                      "textAutoResize": "WIDTH_AND_HEIGHT" } }
  ]
}
```

- Actions are ordered, 1–100 per call; a failure stops the batch at `failedIndex` and is **not rolled back**.
- Editable properties are an allow-list (see `instructions/figma_designer/figma_bridge_actions.md`); unknown keys throw.
- Colors as `#RRGGBB` or paint objects; text needs `fontName` (fonts are auto-loaded); no effects/gradients/prototyping.
- `expectedFileName` must match the open file exactly; file names are not unique — confirm the document.

## Design conventions (MIT, southleft/figma-console-mcp-skills)

- Auto Layout on every multi-child container; `itemSpacing`/`padding*` over manual `x/y`.
- Contrast ≥ 4.5:1; body ≥ 14 px (16 web); visible labels; touch targets ≥ 44/32 px.
- Frames `<Screen> / <state>`; layers `Btn/Primary`, `Input/Email`.
- Cover default/hover/disabled/error/empty states with realistic copy.
- Plugin API: property getters throw on the wrong node type — keep Auto Layout props on frames, `characters` on text only.

## Bridge setup (designer workstation, not CI)

```sh
openssl rand -hex 32                      # → FIGMA_PLUGIN_BRIDGE_TOKEN in dmtools.env
dmtools figma-plugin-bridge               # loopback 127.0.0.1:39518
# Figma desktop → Plugins → Development → Import plugin from manifest → figma-plugin/manifest.json
# Run "DMTools Figma Bridge", paste token, Connect, keep panel open
dmtools figma_plugin_status
```

## Unit tests

```sh
dmtools run js/unit-tests/run_isFigmaPluginBridgeAvailable.json
```
