```mermaid
flowchart TD
    subgraph TDD["TDD — Test-Driven Development Workflow"]
        T0["Start with a clear understanding of the requirement"]
        T1["RED: Write the smallest failing test FIRST that exercises the expected behavior<br/>— RED = it fails exactly as the pre-recorded prediction"]
        T2["GREEN: Write minimum production code to make the test PASS<br/>— no over-engineering<br/>— simplest possible implementation"]
        T3["REFACTOR: Clean up code while keeping tests GREEN<br/>— re-run the reproducing test (plus tests you already know cover the change)"]
        T4{"More requirements to implement?"}
        T5["Repeat RED-GREEN-REFACTOR for next behavior"]
        T0 --> T1 --> T2 --> T3 --> T4
        T4 -->|Yes| T5 --> T1
        T4 -->|No| DONE([All behaviors implemented with tests])
    end

    subgraph RULES["TDD Rules"]
        R1["❌ NEVER write production code without a failing test first"]
        R2["❌ NEVER write more production code than needed to pass the test"]
        R3["✅ Tests must be fast, isolated, and deterministic"]
        R4["✅ Aim for 100% unit test coverage on new and modified code"]
        R5["✅ When behavior involves a loop/collection, add a case with 2+ items, not only a single-item happy path — a single-item test can pass while multi-item logic is still wrong"]
        R6["✅ Run the full test suite before finishing — no regressions allowed<br/>a run counts only on the final revision"]
    end

    TDD --> RULES
```

## RED quality

- Before running, record the predicted failure as a comment in the test: the behavior is absent, so the test fails at a site in the production code you are about to write (site + reason).
- RED means the test fails exactly as predicted.
- Everything else is not RED: a green test, a build error, zero tests run, an infrastructure failure, or a failure at a different site than predicted.
- Bootstrap for compiled languages: a compile or reference error naming the missing production symbol is the predicted first failure on a new site. Once the site exists, any build error (including one caused by your own test) is not RED.
- If the test fails any other way, rework the test or re-check your prediction and run again before any production code.
- Re-check only against the requirement as written. Never rewrite the prediction to match what your test happened to do.

## Full suite

- While iterating, re-run only the reproducing test plus any tests you already know cover the change. Knowing none is normal.
- Run the full test suite (the repo's configured full test run) once, before finishing. It is not part of the iteration loop.
- A run counts only on the final revision: any change after it requires a re-run.
- The run must complete and pass. Fix failures your change caused, then re-run. Report failures you did not cause.
