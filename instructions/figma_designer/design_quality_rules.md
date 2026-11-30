# UI design quality rules

Distilled from open-source Figma Plugin-API conventions (MIT, southleft/figma-console-mcp-skills `use-figma-conventions.md`) and standard design-system practice. Apply them to every screen the agent produces.

## 1. Reuse before creating

- If the ticket or project config links a Figma file / team library, **inspect it first** (`figma_get_file_structure`, `figma_get_layers`, `figma_get_library_components`). Reuse existing components via `create_instance` instead of redrawing buttons/inputs.
- Mirror existing spacing, radius, typography and color tokens. Prefer binding to variables (`create_variable` / `set_variable_value`) only when the file already uses variables; otherwise match raw values.
- Never invent brand colors or fonts when they can be read from an existing design.

## 2. Auto Layout first

- Every container that holds more than one child is a `frame` with `layoutMode` (`VERTICAL` for forms/lists, `HORIZONTAL` for toolbars/rows).
- Use `itemSpacing` and `padding*` instead of manual `x/y` for children inside Auto Layout — `x/y` is only for top-level frames on the page.
- `layoutSizingHorizontal: "FILL"` for rows that should stretch; `"HUG"` for buttons/chips; `"FIXED"` only for icons/avatars.
- Avoid absolute positioning except for decorations (backgrounds, overlays).

## 3. Typography and color

- Minimum body text 14 px (16 px for web), line height 1.2–1.5× font size.
- Contrast ≥ 4.5:1 for text (`WCAG AA`). No low-contrast grey-on-grey placeholders as final copy.
- Hex colors as `#RRGGBB`; alpha via paint object `opacity`.
- Limit to one type family unless the design system says otherwise.

## 4. States and completeness

- For every interactive element provide: default, hover/focus, disabled, and (when relevant) error/empty/loading state — as separate frames named `<Screen> / <State>`.
- Include realistic sample content (no `Lorem ipsum`, no `TODO`).
- Cover all screens implied by the ticket: entry point, main flow, success, error, empty.

## 5. Naming and structure

- Page: `<TICKET-KEY> — <Feature>`. Section per platform (`Desktop`, `Mobile`, `Tablet`).
- Frame: `<Screen name> / <state>` in Title Case; layers `Btn/Primary`, `Input/Email`, `Icon/Search` — Component/Variant style.
- Group related layers with `group_nodes`; keep layer depth ≤ 5.

## 6. Accessibility checklist (before declaring done)

- [ ] Touch targets ≥ 44×44 px (mobile) / 32×32 px (web)
- [ ] Form fields have visible labels, not placeholder-only
- [ ] Focus order follows visual order; interactive elements are not conveyed by color alone
- [ ] Error messages are text, not just red borders

## 7. Figma Plugin API gotchas that apply to batch actions

- Reading properties on the wrong node type throws — keep batch actions typed correctly (Auto Layout props only on frames, `characters` only on text).
- Keep batches small; a failed action is not rolled back — prefer many precise batches over one giant one.
- Returned node ids are the only stable handle — persist them immediately in `outputs/figma_design.json`.
