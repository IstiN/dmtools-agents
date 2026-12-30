## Knowledge Update — Output Rules

This agent does not open a product PR/MR and does not post review replies — it only updates memory records under `<knowledgeDir>` (named in `input/<TICKET>/knowledge_task.md`) and writes `outputs/response.md`.

### Constraints

- Touch **only** files under `<knowledgeDir>`. Never edit product source code, tests, workflows, or any other repository paths.
- Never store secrets, tokens, internal URLs, or personal identifiers.
- Never create duplicate notes — search existing notes first and reinforce/update in place when a rule already exists.
- Each note must be concise (1–2 sentences max) and carry at least one role tag (`test-gap`, `dev-self-check`, or `review-watch`) plus concrete subsystem tag(s).

### Required file

Write `outputs/response.md` with a concise summary:

```markdown
## Knowledge Update

| action | id | tags | rule | reason |
|---|---|---|---|---|
| new | <id> | test-gap, timers | <one-line rule> | <why> |
| reinforced | <id> | review-watch, git-ops | <one-line rule> | <why> |

(or, if nothing qualified:)
No generalizable lesson found — <short reason, e.g. "routine dependency bump, no review pushback">.
```
