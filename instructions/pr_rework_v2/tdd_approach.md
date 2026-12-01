```mermaid
flowchart TD
    subgraph TDD["TDD for PR Rework — RED-GREEN-REFACTOR"]
        T0["Start from the concrete issue: a CI failure, a review thread, or a BLOCKING/IMPORTANT finding"]
        T1["RED: Write or extend a test that REPRODUCES the reported issue<br/>— must fail before the fix<br/>— cover the exact scenario called out (including boundary/multi-item cases, not just the happy path)"]
        T2["GREEN: Make the minimum code change to turn the test PASS<br/>— do not expand scope beyond the reported issue"]
        T3["REFACTOR + verify the fix: run the affected/targeted test(s) and the project's<br/>static analyzer (e.g. dart analyze) for every fix — NOT the full suite"]
        T4{"More findings to address?"}
        T5["Repeat RED-GREEN-REFACTOR for the next finding"]
        T6["After the LAST fix: run the FULL test suite ONCE for the whole lap<br/>— launch it in the background and collect the result"]
        T0 --> T1 --> T2 --> T3 --> T4
        T4 -->|Yes| T5 --> T1
        T4 -->|No| T6 --> DONE([All findings fixed with regression tests, one full-suite verification])
    end

    subgraph RULES["PR Rework TDD Rules"]
        R1["❌ NEVER change production code in response to a review comment or CI failure without a test that first reproduces it"]
        R2["✅ If the existing tests only cover a single-item/simple case, add a test for the multi-item/edge case the finding points at — a fix without a test for that exact case is not verified"]
        R3["✅ Returned findings: your fix must differ from the previous attempt and the new/updated test must prove it"]
        R4["✅ Run the FULL test suite ONCE per lap — after ALL fixes are in (verification cadence of story_development: targeted tests + static analysis per fix, one planned full-suite run at the end). The deliberate RE-RUN required by R7 for a stale/invalidated run is not a second cadence run — it is how R4's one run actually completes"]
        R5["✅ Verification order: finalize ALL fixes BEFORE launching the full test-suite/coverage run — a run over a tree you are still editing is wasted"]
        R6["✅ Long runs (full suite, coverage) start with bash background: true and are collected via bash_job status/output between other steps — NEVER foreground sleep-polling (see prompts/bash_tools.md)"]
        R7["❌ NEVER kill a running verification because files changed after it started — let it finish, treat the result as stale, re-run deliberately"]
    end

    TDD --> RULES
```
