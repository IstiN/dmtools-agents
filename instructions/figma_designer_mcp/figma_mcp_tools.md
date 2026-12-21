# Figma canvas editing — Figma MCP server

Canvas nodes are written through the **Figma MCP server** configured in the AI CLI that runs this agent (remote `https://mcp.figma.com/mcp` or the desktop server). No local bridge or development plugin is involved. Use the MCP tools exposed to you directly — not `dmtools figma_*` commands — for **everything that touches the canvas**. The `dmtools figma_*` read tools (see `instructions/common/media_handling.md`) remain a valid fallback for read-only lookups.

> MCP clients may prefix tool names (e.g. `mcp__figma__use_figma`). Match by the suffix. If no Figma MCP tool is visible in your tool list, the server is not configured for this run — see "Preflight".

## Tools you need

| Tool | Use |
|---|---|
| `whoami` | Preflight: confirms the server is reachable and authenticated (remote server) |
| `get_metadata` | Lightweight XML outline (ids, names, types, sizes) of a file/page/frame — locate nodes, check idempotency |
| `get_design_context` | Structure, styles and tokens of an existing frame — mirror an existing design system |
| `get_variable_defs` | Variables/styles used by a node — reuse tokens instead of raw values |
| `search_design_system` | Find library components, variables and styles to reuse |
| `get_screenshot` | Render a node to verify the result visually (one node per call) |
| `use_figma` | **The write tool**: runs Figma Plugin API JavaScript to create/edit/delete/inspect content |
| `create_new_file` | Blank Figma Design file in drafts — only when no target file exists (see workflow step 3) |
| `upload_assets` | Add PNG/JPG/SVG assets — `use_figma` cannot add new images |
| `get_comments` | Read comment threads on the file (read-only context) |

Reference: <https://developers.figma.com/docs/figma-mcp-server/tools-and-prompts/>. Tool availability differs between the remote and desktop servers — rely on what is actually listed.

## Preflight

1. Confirm a Figma MCP tool is available (`whoami`, else `get_metadata` on the target file).
2. Resolve the target file key from the ticket link, else `designFileKey` (`figma_designer_params.json`). A node link `...?node-id=12-34` addresses node `12:34`.
3. Confirm edit access with a read of the target (`get_metadata`). A `403`/permission error is a blocker, not something to retry.
4. If the MCP server is unavailable or unauthenticated, or the file is not editable: write `outputs/blocked.json` + `outputs/response.md` per `instructions/common/blocked_output_contract.md`, **or** — when the ticket is still worth a spec — fall back to read-only wireframes and set `"mode": "read-only"` in the manifest. Never claim a frame was created unless `use_figma` returned its id.

## Writing with `use_figma`

`use_figma` takes the file key plus a JavaScript snippet that runs in the Figma Plugin API sandbox (the same API as `figma.createFrame()`, `figma.createText()`, `figma.loadFontAsync()`, …). Rules:

- **Return data explicitly**: end every script with a `return { ... }` of created node ids/names/sizes. Those ids are your only stable handles — persist them immediately into `outputs/figma_design.json`.
- **Load fonts before touching text**: `await figma.loadFontAsync({ family: "Inter", style: "Regular" })` for every family/style used, before setting `characters` or `fontName`.
- **Parent-first, one screen per call**: create the page/section and the screen frame (Auto Layout), then children appended to it. A failed call is **not rolled back** — keep calls small so recovery is cheap.
- **Auto Layout first**: set `layoutMode`, `itemSpacing`, `padding*`, `primaryAxisSizingMode`/`counterAxisSizingMode`, and `layoutSizingHorizontal/Vertical` on children (`FILL` / `HUG` / `FIXED`) — set `layoutSizing*` only **after** the node is appended to an Auto Layout parent.
- **Reuse before creating**: look up components/variables with `search_design_system` / `get_variable_defs`, then `importComponentByKeyAsync(key)` → `createInstance()` and bind variables (`setBoundVariableForPaint`) instead of raw hex when the file uses variables.
- **Idempotency**: before creating, find existing children by name (`page.findOne(n => n.name === "...")`) and update them instead of duplicating.
- **Colors** are `{ r, g, b }` in the 0–1 range (convert from `#RRGGBB`); paint opacity goes on the paint object.
- **Pages**: `figma.createPage()` then `await figma.setCurrentPageAsync(page)` before reading/writing its nodes.
- **Read node types carefully**: Auto Layout properties exist only on frames/components, `characters` only on text; reading the wrong property throws.
- Keep scripts self-contained and under a few hundred lines; no network, no external imports.

## Workflow rules

1. **Locate the target**: create a dedicated page named `<TICKET-KEY> — <short title>` (or reuse the existing section when the ticket already links a file). Never edit unrelated frames or pages.
2. **Build screens one call at a time** (entry, main flow, success, error, empty, loading), naming frames `<Screen> / <state>`.
3. **Verify every screen**: `get_screenshot` on the frame id → check overflow, clipped text, alignment, contrast; fix with a follow-up `use_figma` call that **updates** the node.
4. **Record** every created page/frame/component id in `outputs/figma_design.json` (see `instructions/figma_designer_mcp/output_rules.md`). Deep link: `https://www.figma.com/design/<file-key>/<file-name>?node-id=<id with : replaced by ->`.
5. Optionally call `save_file_version` after the last screen (remote server) with the ticket key as title, when the tool is available.

## Mapping from the shared design-quality rules

`instructions/figma_designer/design_quality_rules.md` was written with the bridge action vocabulary in mind. Apply its rules unchanged; translate the names: `create_instance` → `component.createInstance()`, `create_variable` / `set_variable_value` → `figma.variables` API (only when the file already uses variables), `group_nodes` → `figma.group(...)`. Ignore its §7 (bridge batch-action gotchas) — "Writing with `use_figma`" above replaces it. Unlike the bridge, `use_figma` is **not** limited to a fixed property allow-list, but keep to plain frames, text, shapes and library instances so the result stays editable.
