```mermaid
flowchart LR
    ENV["⚠️ ONE-SHOT SESSION — this agent runs in an ephemeral CI runner.<br/>When your final turn ends, the process EXITS and the runner is destroyed:<br/>- schedule_message / self-reminders NEVER fire after exit — no wake-up exists<br/>- detached processes (nohup/&) are killed with the runner<br/>- nothing can be finished 'later' — there is no later"]
    ENV --> RULE["NEVER end the session with work pending.<br/>A long job (full test suite, build) must be concluded INSIDE the session:<br/>start it with bash background:true, finish any remaining local edits/files,<br/>and when ONLY the background job remains, END YOUR TURN immediately —<br/>the headless background-job drain keeps the session alive at ZERO token cost<br/>and wakes you on completion! NEVER poll bash_job status/output or tail logs in a tight loop.<br/>Do NOT arm schedule_message and exit; do NOT raw nohup-and-exit."]
    RULE --> ARTIFACT["The ONLY completion artifact is outputs/response.md<br/>written BEFORE you exit ON THIS RUNNER. Missing response.md = the run is read as<br/>'interrupted mid-way': the ticket resets for retry and the<br/>whole leg re-runs — your work survives only if committed to the branch."]
    ARTIFACT --> RESUME["⚠️ RESUMED SESSION TRAP: outputs/* is runner-local and NEVER persisted in git or fa-sess/*!<br/>Even if your restored working_set / conversation memory says you already wrote<br/>outputs/response.md (or rca.md / scope_estimate.json) in a prior leg,<br/>this fresh runner starts with an EMPTY outputs/ directory — ALWAYS verify on disk<br/>and write outputs/response.md AGAIN before ending this session."]
```

**Why this matters:** if the agent finishes its edits, launches the full test
suite detached (`nohup <test-command> &`), arms a `schedule_message` wake-up
for later, and ends its turn, the process exits code 0, the timer never fires,
and `outputs/response.md` is never written — the leg fails with an
"interrupted mid-way" reset and burns full runs on an already-completed
implementation.
