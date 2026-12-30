# memory revisit

Runs the scheduled/on-demand curation pass (`MemoryRevisitPass` + semantic near-duplicate consolidation + codebase-drift pruning) over the unified `flutter_agent_memory` store (`.fah/memory`) and syncs updates onto the rolling memory branch.

## Parameters

Configured via `customParams` in the agent JSON or the project `.dmtools/config.js` (project values win).

- `commitMode` — `'rolling'` (default, syncs onto `memorySyncBranch` with rebase retry) or `'branch'`.
- `knowledgeDir` — directory of the `flutter_agent_memory` store (default `.fah/memory`).
- `knowledgeRepoDir` — optional separate memory repository directory checked out inside the workspace.
- `memoryEnabled` — boolean override (`true` by default).
- `memorySyncBranch` — rolling git branch name (default `ai/memory-sync`).
- `memorySyncMode` — `'piggyback'`, `'immediate'`, or `'off'`.
- `prNumber` — optional PR number tag when triggered after a specific cycle.
- `staleDays` — age in days past which rot-tagged (`solved-problem`, `obsolete`, `superseded`, `temporary`, `workaround`) records are tombstoned (default `30`).
