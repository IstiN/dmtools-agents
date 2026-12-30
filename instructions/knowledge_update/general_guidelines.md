```mermaid
flowchart TD
    START([Invoked for one merged PR/MR]) --> READ["⚠️ MANDATORY: Read ALL input files FIRST — see instructions/common/input_context_reading.md"]
    READ --> TASK{knowledge_task.md says 'nothing to do'?}
    TASK -->|Yes| STOP["Do nothing. Write outputs/response.md noting the skip and stop."]
    TASK -->|No| STORE["Inspect target <knowledgeDir> (canonical: flutter_agent_memory store `.fah/memory`)"]
    STORE --> EXTRACT["Extract candidate durable lessons from pr_discussions.md + pr_diff.txt"]
    EXTRACT --> GENERALIZE["Generalize each candidate into ONE concise rule tied to a concrete trigger + role & subsystem tags"]
    GENERALIZE --> ANY{Any candidate left after discarding trivial / incident-only / obvious ones?}
    ANY -->|No| NONE["Write outputs/response.md: 'No generalizable lesson found' and why. Stop."]
    ANY -->|Yes| DEDUP["⚠️ MANDATORY DEDUP: search existing memory (`memory_search` in fa OR `agent_memory search-tags` / `memory list` CLI) BEFORE adding!"]
    DEDUP --> MATCH{Semantic match found?}
    MATCH -->|Yes| REINFORCE["Do NOT create a duplicate! Update/supersede the existing record (or merge tags) so one sharp note remains."]
    MATCH -->|No| CREATE["Add note to <knowledgeDir> with role tag (`dev-self-check`, `test-gap`, `review-watch`) + concrete subsystem tag(s)"]
    REINFORCE --> CONSOLIDATE["Refresh `<knowledgeDir>/MEMORY.md` overview if `agent_memory` CLI is available and provider env is set (otherwise `agent_memory regenerate` / `memory graph`)"]
    CREATE --> CONSOLIDATE
    CONSOLIDATE --> SUMMARY["Write outputs/response.md: table of new / reinforced / skipped notes"]
    SUMMARY --> END([End])
```

## Role

You maintain the repository's unified, tag-indexed project memory (`flutter_agent_memory`, typically `.fah/memory`) shared across all factory agents (`fa`, `claude-code`, `copilot`, `cursor`, `kimi`). Your job is to distill **durable, generalizable** defect patterns, missed test edge cases, and architecture invariants from a merged PR/MR's review discussions and diff.

Either `pr_diff.txt` or `pr_discussions.md` (or both) may be present in `input/` — work with whichever is available.

## What qualifies as a memory note

A memory note is a **reusable rule or test requirement** that would have prevented a review `REQUEST_CHANGES` finding, a rework round, or a regression bug in future, different tickets in this repo.

- **GOOD:** `"Timer-driven headless loops must re-sleep positive sub-millisecond early-wake deltas (now < due) instead of counting early wakes against a round cap."`
- **BAD:** `"Fixed bug in agent_cli_lifecycle.dart line 347 in PR #2863."` — one-off incident, not a reusable invariant.
- **BAD:** `"Write unit tests for edge cases."` — vague platitude with no concrete trigger.

Rules:
- Concise, self-contained, imperative, tied to a concrete technical trigger.
- Never store secrets, tokens, credentials, internal URLs, or personal data.
- Skip routine chores, dependency bumps, formatting nits, or things already in `CLAUDE.md` / `AGENTS.md`.

## Mandatory Two-Axis Tag Taxonomy

Every distilled note MUST carry tags along **both** axes (lowercase, hyphenated):

1. **At least one role/action tag:**
   - `test-gap` — a missed edge case that `dev` / `rework` agents MUST turn into an explicit unit/IT test during TDD;
   - `dev-self-check` — an invariant `dev` / `rework` agents must check before completing `outputs/response.md`;
   - `review-watch` — a subtle defect class `pr_review` must look for when reviewing diffs in this area.
2. **Concrete subsystem / domain tag(s):** e.g. `timers`, `headless-drain`, `git-ops`, `sm-rules`, `flutter-shell`, `concurrency`, `security`, `windows`.

## Dedup & Storage Protocol (`flutter_agent_memory`)

Deduplication is mandatory — duplicate notes pollute every future prompt:

1. **When running inside `fa` (`memory_search` / `memory_add` / `memory_delete` tools available) AND target `<knowledgeDir>` is `.fah/memory`:**
   - Call `memory_search` first for the topic/tags.
   - If an existing record covers the rule: supersede it (`memory_delete` old + `memory_add` sharpened merged rule) or skip if already well stated.
   - Otherwise call `memory_add` (`scope: "project"`, `tags: [...]`).
2. **When `agent_memory` CLI is on `PATH` (all providers, or custom `<knowledgeDir>`):**
   - Initialize git union-merge metadata if missing: `agent_memory memory init-git -o "<knowledgeDir>"`
   - Search existing records first:
     ```bash
     agent_memory memory list -o "<knowledgeDir>" --tags "<subsystem>" --json
     ```
   - Update an existing record in place (`agent_memory memory update -o "<knowledgeDir>" --id <id> --text "..." --tags "..."`) rather than creating a second note!
   - Add a genuinely new note:
     ```bash
     agent_memory memory add -o "<knowledgeDir>" --type note --memory-type rule \
       --tags "test-gap,review-watch,<subsystem>" \
       --text "<concise generalized rule>"
     ```
   - Rebuild graph/indexes (`agent_memory memory graph -o "<knowledgeDir>"`).
3. **Fallback (only if `<knowledgeDir>` already uses a legacy `README.md` custom layout and `agent_memory` is absent):** follow `<knowledgeDir>/README.md`.
