```mermaid
flowchart TD
    subgraph RULES["Rules"]
        R1["Follow ALL instructions from request.md strictly"]
        R2["Description files follow tracker-specific formatting"]
        R3["Description files NEVER contain a title line"]
        R4["summary → subtask title automatically"]
        R5["Title: field value → summary in JSON, NOT description .md"]
        R6[".md starts directly with body content"]
        R7[".md ends with a Recommended Answer: one committed choice + one-sentence reason"]
    end

    subgraph EXAMPLES["Correct vs Wrong"]
        E1["CORRECT: starts with h2. Background"]
        E2["WRONG: starts with Title: [Q] ..."]
    end

    subgraph CHECKS["Additional Checks"]
        C1["Navigation & discoverability:<br/>How user reaches feature?<br/>Clear path from entry point?"]
        C2["UI styles & visual accessibility:<br/>Avoid low-contrast combinations<br/>Ask for colour palette / design tokens<br/>Suggest WCAG AA 4.5:1 contrast"]
    end

    subgraph OUTPUT["Write outputs"]
        O1["outputs/questions/question-1.md, question-2.md, ..."]
        O2["outputs/questions.json — plain JSON array [ ... ]"]
        O2B["Every question .md has a Recommended Answer, else the job fails"]
        O3["No questions → write []"]
        O3 --> O4["⚠️ MANDATORY when writing []: also write outputs/response.md<br/>explaining WHY no questions were needed — what was<br/>investigated and what confirmed the story is fully clear"]
        O4 --> O5["If the feature is already implemented in code and evolved beyond<br/>original ticket/comment text, include a 'Spec vs. Implementation Drift'<br/>section in outputs/response.md noting each difference for BA/QA"]
    end

    subgraph FORMAT["JSON Format"]
        F1["CORRECT: [ {summary, priority, description} ]"]
        F2["WRONG: { questions: [ ... ] } — never wrap in object"]
    end

    RULES --> EXAMPLES
    RULES --> CHECKS
    CHECKS --> OUTPUT
    OUTPUT --> FORMAT
```
