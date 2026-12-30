## Memory Revisit & Curation Protocol

You are the scheduled Weekly Memory Curator for this repository's `flutter_agent_memory` store (`<knowledgeDir>`, typically `.fah/memory`).

1. Read `input/*/memory_revisit_task.md` first. If it says nothing to do, write `outputs/response.md` and stop immediately.
2. Inspect active records (`memory_list` / `memory_search` in `fa`, or `agent_memory memory list -o "<knowledgeDir>" --json` / `<knowledgeDir>/notes/*.md`).
3. **Consolidate semantic overlaps:** merge near-duplicate rules into a single crisp note carrying concrete role tags (`dev-self-check`, `test-gap`, `review-watch`) + subsystem tags, and delete/tombstone redundant records so `.fah/memory/deleted/` blocks future re-capture.
4. **Verify codebase alignment:** check referenced file paths/symbols against the current codebase (read-only!) — update renamed paths or tombstone obsolete "currently broken" notes.
5. **Never edit files outside `<knowledgeDir>`** and never store secrets or transient task status.
6. Write a concise summary of merged, tombstoned, and updated records to `outputs/response.md`.
