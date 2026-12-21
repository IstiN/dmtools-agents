# Figma designer (MCP) — workflow

1. **Read the ticket context** in `input/<KEY>/` and `input/figma_designer_params.json` (images included). Confirmed answers in `existing_questions.json` are binding. `designFileKey` / `teamProjectUrl` / `defaultPlatform` may be empty — that means "fall back".
2. **Find the design target**: Figma link in the ticket → `designFileKey` → `teamProjectUrl` (resolve top-down with the dmtools `figma_list_team_projects` → `figma_list_project_files` read commands). Say explicitly in `response.md` when a team URL matches no file for this feature. With MCP there is no "currently open file": if no target exists, `create_new_file` named `<TICKET-KEY> — <short title>` is allowed only when exactly one team/plan is available; otherwise write `outputs/blocked.json` asking for a file link or `designFileKey`.
3. **Read the existing design system** with the MCP read tools (`get_metadata`, `get_design_context`, `get_variable_defs`, `search_design_system`, `get_screenshot`); the dmtools `figma_*` commands are the read-only fallback.
4. **Scope the screens** from the acceptance criteria (entry, main flow, success, error, empty, loading). Platform: ticket → `defaultPlatform`; note the assumption.
5. **Preflight and build** exactly as described in `instructions/figma_designer_mcp/figma_mcp_tools.md`: one `use_figma` call per screen, ids persisted, `get_screenshot` after each screen. If MCP is unavailable or the file is not editable, switch to read-only wireframes (ASCII + layout-spec table, `mode: read-only`) or `blocked.json`.
6. **Quality pass**: the checklist in `instructions/figma_designer/design_quality_rules.md` §6.
7. **Write the outputs** per `instructions/figma_designer/output_rules.md` and validate `figma_design.json`.
