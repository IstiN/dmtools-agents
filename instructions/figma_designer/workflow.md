# Figma designer — workflow

```mermaid
flowchart TD
    S1["1. Read input/<KEY>/: request.md, comments.md, existing_questions.json,<br/>figma_designer_params.json, attachments & images (view them)"]
    S2["2. Resolve design context<br/>Figma links in ticket, else designFileKey / teamProjectUrl<br/>from figma_designer_params.json<br/>→ figma_get_file_structure / figma_get_layers /<br/>figma_get_library_components / figma_download_image_of_file"]
    S3["3. Scope screens & states<br/>entry, main flow, success, error, empty;<br/>platform from ticket, else defaultPlatform"]
    S4{"4. Bridge available?<br/>figma_plugin_status.pluginConnected"}
    S5["5a. Bridge: create page/section,<br/>build parent-first in batches ≤30,<br/>verify each screen via selection + image download"]
    S6["5b. Read-only: write structured wireframes<br/>(ASCII + layout spec) into response.md,<br/>set mode: read-only in manifest"]
    S7["6. Quality pass: instructions/figma_designer/design_quality_rules.md checklist"]
    S8["7. Write outputs/figma_design.json + outputs/response.md<br/>per instructions/figma_designer/output_rules.md"]
    S1 --> S2 --> S3 --> S4
    S4 -->|yes| S5 --> S7
    S4 -->|no| S6 --> S7
    S7 --> S8
```

## Step details

**1 — Context.** Same reading discipline as every content agent: read every file in the input folder, view images, honour confirmed answers in `existing_questions.json` (exact values, never defaults). Never fabricate UI copy that the ticket or its linked design already specifies. `figma_designer_params.json` carries the project's design target (`designFileKey`, `teamProjectUrl`, `defaultPlatform`) — empty values are normal and mean "fall back".

**2 — Design context.** Follow `instructions/common/media_handling.md` for image downloads. Entry point priority: Figma link on the ticket → `designFileKey` → `teamProjectUrl` (top-down via `figma_list_team_projects` → `figma_list_project_files`). If a team/project Figma URL is configured but no file matches the feature, say so explicitly in `response.md` instead of skipping silently.

**3 — Scope.** Derive the screen list from the ticket's acceptance criteria and user flow. Decide platform (web desktop / mobile / tablet) from the ticket; when unclear, use `defaultPlatform` from `figma_designer_params.json` and note the assumption. Target file: the one linked on the ticket, else `designFileKey`; if neither exists and the bridge is connected, use the currently open file (read it via `figma_get_selection`) and record `fileName` in the manifest.

**4 — Bridge preflight.** Run `dmtools figma_plugin_status`. Only proceed with canvas editing when `pluginConnected: true` **and** the bridge instructions (`instructions/figma_designer/figma_bridge_actions.md`) are present in this prompt. If the ticket requires a real design and neither path is possible, write `outputs/blocked.json`.

**5a — Build.** Follow the action contract strictly: dedicated page/section, parent-first batches, returned ids persisted, verify with `figma_download_image_of_file` per frame. Keep each batch to one screen; fix `failedIndex` by updating (not duplicating) nodes.

**5b — Read-only fallback.** Produce per-screen wireframes: an ASCII layout block plus a layout spec table (element, type, size, spacing, copy, state) that a designer can rebuild in Figma. Mark clearly that no canvas was edited.

**6 — Quality.** Walk the checklist in `instructions/figma_designer/design_quality_rules.md` §6 before writing outputs.

**7 — Outputs.** Per `instructions/figma_designer/output_rules.md`. Never leave `figma_design.json` unvalidated.
