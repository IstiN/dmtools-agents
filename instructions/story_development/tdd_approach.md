```mermaid
flowchart TD
    subgraph TDD["TDD — Test-Driven Development Workflow"]
        T0["Start with a clear understanding of the requirement"]
        T1["RED: Write the smallest failing test FIRST that exercises the expected behavior<br/>— unit tree by default; before any production code<br/>— BEFORE running, note the failure your reading of the requirement predicts: the behavior is absent, so the test fails at a site in the production code you are about to write (site + reason) (as a comment in the test)<br/>— RED = the test fails exactly that way; any other failure is NOT RED (build error, zero tests run, infra failure, or a failure at a different site than predicted)<br/>— a compile/reference error naming the missing production symbol IS the predicted first failure for a new site; once the site exists, any build error (including one caused by your own test) is NOT RED<br/>— if it fails any other way, rework the test or re-check your prediction and run again BEFORE any production code; re-check only against the requirement as written — never rewrite the prediction to match what your test happened to do"]
        T2["GREEN: Write minimum production code to make the test PASS<br/>— no over-engineering<br/>— simplest possible implementation"]
        T3["REFACTOR: Clean up code while keeping tests GREEN<br/>— improve naming, remove duplication<br/>— apply OOP principles<br/>— after each change re-run the reproducing test (plus any tests you already know cover the changed code)"]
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
        R6["✅ Run the full test suite (the repo's configured full test run) before finishing — no regressions allowed<br/>a run counts only on the final revision: any change after it requires a re-run<br/>— the run must complete and pass: fix failures your change caused, then re-run; report failures you did not cause"]
    end

    TDD --> RULES
```
