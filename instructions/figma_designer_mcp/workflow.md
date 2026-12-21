# Figma designer (MCP) — workflow

```mermaid
flowchart TD
    S1["1. Read input/<KEY>/: request.md, comments.md, existing_questions.json,<br/>figma_designer_params.json, attachments & images (view them)"]
    S2["2. Resolve design context<br/>Figma links in ticket, else designFileKey / teamProjectUrl<br/>from figma_designer_params.json<br/>→ get_metadata / get_design_context / get_variable_defs /<br/>search_design_system / get_screenshot"]
    S3["3. Scope screens & states<br/>entry, main flow, success, error, empty;<br/>platform from ticket, else defaultPlatform"]
    S4{"4. Figma MCP available<br/>and target file editable?"}
    S5["5a. Build with use_figma: page/section per ticket,<br/>one screen per call, ids persisted,<br/>verify each screen via get_screenshot"]
    S6["5b. Read-only: structured wireframes<br/>(ASCII + layout spec) in response.md,<br/>mode: read-only in manifest"]
    S7["6. Quality pass: instructions/figma_designer/design_quality_rules.md checklist"]
    S8["7. Write outputs/figma_design.json + outputs/response.md<br/>per instructions/figma_designer_mcp/output_rules.md"]
    S1 --> S2 --> S3 --> S4
    S4 -->|yes| S5 --> S7
    S4 -->|no| S6 --> S7
    S7 --> S8
```

## Step details

**1 — Context.** Same reading discipline as every content agent: read every file in the input folder, view images, honour confirmed answers in `existing_questions.json` (exact values, never defaults). Never fabricate UI copy that the ticket or its linked design already specifies. `figma_designer_params.json` carries the project's design target (`designFileKey`, `teamProjectUrl`, `defaultPlatform`) — empty values are normal and mean "fall back".

**2 — Design context.** Entry point priority: Figma link on the ticket → `designFileKey` → `teamProjectUrl`. Read through the Figma MCP tools (`get_metadata` → `get_design_context` / `get_variable_defs` / `search_design_system` → `get_screenshot`); the `dmtools figma_*` read commands (`figma_get_file_structure`, `figma_list_team_projects` → `figma_list_project_files`, see `instructions/common/media_handling.md`) are the fallback, and the only way to resolve a team-level URL top-down. If a team/project Figma URL is configured but no file matches the feature, say so explicitly in `response.md` instead of skipping silently.

**3 — Scope.** Derive the screen list from the ticket's acceptance criteria and user flow. Decide platform (web desktop / mobile / tablet) from the ticket; when unclear, use `defaultPlatform` from `figma_designer_params.json` and note the assumption. Target file: the one linked on the ticket, else `designFileKey`. If neither exists there is no "currently open file" with MCP — call `create_new_file` (name `<TICKET-KEY> — <short title>`) only when exactly one team/plan is available; if the tool asks which team/organization to use, or fails, write `outputs/blocked.json` (`needs`: a target file link or `designFileKey`). Record the resulting file URL in the manifest.

**4 — MCP preflight.** Follow "Preflight" in `instructions/figma_designer_mcp/figma_mcp_tools.md`. Proceed with canvas editing only when a Figma MCP tool is available and the target is editable. If the ticket requires a real design and neither path is possible, write `outputs/blocked.json`.

**5a — Build.** Follow the `use_figma` rules strictly: dedicated page/section, one screen per call, returned ids persisted, `get_screenshot` per frame. Fix failures by updating (not duplicating) nodes.

**5b — Read-only fallback.** Produce per-screen wireframes: an ASCII layout block plus a layout spec table (element, type, size, spacing, copy, state) that a designer can rebuild in Figma. Mark clearly that no canvas was edited.

**6 — Quality.** Walk the checklist in `instructions/figma_designer/design_quality_rules.md` §6 before writing outputs.

**7 — Outputs.** Per `instructions/figma_designer_mcp/output_rules.md`. Never leave `figma_design.json` unvalidated.
