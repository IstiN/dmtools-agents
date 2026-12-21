# Output rules — Figma designer

## Files to write

```mermaid
flowchart TD
    O1["outputs/figma_design.json — compact manifest (see schema)"]
    O2["outputs/response.md — human summary posted as a tracker comment"]
    O3["Validate: dmtools file_validate_json $(cat outputs/figma_design.json)<br/>false → fix & rewrite"]
    O4["If blocked (no bridge / Figma MCP server, no target file, no ticket UI scope):<br/>outputs/blocked.json + response.md per common/blocked_output_contract.md"]
```

### `outputs/figma_design.json`

```json
{
  "ticket": "PROJ-123",
  "figmaFile": "https://www.figma.com/design/<file-key>/<file-name>",
  "fileKey": "<file-key>",
  "fileName": "<exact open file name used as expectedFileName; the file name when mode is mcp>",
  "page": { "id": "0:1", "name": "PROJ-123 — Feature" },
  "mode": "bridge",
  "screens": [
    { "name": "Login / Default", "frameId": "12:34", "width": 1440, "height": 900, "state": "default" }
  ],
  "components": [{ "name": "Btn/Primary", "nodeId": "5:6" }],
  "notes": "Short free-text: assumptions, open questions, what is intentionally out of scope"
}
```

- `mode` is `bridge` when screens were created with `figma_execute_actions`, `mcp` when they were created with the Figma MCP `use_figma` tool, `read-only` when only analysis/ASCII-wireframes could be produced (bridge / MCP unavailable).
- Keep the manifest compact — long explanations go to `response.md`, never into JSON.
- Deep links: `https://www.figma.com/design/<file-key>/<file-name>?node-id=<frameId with : replaced by ->`.

### `outputs/response.md`

Posted verbatim as a ticket comment. Markdown (or tracker markup when the `cliPromptsByTracker` section says so). Structure:

1. **What was designed** — one paragraph.
2. **Screens** — table: `Screen | State | Frame link | Size`.
3. **Design decisions** — bullets tied to ticket requirements / answers in `existing_questions.json`.
4. **Assumptions & open questions** — explicit; never silently skip an ambiguous requirement.
5. **Out of scope** — explicitly listed.

Do not include a title line like "Design for PROJ-123"; start with the content.
