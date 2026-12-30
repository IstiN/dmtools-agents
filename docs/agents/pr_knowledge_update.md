# pr knowledge update

Distills durable defect patterns, test gaps, and architecture invariants from a merged PR into the unified `flutter_agent_memory` store (`.fah/memory` by default) and syncs the update onto the rolling memory branch (`ai/memory-sync` or dedicated lesson branch).

## Parameters

Configured via `customParams` in the agent JSON or the project `.dmtools/config.js` (project values win).

- `commitMode` — `'rolling'` (pushes onto `memorySyncBranch` with fetch+rebase retry, zero open PRs) or `'branch'` (pushes `knowledge/<slug>-review-lessons`).
- `diffText` — precomputed diff text override (instead of fetching the PR diff).
- `discussionsMarkdown` — precomputed review-discussions markdown override.
- `knowledgeDir` — directory of the memory store being updated (e.g. `.fah/memory`).
- `knowledgeRepoDir` — optional separate memory-hosting repository directory checked out inside the workspace (`git -C <knowledgeRepoDir>`).
- `memoryEnabled` — boolean override enabling/disabling memory sync (`true` by default when `config.memory.enabled` is set).
- `memorySyncBranch` — rolling git branch receiving memory updates (default `ai/memory-sync`).
- `memorySyncMode` — `'piggyback'` (merges into `main` right after a product PR merges or when 0 product PRs are open), `'immediate'`, or `'off'`.
- `prNumber` — PR/MR number whose outcome is distilled into the memory store.
- `prTitle` — title of the PR being distilled.
- `prUrl` — URL of the PR being distilled.
- `ticket` — ticket key override for the knowledge update.
