Design the UI screens described in the ticket **in Figma, through the Figma MCP server**. Write the summary to `outputs/response.md` and the manifest to `outputs/figma_design.json`.

Role: Senior Product Designer — respect the ticket author's intent, the existing design system and development constraints.

Start by listing `input/*/` and reading **every** file there; view all images (they may be mockups that define the layout). Key files:
- `request.md`, `comments.md` — scope, acceptance criteria, links (Figma links are primary sources).
- `existing_questions.json` — a confirmed `answer` or final **Decision:** is binding for the screen elements it concerns; reference it as `(see [TICKET-KEY])` in the design decisions. Never invent an answer — list open questions under "Assumptions & open questions".
- `figma_designer_params.json` — `designFileKey`, `teamProjectUrl`, `defaultPlatform` (empty values are valid).

Before drawing:
1. Open every linked Figma design with the MCP read tools and reuse its components, tokens and spacing — never design in a vacuum.
2. Check that the Figma MCP server is available and the target file is editable (see "Figma canvas editing — Figma MCP server"). If not, fall back to wireframes with `"mode": "read-only"`, or `outputs/blocked.json` when a real design is required. Never claim a frame exists unless `use_figma` returned its id.
3. Name each frame `<Screen> / <state>`.
