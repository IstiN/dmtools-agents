```mermaid
flowchart TD
    subgraph TDD["TDD for PR Rework — RED-GREEN-REFACTOR"]
        T0["Start from the concrete issue: a CI failure, a review thread, or a BLOCKING/IMPORTANT finding"]
        T1["RED: Write or extend a test that REPRODUCES the reported issue<br/>— must fail before the fix<br/>— cover the exact scenario called out (including boundary/multi-item cases, not just the happy path)"]
        T2["GREEN: Make the minimum code change to turn the test PASS<br/>— do not expand scope beyond the reported issue"]
        T3["REFACTOR: Clean up while keeping tests GREEN<br/>— re-run the reproducing test (plus tests you already know cover the change)"]
        T4{"More findings to address?"}
        T5["Repeat RED-GREEN-REFACTOR for the next finding"]
        T0 --> T1 --> T2 --> T3 --> T4
        T4 -->|Yes| T5 --> T1
        T4 -->|No| DONE([All findings fixed with regression tests])
    end

    subgraph RULES["PR Rework TDD Rules"]
        R1["❌ NEVER change production code in response to a review comment or CI failure without a test that first reproduces it"]
        R2["✅ If the existing tests only cover a single-item/simple case, add a test for the multi-item/edge case the finding points at — a fix without a test for that exact case is not verified"]
        R3["✅ Returned findings: your fix must differ from the previous attempt and the new/updated test must prove it"]
        R4["✅ Run the FULL test suite before finishing — no regressions allowed<br/>a run counts only on the final revision"]
        R5["✅ Verification order: finalize ALL fixes BEFORE launching the full test-suite/coverage run — a run over a tree you are still editing is wasted"]
        R6["✅ Long runs (full suite, coverage) start with bash background: true and are collected via bash_job status/output between other steps — NEVER foreground sleep-polling (see prompts/bash_tools.md)"]
        R7["❌ NEVER kill a running verification because files changed after it started — let it finish, treat the result as stale, re-run deliberately"]
    end

    TDD --> RULES
```

## Full suite

- While iterating, re-run only the reproducing test plus any tests you already know cover the change. Knowing none is normal.
- Run the full test suite (the repo's configured full test run) once, before finishing. It is not part of the iteration loop.
- A run counts only on the final revision: any change after it requires a re-run.
- The run must complete and pass. Fix failures your change caused, then re-run. Report failures you did not cause.
