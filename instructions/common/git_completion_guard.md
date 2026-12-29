# Git Completion & Closing-Keyword Guard

- **Completion guard**: Before writing `outputs/response.md`, run `BASE_BR="$(git symbolic-ref -q --short refs/remotes/origin/HEAD 2>/dev/null | cut -d/ -f2)"; [ -n "$BASE_BR" ] || BASE_BR=main; git -c fetch.recurseSubmodules=no fetch --no-tags origin "+refs/heads/${BASE_BR}:refs/remotes/origin/${BASE_BR}" && git log "origin/${BASE_BR}..HEAD" --oneline`. An empty result means your commits did not land — re-do or resume the work before declaring completion.
- **No closing keywords in commits or PR bodies**: Do NOT include `Fixes #...`, `Closes #...`, or `Resolves #...` against tracker tickets unless explicitly instructed; ticket lifecycle transitions are managed by the post-action workflow.
