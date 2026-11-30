# Figma canvas editing — DMTools plugin bridge action contract

Canvas nodes **cannot** be edited through the Figma REST API. dmtools exposes editing through a companion Figma development plugin connected to a local authenticated loopback bridge (`dmtools figma-plugin-bridge`, Figma desktop app must be open with the plugin panel running). This section is injected only when `figma_plugin_status` reports the plugin as connected.

> Reference: the `figma-plugin/README.md` and `figma-plugin/code.js` files in the DMTools source repository. When the contract below and the installed plugin disagree, the installed plugin wins — probe with a tiny batch first.

## CLI invocation

Pass the JSON payload either through **stdin (heredoc)** or inline with **`--data`** — both are equivalent; prefer `--data` when a CLI build does not read stdin (symptom: `expectedFileName is required` although the payload was sent):

```bash
dmtools figma_plugin_status            # { running, pluginConnected, lastPluginPoll, busy? }

# form A — heredoc on stdin
dmtools figma_get_selection <<EOF
{ "expectedFileName": "<exact open file name>" }
EOF
dmtools figma_execute_actions <<EOF
{
  "expectedFileName": "<exact open file name>",
  "actions": [ { "type": "create_node", "nodeType": "frame", "properties": { "name": "Login / Desktop" } } ]
}
EOF

# form B — inline JSON (single line; shell-quote the whole payload)
dmtools figma_get_selection --data '{"expectedFileName":"<exact open file name>"}'
dmtools figma_execute_actions --data '{"expectedFileName":"<exact open file name>","actions":[{"type":"create_node","nodeType":"frame","properties":{"name":"Login / Desktop"}}]}'
```

- `expectedFileName` must match the open Figma file name **exactly** (names are not unique — confirm the right document is open with the user / ticket first).
- `actions` is an ordered array, **1–100 entries**. Every action has a string `type`.
- A failed action **stops the batch**; earlier actions stay (no rollback). The error carries `failedIndex`. On timeout (45 s) the action may still complete — `figma_get_selection` / re-read before retrying.
- Each result echoes `{ id, name, type, x, y, width, height }` — **capture returned ids** to reference nodes in later batches.

## Action types

### Nodes (need `nodeId`)

| type | fields | notes |
|---|---|---|
| `update_node` | `properties` | see editable properties below |
| `delete_node` | — | |
| `clone_node` | `name?`, `x?`, `y?` | |
| `move_node` | `parentId?`, `index?`, `x?`, `y?` | `parentId` omitted → same parent |
| `reorder_node` | `index` | |
| `ungroup_node` | — | returns the children |
| `create_component` | — | wraps node into a COMPONENT |
| `create_instance` | `componentId`, `parentId?`, `x?`, `y?` | `nodeId` must be a COMPONENT |
| `detach_instance` | — | |
| `swap_instance` | `componentId` | `nodeId` = INSTANCE |
| `get_component_properties` / `update_component_properties` | `properties` | |
| `rename_page` / `delete_page` | `name` | `nodeId` must be a PAGE |

### Create (no `nodeId`)

| type | fields |
|---|---|
| `create_node` | `nodeType`: `frame` \| `rectangle` \| `ellipse` \| `text`; `parentId?` (default: current page); `properties?` |
| `create_page` | `name` |
| `create_section` | `name`, `parentId?`, `x?`, `y?`, `width?`, `height?` |
| `group_nodes` | `nodeIds` (≥2, same parent), `name?` |
| `create_component_set` | `nodeIds` (≥2 COMPONENT nodes) |
| `import_svg` | `svg` (string), `parentId?`, `x?`, `y?` → editable vector layers |
| `create_image` | `base64`, `name?`, `parentId?`, `x?`, `y?`, `width?`, `height?` |
| `create_variable_collection` | `name` → `{ id, defaultModeId }` |
| `create_variable` | `collectionId`, `name`, `resolvedType` (`COLOR`/`FLOAT`/`STRING`/`BOOLEAN`), `value?`, `modeId?` |
| `set_variable_value` / `delete_variable` | `variableId`, (`value`, `modeId?`) |

### Read
`get_selection` (inside `actions`) and `figma_get_selection` return the current selection.

## Editable `properties` (exact allow-list — anything else throws `Unsupported node properties`)

`name`, `x`, `y`, `width`, `height`, `rotation`, `opacity`, `visible`, `locked`, `fills`, `strokes`, `strokeWeight`, `cornerRadius`,
`layoutMode`, `primaryAxisSizingMode`, `counterAxisSizingMode`, `primaryAxisAlignItems`, `counterAxisAlignItems`, `itemSpacing`,
`paddingLeft`, `paddingRight`, `paddingTop`, `paddingBottom`, `layoutWrap`, `counterAxisSpacing`, `clipsContent`,
`layoutSizingHorizontal`, `layoutSizingVertical`, `layoutPositioning`,
`characters`, `fontName`, `fontSize`, `lineHeight`, `letterSpacing`, `textAlignHorizontal`, `textAlignVertical`, `textAutoResize`.

- Colors: six-digit hex string (`"#6750A4"`) or a Figma paint object (`{ "type": "SOLID", "color": { "r": 0.4, "g": 0.3, "b": 0.64 }, "opacity": 1 }`). `fills: []` → no fill.
- Text default font is `Inter Regular`; set `fontName` explicitly (`{ "family": "Inter", "style": "Semi Bold" }`). Fonts are loaded automatically for text edits.
- Auto Layout: `layoutMode: "VERTICAL" | "HORIZONTAL"`, `layoutSizingHorizontal: "FIXED" | "HUG" | "FILL"`, `primaryAxisAlignItems: "MIN" | "CENTER" | "MAX" | "SPACE_BETWEEN"`, `counterAxisAlignItems: "MIN" | "CENTER" | "MAX" | "BASELINE"`.
- Not supported: effects (shadows/blur), gradients via shorthand (use paint objects), constraints, reactions/prototyping. Keep the design within these primitives.

## Workflow rules for batch editing

1. **Preflight**: `figma_plugin_status` → `pluginConnected: true`. Otherwise stop and write `outputs/blocked.json` (see `instructions/common/blocked_output_contract.md`).
2. **Locate the target**: create a dedicated page/section per ticket (`create_page` named `<TICKET-KEY> — <short title>`) or reuse the existing section when the ticket already links a file. Never edit unrelated frames.
3. **Build parent-first, in batches of ≤ 30**: containers first (frames with Auto Layout), then children using returned ids as `parentId`. Keep each batch one logical screen so a `failedIndex` is cheap to recover.
4. **Verify after each screen**: `figma_get_selection`/read-back of returned geometry; then `dmtools figma_download_image_of_file` with `node-id=<frameId>` to eyeball the render and fix overflow/alignment.
5. **Idempotency**: before creating, search existing children by name — if a frame with the same name exists, `update_node` instead of duplicating.
6. Record every created frame id in `outputs/figma_design.json` (see `instructions/figma_designer/output_rules.md`).
