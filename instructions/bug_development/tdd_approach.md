```mermaid
flowchart TD
    subgraph TDD["TDD for Bug Fixes — RED-GREEN-REFACTOR"]
        T0["Start with a clear understanding of the bug from RCA"]
        T1["RED: Write the smallest test that REPRODUCES the bug<br/>— must describe the exact failure scenario<br/>— BEFORE running, note the failure the RCA predicts (site + reason) (record it in the RCA)<br/>— RED = the test fails exactly that way; any other failure is NOT RED (build error, zero tests run, infra failure, or a failure at a different site than predicted)<br/>— a compile/reference error naming the missing production symbol IS the predicted first failure for a new site; once the site exists, any build error (including one caused by your own test) is NOT RED<br/>— if it fails any other way, rework the test or re-check the RCA and run again BEFORE any production code; re-check only against the reported behavior as written — never rewrite the prediction to match what your test happened to do"]
        T2["GREEN: Write minimum fix to make the reproduction test PASS<br/>— simplest possible change<br/>— do not refactor unrelated code"]
        T3["REFACTOR: Clean up while keeping tests GREEN<br/>— improve naming, remove duplication<br/>— after each change re-run the reproducing test (plus any tests you already know cover the changed code)"]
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
        R5["✅ Run the FULL test suite (the repo's configured full test run) before finishing — no regressions allowed<br/>— a run counts only on the final revision: any change after it requires a re-run<br/>— the run must complete and pass: fix failures your change caused, then re-run; report failures you did not cause"]
    end

    TDD --> RULES
```
