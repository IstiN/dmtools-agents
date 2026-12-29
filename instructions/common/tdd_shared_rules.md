# TDD shared rules — RED quality and full-suite discipline

These rules apply to every leg that follows the TDD loop (bug fixes, story
development, PR rework). Each leg's `tdd_approach.md` carries that leg's flow
diagram and leg-specific rules; this file carries the shared discipline, and
it is included in the leg's prompt list right after `tdd_approach.md`.

## RED quality

- Before running, record the predicted failure — in the RCA, or as a comment in the test: the site and the reason.
- RED means the test fails exactly as predicted.
- Everything else is not RED: a green test, a build error, zero tests run, an infrastructure failure, or a failure at a different site than predicted.
- Bootstrap for compiled languages: a compile or reference error naming the missing production symbol is the predicted first failure on a new site. Once the site exists, any build error (including one caused by your own test) is not RED.
- If the test fails any other way, rework the test or re-check the RCA and run again before any production code.
- Re-check only against the reported behavior (or requirement) as written. Never rewrite the prediction to match what your test happened to do.

## Full suite

- While iterating, re-run only the reproducing test plus any tests you already know cover the change. Knowing none is normal.
- Run the repo's configured unit-test command (check `AGENTS.md` / `CLAUDE.md` — e.g. exclude slow/credentialed `integration` tests when CI shards run unit tests separately) once, before finishing. It is not part of the iteration loop.
- A run counts only on the final revision: any change after it requires a re-run.
- When running a long suite via `bash background: true`, NEVER pipe its stdout through `| tail -N` (which buffers all output until exit so progress looks frozen) and NEVER poll `bash_job` in a loop — redirect to a log file if needed and end your turn so the headless drain wakes you on completion.
- The run must complete and pass. Fix failures your change caused, then re-run. Report failures you did not cause.
