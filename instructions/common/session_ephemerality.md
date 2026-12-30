```mermaid
flowchart LR
    ENV["⚠️ ONE-SHOT SESSION — this agent runs in an ephemeral CI runner.<br/>When your final turn ends, the process EXITS and the runner is destroyed:<br/>- timers / delayed self-reminders NEVER fire after exit — no wake-up exists<br/>- detached processes (nohup/&) are killed with the runner<br/>- nothing can be finished 'later' — there is no later"]
    ENV --> RULE["NEVER end the session with work pending.<br/>Every verification step (unit-test suite, build) MUST finish and have its exit status checked BEFORE you finish.<br/>Do NOT spawn raw detached processes (nohup / &) and exit."]
    RULE --> ARTIFACT["The ONLY completion artifact is outputs/response.md<br/>written BEFORE you exit ON THIS RUNNER. Missing response.md = the run is read as<br/>'interrupted mid-way': the ticket resets for retry and the<br/>whole leg re-runs — your work survives only if committed to the branch."]
    ARTIFACT --> RESUME["⚠️ RESUMED SESSION TRAP: outputs/* is runner-local and NEVER persisted in git or across CI runners!<br/>Even if your restored session memory says you already wrote<br/>outputs/response.md (or rca.md / scope_estimate.json) in a prior leg,<br/>this fresh runner starts with an EMPTY outputs/ directory — ALWAYS verify on disk<br/>and write outputs/response.md AGAIN before ending this session."]
```

**Why this matters:** if the agent finishes its edits, launches a command
detached (`nohup <test-command> &`), and ends its session before checking the
result and writing `outputs/response.md`, the process exits code 0 while the
runner tears down — the leg fails with an "interrupted mid-way" reset and burns
full runs on an already-completed implementation.
