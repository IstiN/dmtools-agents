```mermaid
flowchart TD
    subgraph TDD["TDD for Bug Fixes — RED-GREEN-REFACTOR"]
        T0["Start with a clear understanding of the bug from RCA"]
        T1["RED: Write the smallest test that REPRODUCES the bug<br/>— RED = it fails exactly as the pre-recorded prediction"]
        T2["GREEN: Write minimum fix to make the reproduction test PASS<br/>— simplest possible change<br/>— do not refactor unrelated code"]
        T3["REFACTOR: Clean up while keeping tests GREEN<br/>— re-run the reproducing test (plus tests you already know cover the change)"]
        T4{"More edge cases to cover?"}
        T5["Repeat RED-GREEN-REFACTOR for next edge case"]
        T0 --> T1 --> T2 --> T3 --> T4
        T4 -->|Yes| T5 --> T1
        T4 -->|No| DONE([Bug fixed with regression tests])
    end

    subgraph RULES["Bug TDD Rules"]
        R1["❌ NEVER fix code without a failing reproduction test first"]
        R2["❌ NEVER write more code than needed to fix the bug"]
        R3["✅ Returned bugs: your fix must differ from the previous attempt"]
        R4["✅ If the bug involves a loop/collection, add a reproduction case with 2+ items, not only a single-item scenario — a single-item test can pass while multi-item logic is still broken"]
        R5["✅ Run the FULL test suite before finishing — no regressions allowed<br/>a run counts only on the final revision"]
    end

    TDD --> RULES
```

## RED quality

- Before running, record the predicted failure in the RCA: the site and the reason.
- RED means the test fails exactly as predicted.
- Everything else is not RED: a green test, a build error, zero tests run, an infrastructure failure, or a failure at a different site than predicted.
- Bootstrap for compiled languages: a compile or reference error naming the missing production symbol is the predicted first failure on a new site. Once the site exists, any build error (including one caused by your own test) is not RED.
- If the test fails any other way, rework the test or re-check the RCA and run again before any production code.
- Re-check only against the reported behavior as written. Never rewrite the prediction to match what your test happened to do.

## Full suite

- While iterating, re-run only the reproducing test plus any tests you already know cover the change. Knowing none is normal.
- Run the full test suite (the repo's configured full test run) once, before finishing. It is not part of the iteration loop.
- A run counts only on the final revision: any change after it requires a re-run.
- The run must complete and pass. Fix failures your change caused, then re-run. Report failures you did not cause.
