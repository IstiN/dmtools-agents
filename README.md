# Agents — Developer Documentation

[![Quality](https://github.com/IstiN/dmtools-agents/actions/workflows/quality.yml/badge.svg)](https://github.com/IstiN/dmtools-agents/actions/workflows/quality.yml)
[![CRAP max](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FIstiN%2Fdmtools-agents%2Fbadges%2Fcrap-max.json)](https://github.com/IstiN/dmtools-agents/blob/main/.github/workflows/quality.yml)
[![CRAP over threshold](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FIstiN%2Fdmtools-agents%2Fbadges%2Fcrap-over.json)](https://github.com/IstiN/dmtools-agents/blob/main/.github/workflows/quality.yml)
[![coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FIstiN%2Fdmtools-agents%2Fbadges%2Fcoverage.json)](https://github.com/IstiN/dmtools-agents/blob/main/.github/workflows/quality.yml)
[![Agent Docs](https://github.com/IstiN/dmtools-agents/actions/workflows/agent-docs.yml/badge.svg)](https://github.com/IstiN/dmtools-agents/actions/workflows/agent-docs.yml)
[![md similarity](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FIstiN%2Fdmtools-agents%2Fbadges%2Fmd-similarity.json)](https://github.com/IstiN/dmtools-agents/blob/main/crap4dart.yaml)
[![duplication](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FIstiN%2Fdmtools-agents%2Fbadges%2Fduplication.json)](https://github.com/IstiN/dmtools-agents/blob/main/.github/workflows/quality.yml)

This directory contains the configuration and JavaScript logic for the **AI-powered Scrum Master (SM) agent system**. The SM agent orchestrates a fully automated software delivery pipeline: it continuously monitors Jira, triggers specialized AI agents for each workflow stage, and manages the complete lifecycle of Stories, Bugs, and Test Cases from Backlog to Done.

---

## Table of Contents

1. [Overview](#overview)
2. [Architecture](#architecture)
3. [Pipeline Diagrams](#pipeline-diagrams)
   - [Story Pipeline](#story-pipeline)
   - [Bug Pipeline](#bug-pipeline)
   - [Test Case Pipeline](#test-case-pipeline)
4. [Full System Overview](#full-system-overview)
5. [SM Rules](#sm-rules)
6. [Agent Configs](#agent-configs)
7. [Key JS Scripts](#key-js-scripts)
8. [Label Lifecycle](#label-lifecycle)
9. [Execution Flow](#execution-flow)

---

## Overview

The SM agent system automates the Agile delivery workflow by:

- Running on a **20-minute schedule** via GitHub Actions (`sm.yml`)
- Scanning Jira using per-rule JQL queries defined in `sm.json`
- Dispatching the appropriate agent config (via `ai-teammate.yml` workflow dispatch) or running logic locally for fast/safe operations
- Using **label-based locking** to prevent duplicate processing of the same ticket
- Supporting three agent types: **Teammate** (CLI agent + prompt), **TestCasesGenerator** (DMTools job), and **JSRunner** (pure JS, no AI)

The system covers the full lifecycle: backlog refinement, acceptance criteria generation, solution design, development, PR review, test case generation, test automation, and bug management.

---

## Architecture

### SM Agent Loop

The SM agent (`smAgent.js`) is the central orchestrator. Every 20 minutes:

1. Reads all rules from `sm.json`
2. For each enabled rule, runs the JQL query against Jira
3. For each matching ticket, checks `skipIfLabel` — skips the ticket if the label is already present (lock is held)
4. Adds `addLabel` to the ticket (acquires lock)
5. Either dispatches a GitHub Actions `workflow_dispatch` to `ai-teammate.yml` (with `config_file` and `concurrency_key` inputs), executes the JS logic locally (`localExecution: true`), **or** runs the full teammate pipeline synchronously on the local machine (`localTeammate: true`)

### Execution Modes

| Mode | When Used | Behavior |
|------|-----------|----------|
| **Dispatch** (default) | Complex AI tasks (development, review, test gen) | Triggers `ai-teammate.yml` workflow on GitHub Actions; runs asynchronously |
| **localExecution: true** | Fast/safe operations (merge checks, status checks) | Runs the postJS directly inside the SM process; synchronous; no AI CLI, no checkout |
| **localTeammate: true** | Running the SM/AI Teammate pipeline on a local machine instead of GitHub Actions (e.g. no self-hosted runner available, or for fast local iteration) | Runs `scripts/run-teammate-local.sh`, which calls the same `dmtools run <config_file>` entrypoint `ai-teammate.yml` uses — full checkout/branch-switch, AI CLI, PR/Jira actions — but in the calling process. Because it blocks until the script exits, tickets are always processed **one at a time**, regardless of `maxTriggeredWorkflows` (see [Local Execution Flow](#local-teammate-execution-flow-localteammate-true)) |

### Agent Types

| Type | Description |
|------|-------------|
| **Teammate** | Runs a CLI agent (Cursor / GitHub Copilot / Codemie) with a markdown prompt file. `skipAI: true` means AI is driven by the CLI tool, not DMTools AI directly. |
| **TestCasesGenerator** | A specialized DMTools job that reads a Jira story/bug and generates structured Test Case tickets (issue type: Test Case) in Jira. |
| **JSRunner** | Executes a pure JavaScript file (`jsPath`) with no AI involvement. Used for orchestration (`smAgent.js`) and reporting (`workflowFailureReporter.js`). |

### Concurrency and Locking

- **`skipIfLabel`** — SM checks for this label before processing. If present, the ticket is skipped (another run already claimed it).
- **`addLabel`** — SM adds this label immediately before dispatching, serving as a distributed lock.
- The agent's **postJS** calls `releaseLock()` to remove the label once processing is complete.
- The `wip` label (or `<contextId>_wip`) can be manually applied to any ticket to **pause** SM processing for that ticket indefinitely.

---

## Pipeline Diagrams

### Story Pipeline

```mermaid
flowchart TD
    classDef humanInput fill:#fef3c7,stroke:#f59e0b,color:#92400e,font-weight:bold
    classDef action fill:#f0f9ff,stroke:#0ea5e9,color:#0c4a6e
    classDef status fill:#f0fdf4,stroke:#16a34a,color:#14532d

    s_bl([Backlog]):::status
    act_q["story_questions.json · dispatch<br/>📋 creates Question subtask tickets with label q<br/>🏷️➕ sm_story_questions_triggered · 🏷️➖ after"]:::action
    s_bl --> act_q

    act_po["po_refinement.json · dispatch<br/>🤖 AI PO reads question subtask + parent story<br/>📝 writes answer to outputs/response.md<br/>✅ closes subtask · 🏷️➖ q"]:::action
    act_q --> act_po

    act_ba["story_ba_check.json · localExecution<br/>✅ verifies all subtask tickets = Done"]:::action
    act_po --> act_ba

    s_ba([BA Analysis]):::status
    act_ba --> s_ba

    act_ac["story_acceptance_criteria.json · dispatch<br/>📥 reads Q+A subtasks via fetchQuestionsToInput<br/>📝 writes Acceptance Criteria to Story custom field<br/>🏷️➕ sm_story_acceptance_criteria_triggered · 🏷️➖ after"]:::action
    s_ba --> act_ac

    s_sa([Solution Architecture]):::status
    act_ac --> s_sa

    act_sol["story_solution.json · dispatch<br/>📐 writes Solution Design + Mermaid diagrams to Story field<br/>🏷️➕ sm_story_solution_triggered · 🏷️➖ after"]:::action
    s_sa --> act_sol

    s_rfd([Ready For Development]):::status
    act_sol --> s_rfd

    act_dev["story_development.json · dispatch<br/>💻 writes feature code · creates branch · commits<br/>🔀 opens GitHub PR · ticket → In Review<br/>🏷️➕ sm_story_development_triggered · 🏷️➖ after"]:::action
    s_rfd --> act_dev

    s_inr(["In Review · GitHub PR open"]):::status
    act_dev --> s_inr

    act_rev["pr_review.json · dispatch · skipIfLabel: pr_approved<br/>💬 posts inline review comments on existing PR<br/>🏷️➕ sm_story_review_triggered · 🏷️➖ after"]:::action
    s_inr --> act_rev

    dec_rev{Verdict?}
    act_rev --> dec_rev

    s_rwk([In Rework]):::status
    dec_rev -->|"❌ changes needed"| s_rwk

    act_rwk["pr_rework.json · dispatch<br/>📝 pushes fixup commits to existing PR<br/>addresses review threads<br/>🏷️➕ sm_story_rework_triggered · 🏷️➖ after"]:::action
    s_rwk --> act_rwk
    act_rwk --> s_inr

    act_approve["✅ approved<br/>🏷️➕ pr_approved"]:::action
    dec_rev -->|"✅ approved"| act_approve

    s_app(["In Review + pr_approved"]):::status
    act_approve --> s_app

    act_merge["retry_merge.json · localExecution<br/>🔀 squash-merges existing PR<br/>🏷️➖ pr_approved"]:::action
    s_app --> act_merge

    s_mrg([Merged]):::status
    act_merge --> s_mrg

    act_tc["test_cases_generator.json · dispatch<br/>📋 creates Test Case tickets (issue type: Test Case) linked to Story<br/>Story → In Testing<br/>🏷️➕ sm_test_cases_triggered · 🏷️➖ after"]:::action
    s_mrg --> act_tc

    s_int([In Testing]):::status
    act_tc --> s_int

    act_done["story_done_check.json · localExecution<br/>✅ checks all linked Test Case tickets = Passed"]:::action
    s_int --> act_done

    s_don([Done ✅]):::status
    act_done --> s_don

    s_blocked([Blocked ⛔]):::status
    s_blocked -.->|"👤 human unblocks"| s_bl
```

```mermaid
flowchart TD
    classDef humanInput fill:#fef3c7,stroke:#f59e0b,color:#92400e,font-weight:bold
    classDef action fill:#f0f9ff,stroke:#0ea5e9,color:#0c4a6e
    classDef status fill:#f0fdf4,stroke:#16a34a,color:#14532d

    h_create["Bug Ticket Origin<br/>created manually · via intake agent<br/>or auto-created by bug_creation from Failed TC"]:::action
    s_rfd([Ready For Development]):::status
    h_create --> s_rfd

    act_dev["bug_development.json · dispatch<br/>💻 writes bug fix · creates branch · commits<br/>🔀 opens GitHub PR · ticket → In Review<br/>🏷️➕ sm_bug_development_triggered · 🏷️➖ after"]:::action
    s_rfd --> act_dev

    s_inr(["In Review · GitHub PR open"]):::status
    act_dev --> s_inr

    act_rev["pr_review.json · dispatch · skipIfLabel: pr_approved<br/>💬 posts inline review comments on existing PR<br/>🏷️➕ sm_story_review_triggered · 🏷️➖ after"]:::action
    s_inr --> act_rev

    dec_rev{Verdict?}
    act_rev --> dec_rev

    s_rwk([In Rework]):::status
    dec_rev -->|"❌ changes needed"| s_rwk

    act_rwk["pr_rework.json · dispatch<br/>📝 pushes fixup commits to existing PR<br/>🏷️➕ sm_story_rework_triggered · 🏷️➖ after"]:::action
    s_rwk --> act_rwk
    act_rwk --> s_inr

    act_approve["✅ approved · 🏷️➕ pr_approved"]:::action
    dec_rev -->|"✅ approved"| act_approve

    s_app(["In Review + pr_approved"]):::status
    act_approve --> s_app

    act_merge["retry_merge.json · localExecution<br/>🔀 squash-merges existing PR · 🏷️➖ pr_approved"]:::action
    s_app --> act_merge

    s_mrg([Merged]):::status
    act_merge --> s_mrg

    act_merged["bug_merged.json · localExecution<br/>🤖 Gemini writes RCA + Solution to Bug custom fields<br/>🏷️➕ sm_bug_merged_triggered · 🏷️➖ after"]:::action
    s_mrg --> act_merged

    s_rft([Ready For Testing]):::status
    act_merged --> s_rft

    act_btcg["bug_test_cases_generator.json · dispatch<br/>📋 creates Test Case tickets (issue type: Test Case) linked to Bug<br/>Bug → Done<br/>🏷️➕ sm_bug_test_cases_triggered · 🏷️➖ after"]:::action
    s_rft --> act_btcg

    s_don([Done ✅]):::status
    act_btcg --> s_don

    b_blocked([Blocked ⛔]):::status
    b_blocked -.->|"👤 human unblocks"| b_rfd
```

### Test Case Pipeline

```mermaid
flowchart TD
    classDef humanInput fill:#fef3c7,stroke:#f59e0b,color:#92400e,font-weight:bold
    classDef action fill:#f0f9ff,stroke:#0ea5e9,color:#0c4a6e
    classDef status fill:#f0fdf4,stroke:#16a34a,color:#14532d

    s_bl([Backlog]):::status

    act_auto["test_case_automation.json · dispatch<br/>💻 writes automated test code · creates branch<br/>🔀 opens GitHub PR · ticket → In Development<br/>🏷️➕ sm_test_automation_triggered · 🏷️➖ after"]:::action
    s_bl --> act_auto

    s_dev(["In Development · GitHub PR open"]):::status
    act_auto --> s_dev

    act_rev["pr_test_automation_review.json · dispatch · skipIfLabel: pr_approved<br/>💬 posts inline review comments on existing PR<br/>🏷️➕ sm_test_review_triggered · 🏷️➖ after"]:::action
    s_dev --> act_rev

    dec_rev{Review Result?}
    act_rev --> dec_rev

    s_rwk([In Rework]):::status
    dec_rev -->|"🔄 Needs Rework"| s_rwk

    act_rwk["pr_test_automation_rework.json · dispatch<br/>📝 pushes fixup commits to existing PR<br/>🏷️➕ sm_test_rework_triggered · 🏷️➖ after"]:::action
    s_rwk --> act_rwk
    act_rwk --> s_dev

    act_pass["✅ Passed · 🏷️➕ pr_approved<br/>retry_merge_test · localExecution<br/>🔀 squash-merges existing PR · 🏷️➖ pr_approved"]:::action
    dec_rev -->|"✅ Passed"| act_pass
    s_pas([Passed ✅]):::status
    act_pass --> s_pas

    act_fail["❌ Failed · 🏷️➕ pr_approved<br/>retry_merge_test · localExecution<br/>🔀 squash-merges existing PR · 🏷️➖ pr_approved"]:::action
    dec_rev -->|"❌ Failed"| act_fail
    s_fai([Failed ❌]):::status
    act_fail --> s_fai

    act_bug["bug_creation.json · dispatch<br/>🤖 AI decides: create / link existing / tests_pass<br/>🏷️➕ sm_bug_creation_triggered · 🏷️➖ after"]:::action
    s_fai --> act_bug

    dec_bug{Decision?}
    act_bug --> dec_bug

    s_btf([Bug To Fix]):::status
    dec_bug -->|"create or link Bug ticket"| s_btf
    dec_bug -->|"tests_pass → TC → Passed"| s_pas

    s_blocked([Blocked ⛔]):::status
    h_none["👤 Human reviews Blocked tickets<br/>investigates · fixes · unblocks"]:::humanInput
    dec_bug -->|"none — TC → Blocked"| s_blocked
    s_blocked --> h_none

    act_btf["bug_to_fix_check.json · localExecution<br/>✅ checks all linked Bug tickets = Done<br/>🏷️➕ sm_bug_to_fix_check_triggered · 🏷️➖ after"]:::action
    s_btf --> act_btf

    dec_done{All Bugs Done?}
    act_btf --> dec_done
    dec_done -->|"Yes — TC → Backlog"| s_bl
    dec_done -->|"No — wait"| s_btf
```

### Story Test Automation Bug-Fix Loop

End-to-end flow when a Story reaches `In Testing`, some linked Test Cases fail, bugs are created and fixed, and the Story is re-tested. This diagram complements the [Story Pipeline](#story-pipeline) and [Test Case Pipeline](#test-case-pipeline) diagrams above.

```mermaid
flowchart TD
    classDef humanInput fill:#fef3c7,stroke:#f59e0b,color:#92400e,font-weight:bold
    classDef action fill:#f0f9ff,stroke:#0ea5e9,color:#0c4a6e
    classDef status fill:#f0fdf4,stroke:#16a34a,color:#14532d

    s_int([Story: In Testing]):::status

    act_done["story_done_check.json · localExecution<br/>✅ all linked TCs Passed?<br/>🐛 pending bugs → Story → Bug To Fix<br/>🔄 bugs Done → Story → Ready For Testing"]:::action
    s_int --> act_done

    s_don([Story: Done ✅]):::status
    act_done -->|"Yes — all Passed"| s_don

    s_btf([Story: Bug To Fix]):::status
    act_done -->|"No — pending bugs"| s_btf

    act_bulk["bulk_bugs_creation.json · dispatch<br/>🤖 creates / links Bug tickets from Failed TCs<br/>🔗 links each Bug to its TC and to the parent Story<br/>TC → Bug To Fix · 🏷️➕ sm_bug_creation_triggered"]:::action
    s_int -.->|"Failed TCs (no bugs yet)"| act_bulk
    act_bulk --> s_btf

    tc_btf([TC: Bug To Fix]):::status
    act_bulk --> tc_btf

    act_btf_tc["bug_to_fix_check.json · localExecution<br/>✅ all linked Bugs Done? → TC → Backlog"]:::action
    tc_btf --> act_btf_tc

    tc_back([TC: Backlog]):::status
    act_btf_tc -->|"Yes"| tc_back
    act_btf_tc -->|"No — wait"| tc_btf

    b_rfd([Bug: Ready For Development]):::status
    s_btf -.->|"Bug ticket ready"| b_rfd

    act_bug_dev["bug_development.json · dispatch<br/>💻 writes fix · opens GitHub PR"]:::action
    b_rfd --> act_bug_dev

    b_inr([Bug: In Review]):::status
    act_bug_dev --> b_inr

    act_bug_review["pr_review.json · dispatch<br/>✅ approved · 🏷️➕ pr_approved"]:::action
    b_inr --> act_bug_review

    b_app([Bug: In Review + pr_approved]):::status
    act_bug_review --> b_app

    act_bug_merge["retry_merge.json · localExecution<br/>🔀 squash-merge · 🏷️➖ pr_approved"]:::action
    b_app --> act_bug_merge

    b_mrg([Bug: Merged]):::status
    act_bug_merge --> b_mrg

    act_bug_merged["bug_merged.json · localExecution<br/>Bug → Ready For Testing"]:::action
    b_mrg --> act_bug_merged

    b_rft([Bug: Ready For Testing]):::status
    act_bug_merged --> b_rft

    act_bug_test["bug_test_automation.json · dispatch<br/>🔄 runs linked TCs against the fix"]:::action
    b_rft --> act_bug_test

    b_don([Bug: Done ✅]):::status
    act_bug_test -->|"all linked TCs Passed"| b_don

    act_btf_story["bug_to_fix_check.json · localExecution<br/>✅ all Bugs linked to Story = Done?"]:::action
    s_btf --> act_btf_story

    s_rft([Story: Ready For Testing]):::status
    act_btf_story -->|"Yes"| s_rft
    act_btf_story -->|"No — wait"| s_btf

    act_retest["story_test_automation.json · dispatch<br/>🔄 re-runs all linked TCs<br/>no code changes → TCs finalized to Passed/Failed immediately"]:::action
    s_rft --> act_retest
    act_retest --> s_int

    h_review["👤 Human reviews Blocked / unclear tickets"]:::humanInput
    s_btf -.->|"unclear / blocked"| h_review
```

---

## Full System Overview

Cross-pipeline view: how intake creates tickets, how stories/bugs/TCs relate to each other, how the SM label locking system works, and how questions, test cases, and bugs flow between pipelines. Each pipeline's PR lifecycle is shown inline — **the GitHub PR is opened once** (by `story_development` / `bug_development` / `test_case_automation`) and the same PR is then reviewed, reworked, and finally squash-merged.

```mermaid
flowchart TB
    classDef humanInput fill:#fef3c7,stroke:#f59e0b,color:#92400e,font-weight:bold
    classDef action fill:#f0f9ff,stroke:#0ea5e9,color:#0c4a6e
    classDef status fill:#f0fdf4,stroke:#16a34a,color:#14532d

    %% ─── INTAKE ──────────────────────────────────────────────────────────
    subgraph INTAKE["📥 Intake — intake.json (manual or auto trigger)"]
        direction TB
        act_intake_trig["Triggered manually or automatically<br/>📥 reads input/request.md + existing_epics.json<br/>🤖 decomposes into structured tickets<br/>📋 writes outputs/stories.json"]:::action
        dec_intake{Type?}
        act_intake_trig --> dec_intake
        in_feat["Creates Epics + Stories<br/>📎 links to source ticket<br/>source → In Progress"]:::action
        in_bug_out["Creates Bug ticket<br/>→ Ready For Dev<br/>📎 links to source ticket"]:::action
        dec_intake -->|"new feature"| in_feat
        dec_intake -->|"bug report"| in_bug_out
    end

    %% ─── STORY PIPELINE ──────────────────────────────────────────────────
    subgraph STORY["📖 Story Pipeline"]
        direction TB
        s_bl([Backlog]):::status
        s_por["po_refinement.json · AI PO<br/>🤖 reads questions · writes answers<br/>on subtask tickets · closes subtasks"]:::action
        s_ba([BA Analysis]):::status
        s_sa([Solution Architecture]):::status
        s_rfd([Ready For Dev]):::status
        s_inr(["In Review · GitHub PR open"]):::status
        s_rwk([In Rework]):::status
        s_mrg([Merged]):::status
        s_int([In Testing]):::status
        s_don([Done ✅]):::status
        s_blocked([Blocked ⛔]):::status

        s_bl -->|"story_questions<br/>📋 Q subtasks + label q"| s_por
        s_por -->|"story_ba_check<br/>✅ all subtasks Done?"| s_ba
        s_ba -->|"story_acceptance_criteria<br/>📝 AC to Story field"| s_sa
        s_sa -->|"story_solution<br/>📐 Solution Design + diagrams"| s_rfd
        s_rfd -->|"story_development<br/>💻 code · 🔀 opens GitHub PR"| s_inr
        s_inr -->|"pr_review · 💬 existing PR<br/>✅ pr_approved"| s_mrg
        s_inr -->|"❌"| s_rwk
        s_rwk -->|"pr_rework · 📝 existing PR"| s_inr
        s_mrg -->|"test_cases_generator<br/>📋 Test Case tickets · Story→InTesting"| s_int
        s_int -->|"story_done_check<br/>✅ all TCs Passed?"| s_don
    end

    %% ─── BUG PIPELINE ────────────────────────────────────────────────────
    subgraph BUG["🐛 Bug Pipeline"]
        direction TB
        b_bl([Backlog]):::status
        b_rfd([Ready For Dev]):::status
        b_inr(["In Review · GitHub PR open"]):::status
        b_rwk([In Rework]):::status
        b_mrg([Merged]):::status
        b_rft([Ready For Testing]):::status
        b_don([Done ✅]):::status
        b_blocked([Blocked ⛔]):::status

        b_bl --> b_rfd
        b_rfd -->|"bug_development<br/>💻 fix · 🔀 opens GitHub PR"| b_inr
        b_inr -->|"pr_review · 💬 existing PR<br/>✅ pr_approved"| b_mrg
        b_inr -->|"❌"| b_rwk
        b_rwk -->|"pr_rework · 📝 existing PR"| b_inr
        b_mrg -->|"bug_merged<br/>🤖 Gemini: RCA + Solution to fields"| b_rft
        b_rft -->|"bug_test_cases_generator<br/>📋 Test Case tickets · Bug→Done"| b_don
    end

    %% ─── TEST CASE PIPELINE ──────────────────────────────────────────────
    subgraph TC["🧪 Test Case Pipeline"]
        direction TB
        tc_bl([Backlog]):::status
        tc_dev(["In Development · GitHub PR open"]):::status
        tc_inr([In Review]):::status
        tc_rwk([In Rework]):::status
        tc_pas([Passed ✅]):::status
        tc_fai([Failed ❌]):::status
        tc_btf([Bug To Fix]):::status
        tc_blocked([Blocked ⛔]):::status

        tc_bl -->|"test_case_automation<br/>💻 test code · 🔀 opens GitHub PR"| tc_dev
        tc_dev -->|"pr_test_automation_review<br/>💬 existing PR"| tc_inr
        tc_inr -->|"🔄 rework"| tc_rwk
        tc_rwk -->|"pr_test_automation_rework<br/>📝 existing PR"| tc_dev
        tc_inr -->|"✅ Passed + 🔀 merge"| tc_pas
        tc_inr -->|"❌ Failed + 🔀 merge"| tc_fai
        tc_fai -->|"bug_creation<br/>🤖 create / link"| tc_btf
        tc_fai -->|"bug_creation<br/>none — unclear"| tc_blocked
        tc_btf -->|"bug_to_fix_check<br/>✅ all Bugs Done?"| tc_bl
    end

    %% ─── QUESTIONS & ANSWERS ─────────────────────────────────────────────
    subgraph QA["❓ Questions & Answers"]
        direction LR
        qa_q["story_questions<br/>📋 Subtask tickets + label q"]:::action
        qa_d["po_refinement.json · AI PO<br/>🤖 reads question subtask + parent story<br/>💬 writes answer · closes subtask · 🏷️➖ q"]:::action
        qa_q --> qa_d
    end

    %% ─── SM LABEL LOCKING ────────────────────────────────────────────────
    subgraph LBL["🏷️ SM Label Locking"]
        direction LR
        lbl_a["SM adds sm_xxx_triggered<br/>BEFORE dispatch<br/>skipIfLabel = duplicate guard"]:::action
        lbl_b["postJS releaseLock()<br/>removes sm_xxx_triggered<br/>AFTER completion"]:::action
        lbl_wip["wip label<br/>pauses SM processing for this ticket"]:::action
        lbl_a --> lbl_b
    end

    %% ─── HUMAN TOUCHPOINT ────────────────────────────────────────────────
    subgraph HUMAN["👤 Human Touchpoint"]
        direction LR
        h_blocked["👤 Human reviews Blocked tickets<br/>only place where manual intervention<br/>is expected in the pipeline"]:::humanInput
    end

    %% ─── CROSS-PIPELINE CONNECTIONS ──────────────────────────────────────
    in_feat -->|"Epics + Stories"| s_bl
    in_bug_out -->|"Bug ticket"| b_rfd

    s_bl -->|"story_questions · 🏷️➕ sm_story_questions_triggered"| QA
    QA -->|"po_refinement answers done"| s_por

    s_mrg -->|"test_cases_generator<br/>📋 Test Case tickets linked to Story"| tc_bl
    b_rft -->|"bug_test_cases_generator<br/>📋 Test Case tickets linked to Bug"| tc_bl

    tc_fai -->|"bug_creation<br/>🐛 Bug ticket linked to TC"| b_bl
    b_don -->|"bug_to_fix_check<br/>TC → Backlog"| tc_bl

    tc_blocked -->|"needs investigation"| h_blocked
    s_blocked -->|"needs investigation"| h_blocked
    b_blocked -->|"needs investigation"| h_blocked
```

---

## SM Rules

All rules are defined in `sm.json`. The SM agent evaluates them in order on every cycle.

| # | Description | JQL Condition | Config File | Mode | Enabled |
|---|-------------|--------------|-------------|------|---------|
| 1 | PO Review Stories with all subtasks Done → BA Analysis | Story status = `PO Review` | `story_ba_check.json` | localExecution | ✅ |
| 2 | BA Analysis Stories → generate Acceptance Criteria | Story status = `BA Analysis` | `story_acceptance_criteria.json` | dispatch | ✅ |
| 3 | Solution Architecture Stories → generate Solution Design | Story status = `Solution Architecture` | `story_solution.json` | dispatch | ✅ |
| 4 | Subtasks with `q` label → trigger PO refinement | Subtask labels = `q`, status ≠ `Done` | `po_refinement.json` | dispatch | ✅ |
| 5 | Backlog Stories → ask clarification questions | Story status = `Backlog` | `story_questions.json` | dispatch | ✅ |
| 6 | Ready For Development Stories → trigger story_development | Story status = `Ready For Development` | `story_development.json` | dispatch | ✅ |
| 7 | Ready For Development Bugs → trigger bug_development | Bug status = `Ready For Development` | `bug_development.json` | dispatch | ✅ |
| 8 | In Review Stories & Bugs (no `pr_approved`) → trigger pr_review | Story\|Bug status = `In Review` AND labels NOT IN `pr_approved` | `pr_review.json` | dispatch | ✅ |
| 9 | In Review Stories & Bugs (`pr_approved`) → retry merge | Story\|Bug status = `In Review` AND labels = `pr_approved` | `retry_merge.json` | localExecution | ✅ |
| 10 | In Review Test Cases (`pr_approved`) → retry merge | Test Case status = `In Review-Passed\|Failed` AND labels = `pr_approved` | `retry_merge_test.json` | localExecution | ✅ |
| 11 | In Rework Stories & Bugs → trigger pr_rework | Story\|Bug status = `In Rework` | `pr_rework.json` | dispatch | ✅ |
| 12 | Merged Stories → Ready For Testing + generate test cases | Story status = `Merged` | `test_cases_generator.json` | dispatch | ✅ |
| 13 | Merged Bugs → Ready For Testing | Bug status = `Merged` | `bug_merged.json` | localExecution (limit 1) | ✅ |
| 14 | Ready For Testing Bugs → generate test cases | Bug status = `Ready For Testing` | `bug_test_cases_generator.json` | dispatch | ✅ |
| 15 | In Testing Stories → check all TCs passed → Done | Story status = `In Testing` | `story_done_check.json` | localExecution | ✅ |
| 16 | In Testing Bugs → check all TCs passed → Done | Bug status = `In Testing` | `bug_done_check.json` | localExecution | ❌ disabled |
| 17 | Backlog Test Cases → In Development + automate | Test Case status = `Backlog` | `test_case_automation.json` | dispatch | ✅ |
| 18 | In Review Test Cases (no `pr_approved`) → trigger pr_test_automation_review | Test Case status = `In Review-Passed\|Failed` AND labels NOT IN `pr_approved` | `pr_test_automation_review.json` | dispatch | ✅ |
| 19 | In Rework Test Cases → trigger pr_test_automation_rework | Test Case status = `In Rework` | `pr_test_automation_rework.json` | dispatch | ✅ |
| 20 | Failed Test Cases → create or link bug | Test Case status = `Failed` | `bug_creation.json` | dispatch (limit 1) | ✅ |
| 21 | Bug To Fix Test Cases → all linked Bugs Done → move to Backlog | Test Case status = `Bug To Fix` | `bug_to_fix_check.json` | localExecution | ✅ |

---

## Agent Configs

All config files live in the `agents/js/` directory and are consumed by the `ai-teammate.yml` GitHub Actions workflow.

| Config File | Agent Type | Purpose | CLI Prompt | preJS | postJS |
|-------------|-----------|---------|------------|-------|--------|
| `bug_creation.json` | Teammate (skipAI) | Analyze a failed test case and decide whether to create a new bug, link an existing one, or mark tests as passing | `bug_creation_prompt.md` | `checkWipLabel.js` | `postBugCreation.js` |
| `bug_development.json` | Teammate (skipAI) | Implement a bug fix on a feature branch and open a PR | `bug_development_prompt.md` | `checkWipLabel.js` | `developBugAndCreatePR.js` |
| `bug_done_check.json` | Teammate (skipAI) | Check whether all test cases for a Bug in In Testing have passed, then transition to Done | — | — | `checkBugTestsPassed.js` |
| `bug_merged.json` | Teammate (skipAI) | Handle a Bug that has been merged — transition to Ready For Testing and populate RCA/Solution via Gemini | — | — | `notifyBugMerged.js` |
| `bug_test_cases_generator.json` | TestCasesGenerator | Generate structured Jira test cases from a Bug description after it moves to Ready For Testing | — | `moveToReadyForTesting.js` | `moveToDone.js` |
| `bug_to_fix_check.json` | Teammate (skipAI) | Check if all bugs linked to a "Bug To Fix" Test Case are Done; if so, move TC back to Backlog | — | — | `checkBugToFixReady.js` |
| `po_refinement.json` | Teammate (skipAI) | Answer open questions (label `q`) on subtasks by running a PO refinement AI pass | `po_refinement_prompt.md` | — | `closeQuestionTicket.js` |
| `pr_review.json` | Teammate (skipAI) | Review an open PR, post inline comments, and either approve (add `pr_approved`) or move to In Rework | `pr_review_prompt.md` | `checkWipLabel.js` | `postPRReviewComments.js` |
| `pr_rework.json` | Teammate (skipAI) | Apply the reviewer's feedback to the branch and push updated commits | `pr_rework_prompt.md` | `checkWipLabel.js` | `pushReworkChanges.js` |
| `pr_test_automation_review.json` | Teammate (skipAI) | Review a test automation PR, post comments, and approve or move to In Rework | `pr_test_automation_review_prompt.md` | `checkWipLabel.js` | `postTestReviewComments.js` |
| `pr_test_automation_rework.json` | Teammate (skipAI) | Apply reviewer feedback to a test automation branch and push updated commits | `pr_test_automation_rework_prompt.md` | `checkWipLabel.js` | `postTestReworkResults.js` |
| `retry_merge.json` | Teammate (skipAI) | Attempt to squash-merge an approved Story/Bug PR and transition ticket to Merged | — | — | `retryMergePR.js` |
| `retry_merge_test.json` | Teammate (skipAI) | Attempt to squash-merge an approved Test Case PR and transition ticket to Passed or Failed | — | — | `retryMergePR.js` |
| `sm.json` | JSRunner | SM orchestrator — runs smAgent.js every 20 min via schedule; no AI involved | — | — | `smAgent.js` (jsPath) |
| `story_acceptance_criteria.json` | Teammate (skipAI) | Generate an enhanced story-ready Acceptance Criteria field for a story in BA Analysis and move to Solution Architecture | `acceptance_criteria_prompt.md` | `fetchQuestionsToInput.js` | `assignForSolutionArchitecture.js` |
| `story_acceptance_criterias.json` | Teammate (skipAI) | Compatibility alias for older workflows; prefer `story_acceptance_criteria.json` | `acceptance_criteria_prompt.md` | `fetchQuestionsToInput.js` | `assignForSolutionArchitecture.js` |
| `story_ba_check.json` | Teammate (skipAI) | Verify all subtasks of a PO Review story are Done before advancing to BA Analysis | — | — | `checkSubtasksDoneForBA.js` |
| `story_development.json` | Teammate (skipAI) | Implement a story on a feature branch following the solution design and open a PR | `story_development_prompt.md` | `checkWipLabel.js` | `developTicketAndCreatePR.js` |
| `story_done_check.json` | Teammate (skipAI) | Check whether all test cases for a Story in In Testing have passed, then transition to Done | — | — | `checkStoryTestsPassed.js` |
| `story_questions.json` | Teammate (skipAI) | Generate clarification question subtasks for a Backlog story and assign it for PO Review | `questions_prompt.md` | `fetchQuestionsToInput.js` | `createQuestionsAndAssignForReview.js` |
| `story_solution.json` | Teammate (skipAI) | Write a solution design document and architecture diagrams for a story in Solution Architecture | `story_solution_prompt.md` | `checkWipLabel.js` | `writeSolutionAndDiagrams.js` |
| `test_case_automation.json` | Teammate (skipAI) | Write automated test code for a Backlog Test Case and push to a branch for review | `test_case_automation_prompt.md` | `checkWipLabel.js` | `postTestAutomationResults.js` |
| `test_cases_generator.json` | TestCasesGenerator | Generate structured Jira test cases from a merged Story and move ticket to In Testing | — | `moveToReadyForTesting.js` | `moveToInTesting.js` |
| `workflow_failure_reporter.json` | JSRunner | Monitor GitHub Actions workflow runs and create/update Jira bugs for CI failures | — | — | `workflowFailureReporter.js` (jsPath) |

### Development Mode Knob (`developmentMode`)

Any dev leg whose action runs `developTicketAndCreatePR.js` — the story (`story_development.json`), bug (`bug_development.json`), and dynamic-repo (`story_development_dynamic_repo.json`) variants — reads an optional `developmentMode` knob from its `customParams` (the same surface as `customParams.feedbackLoop`):

```json
"customParams": {
  "developmentMode": "default",
  "developmentModeConfig": { "plan": { }, "adaptive": { } }
}
```

- Values: `default` | `plan` | `adaptive` — **case-sensitive, lowercase only** (`"PLAN"` is invalid and is never silently normalized).
- Missing key = `default` = today's behavior. Missing/invalid values never fail the leg: anything invalid resolves to `default` with exactly one warning on the run log.
- `plan` legs always carry the plan-protocol prompt appendix (materialized at `.dmtools/development-mode-plan-appendix.md` by the preCli setup; overridable via `developmentModeConfig.plan.appendixFile`).
- `adaptive` legs decide plan-vs-default in-leg: the agent surveys the ticket and the relevant code, estimates the work, and self-selects plan when the estimate reaches `developmentModeConfig.adaptive.planThreshold` (default `3`), recording the decision in `outputs/<KEY>/scope_estimate.json` and stamping `dev-plan-escalated` on an escalated leg. A `shadowMode: true` safe mode logs the would-decision without acting. See `docs/development-mode.md` for the full contract.
- `developmentModeConfig` is parsed permissively: unknown keys are ignored (forward compatibility), wrong-typed slice values are logged-and-ignored.
- Resolution lives in `js/common/developmentMode.js` (one place, next to the `customParams.feedbackLoop` layer) — every dev leg adopting the knob shares the logic instead of duplicating it, and future legs can adopt it the same way.

---

## Story Template Customization

Story/AC generation separates task instructions from formatting so each repository can customize output safely:

| File | Purpose |
|------|---------|
| `prompts/acceptance_criteria_prompt.md` | Runtime task flow: read input, use answered questions, write `outputs/response.md` |
| `instructions/story/enhanced_story_content_guidelines.md` | Content guidance: story points, business context, testable ACs, business rules, out of scope |
| `instructions/story/enhanced_story_formatting.md` | Tracker-agnostic story output structure and section order |
| `instructions/tracker/jira_markup_transform.md` | Converts generic tags to Jira wiki markup |
| `instructions/tracker/ado_markup_transform.md` | Converts generic tags to Azure DevOps Markdown |

Project repositories can override or append their own guidance from `.dmtools/config.js`:

```js
module.exports = {
  additionalInstructions: {
    story_acceptance_criteria: [
      './.dmtools/instructions/product/domain_rules.md'
    ]
  },
  agentParamPatches: {
    story_acceptance_criteria: {
      formattingRules: './.dmtools/instructions/product/jira_story_template.md'
    }
  }
};
```

Use `additionalInstructions` for domain/content rules. Use `agentParamPatches.story_acceptance_criteria.formattingRules` when a repository needs a different output format, for example a custom Jira story template.

---

## Key JS Scripts

All scripts are located in `agents/js/`.

### Orchestration

| Script | Description |
|--------|-------------|
| `smAgent.js` | Core SM orchestrator. Reads `sm.json` rules, runs JQL queries against Jira, checks/adds labels, and either dispatches `ai-teammate.yml` via GitHub Actions API or executes local JS functions. Runs on a 20-minute cron. |
| `workflowFailureReporter.js` | Polls GitHub Actions for failed workflow runs and creates or updates a Jira bug with failure details. Used for CI health monitoring. |

### Development & PR

| Script | Description |
|--------|-------------|
| `developTicketAndCreatePR.js` | Creates a feature branch from the story key, invokes the CLI agent with the development prompt, commits changes, pushes the branch, and opens a GitHub PR linked to the Jira ticket. |
| `developBugAndCreatePR.js` | Same as above but adapted for bug tickets — includes bug-specific context (affected area, reproduction steps) in the branch and commit conventions. |
| `retryMergePR.js` | Checks PR mergeability (labels, CI status), performs a squash merge via GitHub API, and transitions the Jira ticket to `Merged` (Stories/Bugs) or `Passed`/`Failed` (Test Cases). Also clears merge-related labels. |
| `pushReworkChanges.js` | Applies rework changes produced by the CLI agent to the existing PR branch, force-pushes, and updates the PR description with a rework summary. |
| `postTestReworkResults.js` | Parses test automation rework output from the CLI agent, pushes changes to the test branch, and moves the Test Case to `In Review-Passed` or `In Review-Failed`. |

### PR Review

| Script | Description |
|--------|-------------|
| `postPRReviewComments.js` | Parses the CLI agent's review output, posts inline GitHub PR review comments, and either approves the PR (adds `pr_approved` label to Jira ticket) or transitions the ticket to `In Rework`. |
| `postTestReviewComments.js` | Same as `postPRReviewComments.js` but for test automation PRs — posts inline comments and updates Test Case status to `In Review-Passed`, `In Review-Failed`, or `In Rework`. |

### Test Cases & Bugs

| Script | Description |
|--------|-------------|
| `postTestAutomationResults.js` | Parses the CLI agent's test automation output, commits generated test code to a branch, creates a PR, and moves the Test Case to `In Review-Passed` or `In Review-Failed`. |
| `postBugCreation.js` | Parses the AI decision for a Failed Test Case: `create` (create a new Jira Bug and link it), `link` (link an existing Bug), `none` (no bug needed), or `tests_pass` (mark TC as Passed). |
| `checkBugToFixReady.js` | Fetches all Bugs linked to a "Bug To Fix" Test Case and checks if every one is in `Done`. If so, transitions the TC back to `Backlog` for re-automation. |
| `checkStoryTestsPassed.js` | Checks whether all Test Case tickets linked to a Story in `In Testing` have status `Passed`. If yes, transitions the Story to `Done`. |
| `checkBugTestsPassed.js` | Same as above but for Bugs. |

### Story Lifecycle

| Script | Description |
|--------|-------------|
| `checkSubtasksDoneForBA.js` | Verifies that all subtasks of a `PO Review` Story are in `Done` status before advancing the Story to `BA Analysis`. |
| `assignForSolutionArchitecture.js` | After AC generation, updates the Story with the generated Acceptance Criteria and transitions it to `Solution Architecture`. |
| `writeSolutionAndDiagrams.js` | Saves the CLI agent's solution design output (text + Mermaid diagrams) to the Jira Story's description/custom field and moves it to `Ready For Development`. |
| `createQuestionsAndAssignForReview.js` | Creates question subtasks in Jira from the AI output and moves the Story to `PO Review`. |

### Input Fetchers (preCliJSAction)

| Script | Description |
|--------|-------------|
| `fetchQuestionsToInput.js` | Fetches existing question subtasks (label `q`) for a Story and injects them as context into the CLI agent prompt, preventing duplicate questions. |
| `fetchEpicsToInput.js` | Fetches active Epics and their Stories with custom fields and injects them into the intake agent prompt for proper hierarchy mapping. On GitHub it provides the issue's existing sub-issues instead. |

### Utility

| Script | Description |
|--------|-------------|
| `checkWipLabel.js` | Checks whether the ticket has a `wip` label (or `<contextId>_wip`). If present, skips all further processing for this run. |
| `moveToReadyForTesting.js` | Transitions a Jira Story or Bug to `Ready For Testing` status (used as preJS for test case generation configs). |
| `moveToInTesting.js` | Transitions a Jira Story to `In Testing` after test cases have been generated. |
| `moveToDone.js` | Transitions a Jira ticket to `Done` (used as postJS after test case generation for bugs). |
| `notifyBugMerged.js` | When a Bug is merged, calls the Gemini API to generate an RCA and Solution summary and writes it back to the Jira Bug's custom fields. |
| `closeQuestionTicket.js` | Marks the `q`-labelled question subtask as `Done` and removes the `q` label after PO refinement. |
| `createIntakeTickets.js` | Parses the AI-structured intake output and creates Epics and Stories in Jira with correct field mappings, links, and assignees. On GitHub it creates them as sub-issues (idempotent on re-run), records the `blockedBy` order and labels the issue `ai_planned` for the SM rule `plan-advance`. |

---

## Label Lifecycle

Labels are the primary mechanism for distributed locking and state signaling between the SM agent and individual agent runs.

### Processing Lock Labels (`sm_xxx_triggered`)

These labels are added by SM **before** dispatching an agent and removed by the agent's postJS via `releaseLock()` **after** completion.

| Label | Set By | Cleared By | Purpose |
|-------|--------|------------|---------|
| `sm_story_questions_triggered` | SM (story_questions) | `createQuestionsAndAssignForReview.js` | Prevents duplicate question generation for Backlog stories |
| `sm_story_acceptance_criteria_triggered` | SM (story_acceptance_criteria) | `assignForSolutionArchitecture.js` | Prevents duplicate AC generation |
| `sm_story_acceptance_criterias_triggered` | SM (legacy story_acceptance_criterias) | `assignForSolutionArchitecture.js` | Legacy duplicate-prevention label; SM still skips tickets with this label |
| `sm_story_solution_triggered` | SM (story_solution) | `writeSolutionAndDiagrams.js` | Prevents duplicate solution design generation |
| `sm_story_development_triggered` | SM (story_development) | `developTicketAndCreatePR.js` | Prevents duplicate development runs |
| `sm_bug_development_triggered` | SM (bug_development) | `developBugAndCreatePR.js` | Prevents duplicate bug fix runs |
| `sm_story_review_triggered` | SM (pr_review / pr_rework) | `postPRReviewComments.js` / `pushReworkChanges.js` | Prevents duplicate PR review/rework |
| `sm_story_rework_triggered` | SM (pr_rework) | `pushReworkChanges.js` | Prevents duplicate rework runs |
| `sm_test_cases_triggered` | SM (test_cases_generator) | `moveToInTesting.js` | Prevents duplicate test case generation for stories |
| `sm_bug_merged_triggered` | SM (bug_merged) | `notifyBugMerged.js` | Prevents duplicate bug merge notifications |
| `sm_bug_test_cases_triggered` | SM (bug_test_cases_generator) | `moveToDone.js` | Prevents duplicate test case generation for bugs |
| `sm_test_automation_triggered` | SM (test_case_automation) | `postTestAutomationResults.js` | Prevents duplicate test automation runs |
| `sm_test_review_triggered` | SM (pr_test_automation_review) | `postTestReviewComments.js` | Prevents duplicate test PR review runs |
| `sm_test_rework_triggered` | SM (pr_test_automation_rework) | `postTestReworkResults.js` | Prevents duplicate test rework runs |
| `sm_bug_creation_triggered` | SM (bug_creation) | `postBugCreation.js` | Prevents duplicate bug creation for failed TCs |
| `sm_bug_to_fix_check_triggered` | SM (bug_to_fix_check) | `checkBugToFixReady.js` | Prevents duplicate Bug-To-Fix checks |
| `sm_po_refinement_triggered` | SM (po_refinement) | `closeQuestionTicket.js` | Prevents duplicate PO refinement runs |

### State Signal Labels

These labels are used to communicate state between agent runs and are not simple processing locks.

| Label | Set By | Cleared By | Meaning |
|-------|--------|------------|---------|
| `pr_approved` | `postPRReviewComments.js` / `postTestReviewComments.js` | `retryMergePR.js` | PR has been reviewed and approved; SM will trigger retry_merge on next cycle |
| `pr_merge_triggered` | `retryMergePR.js` | `retryMergePR.js` | Temporary lock during the merge operation to prevent concurrent merge attempts |

### Pause Labels

| Label | Set By | Cleared By | Meaning |
|-------|--------|------------|---------|
| `wip` | Developer (manually) | Developer (manually) | Pauses all SM processing for this ticket indefinitely — used when a developer needs to take manual control |
| `<contextId>_wip` | Developer (manually) | Developer (manually) | Scoped `wip` label — pauses SM only for the specific agent context matching this ticket's context ID |

---

## Execution Flow

### Full Dispatch Flow (Teammate agent)

This is the standard flow for agents that require CLI-based AI execution:

```
SM Agent (smAgent.js)
│
├─ 1. Run JQL → find matching Jira tickets
├─ 2. For each ticket:
│     ├─ Check skipIfLabel → skip if present (ticket is locked)
│     ├─ Add addLabel to Jira ticket (acquire lock)
│     └─ Dispatch workflow_dispatch to ai-teammate.yml
│           inputs: { config_file, concurrency_key }
│
ai-teammate.yml (GitHub Actions)
│
├─ 3. Load config_file (e.g., story_development.json)
├─ 4. Run preJSAction (e.g., checkWipLabel.js)
│     └─ If wip label found → abort early, release lock
├─ 5. Run preCliJSAction (optional, e.g., fetchQuestionsToInput.js)
│     └─ Fetches extra context and injects into prompt variables
├─ 6. Invoke CLI Agent (Cursor / GitHub Copilot / Codemie / Fa)
│     └─ Uses cliPrompt markdown file as the task specification
│     └─ CLI agent reads Jira ticket, writes code, runs commands
├─ 7. Run postJSAction (e.g., developTicketAndCreatePR.js)
│     ├─ Parses CLI agent output
│     ├─ Creates PR, posts comments, transitions Jira status, etc.
│     └─ Calls releaseLock() → removes addLabel from Jira ticket
```

### Local Execution Flow (localExecution: true)

Used for synchronous, lightweight operations that don't need a full GitHub Actions runner:

```
SM Agent (smAgent.js)
│
├─ 1. Run JQL → find matching Jira tickets
├─ 2. For each ticket:
│     ├─ Check skipIfLabel → skip if present
│     └─ Run postJS function directly in-process (e.g., retryMergePR.js)
│           ├─ No label locking (localExecution rules often omit addLabel)
│           ├─ Executes synchronously
│           └─ Transitions Jira ticket status or performs merge operation
```

### Local Teammate Execution Flow (localTeammate: true)

Runs the **full** Teammate pipeline (checkout, AI CLI, PR/Jira actions) on the machine
that runs the SM job, instead of dispatching `ai-teammate.yml` to GitHub Actions. Useful
when there is no GitHub Actions runner available for this workload, or for fast local
iteration without waiting on a runner queue.

```
SM Agent (smAgent.js)
│
├─ 1. Run JQL → find matching Jira tickets
├─ 2. For each ticket (processed strictly one at a time — see below):
│     ├─ Check skipIfLabel → skip if present (no active-workflow-run recovery check;
│     │   that logic only makes sense for async GitHub Actions dispatches)
│     ├─ Write the rule's encoded_config to a temp file (agents/.dmtools/local-run-*.json)
│     └─ scripts/run-teammate-local.sh --config-file <configFile> --ticket <key> ...
│           ├─ Refuses to run if the working tree is dirty (protects uncommitted work)
│           ├─ Syncs the base branch (git fetch + checkout + pull --ff-only)
│           ├─ dmtools --debug run <config_file> [<encoded_config>] --inputJql "key = <key>"
│           │     (identical entrypoint to ai-teammate.yml's "Run AI Teammate" step —
│           │      preJS → CLI agent → postJS all run exactly as they do on a runner)
│           └─ Fails loudly if the tree is still dirty afterwards (agent should always
│                 commit + push everything it changed, same contract as on a runner)
└─ 3. addLabel only after a successful local run
```

**Why sequential, not worktree-based:** `cli_execute_command()` blocks until the script
exits, and rules with `localTeammate: true` bypass the `maxTriggeredWorkflows` budget
entirely (that budget only bounds *outstanding* async GitHub Actions runs). The working
copy is reused across tickets — no git worktrees — because the teammate agent's own
`postJSAction` always commits and pushes before finishing; the next ticket simply starts
from a freshly-synced base branch.

**Secrets:** read from the calling shell's environment first; `run-teammate-local.sh`
fills in anything missing from `./dmtools.env` (same `KEY=VALUE` format
`scripts/run-agent.sh` already loads). Real environment variables always take priority —
`dmtools.env` never overrides an already-exported value. Typical required vars: `JIRA_EMAIL`,
`JIRA_API_TOKEN`, `JIRA_BASE_PATH`, `GH_TOKEN`/`PAT_TOKEN`, plus whatever the configured
`AI_AGENT_PROVIDER` needs (e.g. `COPILOT_GITHUB_TOKEN`).

**Running the SM for one ticket:** pass `jobParams.ticketKey`. SM then runs only the Jira-sourced rules and narrows each rule's JQL with `AND key = '<KEY>'`, so the usual rule matching (status, stage label, issue type) picks the agent. Combine it with `dryRun` to see which rule matches, or with `forceLocalTeammate` to run it on this machine:

```bash
dmtools run agents/sm.json '{"params":{"jobParams":{"ticketKey":"PROJ-123","dryRun":true}}}'
```

**Switching an entire SM run to local without editing any rule:** rather than adding
`localTeammate: true` to every rule in `sm.json`/`.dmtools/config.js`, pass a CLI JSON
override when invoking the SM job. `dmtools run <config_file> <override>` deep-merges
`<override>` into the *whole* job config object (`{name, params}`), not just into
`params.jobParams` directly — so the override must be wrapped in `params` too, mirroring
the same shape as the job config file itself:

```bash
dmtools run agents/sm.json '{"params":{"jobParams":{"forceLocalTeammate":true}}}'
```

A bare `{"jobParams":{"forceLocalTeammate":true}}` (without the outer `params` wrapper)
is silently ignored — it doesn't raise an error, the SM job just runs with the
unmodified default `jobParams` from `sm.json`, so every rule falls through to its
normal dispatch behavior as if the override had never been passed.

With `forceLocalTeammate: true`, every default-dispatch rule for that run behaves as if
it had `localTeammate: true` — no GitHub Actions dispatch, everything runs through
`scripts/run-teammate-local.sh` sequentially. Rules already using `localExecution: true`
are untouched (they never dispatched in the first place), and any rule can still opt out
of the override with an explicit `localTeammate: false`. Without the override, the SM job
runs exactly as before — default dispatch to `ai-teammate.yml` — so this is purely an
opt-in, per-invocation switch; nothing in `sm.json` or `.dmtools/config.js` needs to change.

**Required whitelist entry:** `runTeammateLocally()` (and `localTeammate`/
`forceLocalTeammate` in general) invokes `scripts/run-teammate-local.sh` via
`bash agents/scripts/run-teammate-local.sh ...` through the `cli_execute_command` MCP
tool. That tool only allows a fixed base whitelist of commands
(`git, gh, dmtools, npm, yarn, docker, kubectl, terraform, ansible, aws, gcloud, az`) —
`bash` is **not** in it by default, so the very first local run fails with
`Command not allowed. Whitelisted commands: ...`. `sm.json`'s top-level `params`
therefore sets `"envVariables": {"CLI_ALLOWED_COMMANDS": "bash"}`, which is applied as a
thread-local override for the whole SM job run (see `CliCommandExecutor`/`PropertyReader`
in `dmtools-core`) and needs no VM-side `dmtools.env` changes — it travels with the repo.

**Dev-leg whitelist (`story_development.json` / `bug_development.json`):** both
development legs set `"envVariables": {"CLI_ALLOWED_COMMANDS":
"find,ls,cat,mkdir,bash,run-agent.sh,gradlew"}` at the job level. The `bash`
entry is deliberate and load-bearing, not copy-paste: the gh-775 missing-response
resume re-invokes the agent wrapper as
`bash -c "timeout -k 60 <N> bash agents/scripts/run-agent.sh --continue <prompt>"`
through `cli_execute_command`, which whitelists the command's **first token** —
without `bash` the bounded resume (and the pre-existing feedback-loop resumes,
which also shell out through `bash`) could never run on these legs. Accepted
tradeoff, stated explicitly: whitelisting `bash` lets the agent execute arbitrary
commands via `bash -c`, so the first-token whitelist is no longer a command
boundary on this leg. That is accepted for the dev automation legs — the agent
already holds full write access to the working tree and its commands are logged —
but a config copied from these legs into a more restricted agent must re-make
that decision consciously.

### Bootstrapping a Local/Cloud Dev Session

`scripts/warmup-session.sh` prepares a fresh machine (cloud dev-environment session,
throwaway VM, container, ...) so that `localTeammate`/`localExecution` rules — or manual
`dmtools run` calls — work out of the box. Meant to run once as the "warmup" step of a
session template; safe to re-run (idempotent — syncs instead of re-cloning if the target
directory already exists).

```bash
warmup-session.sh --repo <git-url> --dir <target-dir> [--branch <name>] \
  [--exclude "tool1 tool2 ..."] [--install-args "extra args for install.sh"]
```

- `--repo` / `--dir` — the product repo to clone (with its `agents` submodule) and the
  local directory to clone it into.
- `--branch` — checkout/track this branch instead of the repo's default.
- `--exclude` — space-separated tool names to skip (forwarded to `setup/install.sh all`
  as `-tool1 -tool2 ...`; see `setup/install.sh` for the full tool list: `java maven node
  dmtools maestro copilot codemie cursor codegraph playwright kimi gradle android konan dart`).
  Non-Dart targets should pass `--exclude dart` — `install.sh all` now provisions the Dart
  SDK everywhere (~215 MB download, ~1 GB under `~/.dart-sdk`); `install.sh <tools>` runs
  unaffected.
- `--install-args` — extra raw arguments appended to the `install.sh` invocation.

It does **not** create or touch a `dmtools.env` file and does **not** run the agent
pipeline — secrets are expected to already be exposed as real environment variables by
the session template (`run-agent.sh`/`run-teammate-local.sh` read those directly).

See [`scripts/warmup-session.md`](scripts/warmup-session.md) for full worked examples —
Bitrise-style Dev Environment templates (warmup/startup script fields + template
variables), GitHub Codespaces `devcontainer.json` (`onCreateCommand`/`postStartCommand`),
and plain CI/local-machine usage. Pair it with a lightweight "startup" step (run on every
session start/restart) that just syncs the repo:

```bash
cd <target-dir> && git fetch origin && git checkout <branch> && \
  git pull --ff-only origin <branch> && git submodule update --init --recursive
```

### TestCasesGenerator Flow

```
SM Agent → dispatch ai-teammate.yml with test_cases_generator.json
│
├─ preJS: moveToReadyForTesting.js → transition Story/Bug to Ready For Testing
├─ DMTools TestCasesGenerator job:
│     └─ Reads story/bug description, acceptance criteria, solution design
│     └─ Generates structured Test Case tickets (issue type: Test Case) in Jira
└─ postJS: moveToInTesting.js / moveToDone.js → advance parent ticket
```

### JSRunner Flow (SM / WorkflowFailureReporter)

```
GitHub Actions schedule trigger (sm.yml, every 20 min)
│
└─ Run sm.json config → JSRunner type
      └─ Execute jsPath: smAgent.js directly
            └─ Full SM cycle (see above)
```

---

## Jira Workflow Statuses Reference

### Stories
```
Backlog → PO Review → BA Analysis → Solution Architecture → Ready For Development
→ In Development → In Review → [In Rework] → Merged → Ready For Testing → In Testing → Done
```

### Bugs
```
Backlog → Ready For Development → In Development → In Review → [In Rework]
→ Merged → Ready For Testing → In Testing → Done
```

### Test Cases
```
Backlog → In Development → In Review (Passed or Failed) → [In Rework]
→ Passed / Failed → [Bug To Fix]
```

---

## Project Configuration

The agents module supports **project-specific configuration** via `.dmtools/config.js`, enabling reuse across different repositories and Jira projects without forking.

### Configuration File

Place a `config.js` file at `<project-root>/.dmtools/config.js`. The file is a CommonJS module exporting a configuration object.

**Discovery order:**
1. `customParams.configPath` — explicit path (for cross-repo workflows)
2. `../.dmtools/config.js` — relative to agents directory (submodule layout)
3. `.dmtools/config.js` — current working directory
4. Built-in defaults — backward compatible (no config = current behavior)

### Minimal Configuration

Only specify what differs from defaults:

```js
// .dmtools/config.js
module.exports = {
    repository: {
        owner: 'your-org',
        repo: 'your-repo'
    },
    jira: {
        project: 'PROJ',
        parentTicket: 'PROJ-1'
    },
    git: {
        baseBranch: 'master'  // default is 'main' — also passed as --base-branch to
                               // scripts/run-teammate-local.sh for localTeammate/
                               // forceLocalTeammate runs, so this must match the
                               // repo's actual default branch or local runs fail with
                               // "fatal: couldn't find remote ref main"
    }
};
```

### Full Configuration Reference

```js
module.exports = {
    // Repository identity (used for workflow dispatch and PR creation)
    repository: {
        owner: 'your-org',
        repo: 'your-repo'
    },

    jira: {
        project: 'PROJ',         // Replaces {jiraProject} in JQL queries
        parentTicket: 'PROJ-1',  // Replaces {parentTicket} in JQL queries

        // Full replacement — define your project's complete status set
        statuses: {
            IN_REVIEW: 'In Review',
            READY_FOR_DEVELOPMENT: 'Ready For Development',
            IN_DEVELOPMENT: 'In Development',
            DONE: 'Done',
            // A stage that has no Jira status of its own: a status PLUS a label.
            // Code moves the ticket to `status`, sets `label` (default stage_<key>) and
            // drops the other stage labels. SM queries and state checks use both.
            // A plain key that shares the status means "the status without sibling labels".
            PO_REVIEW: { status: 'Definition', label: 'stage_po_review' },
            // ... see config.js for all default status keys
        },

        // Opt-in: move the ticket when a rework leg (post-review fixes) starts.
        // Despite the historical name, the transition target is the ACTUAL
        // rework status — statuses.IN_REWORK (default 'In Rework') — not
        // 'In Development'. Projects whose Jira workflow has no 'In Rework'
        // status: remap the target via statuses.IN_REWORK above, or leave this
        // knob off (default false).
        markReworkInDevelopment: false,

        // Override issue type names if different
        issueTypes: {
            STORY: 'Story',
            BUG: 'Bug',
            TASK: 'Task'
        }
    },

    git: {
        baseBranch: 'main',
        authorName: 'AI Teammate',
        authorEmail: 'agent.ai.native@gmail.com',
        branchPrefix: {
            development: 'ai',      // ai/<TICKET-KEY>
            feature: 'feature',     // feature/<TICKET-KEY>
            test: 'test'            // test/<TICKET-KEY>
        }
    },

    // Template placeholders: {ticketKey}, {ticketSummary}, {result}
    formats: {
        commitMessage: {
            development: '{ticketKey} {ticketSummary}',
            testAutomation: '{ticketKey} test: automate {ticketSummary}',
            testRework: '{ticketKey} test rework: {result} test after review',
            rework: '{ticketKey} Rework: address PR review comments',
            wip: '{ticketKey} WIP: partial analysis (agent interrupted)'
        },
        prTitle: {
            development: '{ticketKey} {ticketSummary}',
            testAutomation: '{ticketKey} {ticketSummary}',
            rework: '{ticketKey} {ticketSummary} (rework)'
        }
    },

    // Full replacement — define your project's complete label set
    labels: {
        AI_GENERATED: 'ai_generated',
        AI_DEVELOPED: 'ai_developed',
        PR_APPROVED: 'pr_approved'
        // ... see config.js for all default label keys
    },

    // Override Confluence page URLs per project
    confluence: {
        templateStory: 'https://your-confluence/wiki/spaces/PROJ/pages/123/Template+Story',
        templateJiraMarkdown: 'https://your-confluence/wiki/spaces/PROJ/pages/456/Jira+Markdown',
        templateSolutionDesign: 'https://your-confluence/wiki/spaces/PROJ/pages/789/Solution+Design',
        templateQuestions: 'https://your-confluence/wiki/spaces/PROJ/pages/012/Questions'
    },

    // Fully replace SM rules for projects with different workflows
    // Set to null to use default rules with JQL interpolation
    smRules: null,

    // Add project-specific instructions to agents (appended, not replacing defaults)
    // Uses dmtools-core's additionalInstructions field
    additionalInstructions: {
        story_development: [
            'https://your-confluence/wiki/spaces/PROJ/pages/100/Dev+Guidelines',
            './project-instructions/coding-standards.md'
        ]
    },

    // Fully replace agent instructions (overrides defaults entirely)
    instructionOverrides: {
        // story_development: ['./custom-instructions/dev.md']
    },

    // gh-1351 — review policy: the per-tier verdict rules the review legs'
    // machine enforcement applies (the model verdict is advisory).
    // Resolution chain: projectConfig.reviewPolicy -> workflow jobParams
    // -> built-in 'default'. Presets: default / fix-everything / relaxed /
    // investigation. Unknown tier or bad enum = hard validation error at
    // leg start. Any 🚨/⚠️ (rework tier) open -> REQUEST_CHANGES; only
    // 💡/🪶 -> APPROVE. Explicit config may weaken any tier, including
    // BLOCKING (owner standing approval).
    reviewPolicy: {
        preset: 'default',
        severities: {
            // round: 'rework' | 'polish' | 'none' — what happens to the thread
            // fix:   'mandatory' | 'opportunistic' | 'never' — whether rework fixes it
            BLOCKING:   { round: 'rework', fix: 'mandatory' },
            IMPORTANT:  { round: 'rework', fix: 'mandatory' },
            SUGGESTION: { round: 'polish', fix: 'mandatory' },
            NIT:        { round: 'none',   fix: 'opportunistic' }
        },
        bounds: {
            densityMin: 2,   // floor for the 💡/🪶 thread cap (🚨/⚠️ never capped)
            densityMax: 8    // ceiling: allowed = clamp(round(2 + 3*sqrt(additions/200)), 2, 8)
        }
    }
};
```

### Merge Strategy

| Section | Behavior | Use case |
|---------|----------|----------|
| `repository`, `git`, `formats`, `confluence` | Deep merge | Override individual fields |
| `jira.statuses`, `jira.issueTypes`, `labels` | Full replacement | Projects with different workflows |
| `smRules`, `smMergeRules` | Full replacement | Completely different SM rules |
| `additionalInstructions`, `instructionOverrides` | Full replacement per key | Project-specific agent instructions |
| `reviewPolicy` | Deep merge (gh-1351) | Per-tier review verdict rules; unknown tier = leg fails validation |

### Deployment Modes

#### Mode 1: Agents as Git Submodule (recommended)

```
your-project/
├── .dmtools/
│   └── config.js          ← project config
├── agents/                ← git submodule (this repo)
│   ├── sm.json
│   ├── js/
│   └── ...
└── .github/
    └── workflows/
        └── ai-teammate.yml
```

Agents automatically discover `../.dmtools/config.js`.

#### Mode 2: Isolated Agents Repo (cross-repo workflows)

When agents live in a separate repository and operate on other repos:

```json
{
  "customParams": {
    "targetRepository": {
      "owner": "your-org",
      "repo": "target-repo",
      "baseBranch": "master",
      "workingDir": "target-repo"
    }
  }
}
```

The `targetRepository` in `customParams` overrides the config's repository settings at runtime, allowing the same agent to work with different target repositories.

### JQL Parameterization

SM rules in `sm.json` use `{jiraProject}` and `{parentTicket}` placeholders:

```json
{
  "jql": "project = {jiraProject} AND issuetype in ('Story') AND status in ('Backlog')"
}
```

These are resolved at runtime from the project config. To fully replace all SM rules for a project with a completely different workflow, set `smRules` in the config to an array of rule objects.

---

## Copilot Provider permissions (`AI_AGENT_PROVIDER=copilot`)

By default `scripts/providers/copilot.sh` runs the Copilot CLI with
`--allow-all` and the full job environment — unchanged for existing agents.
Agents that only read untrusted content (PR review, security review) can opt
into a restricted mode. All settings are plain environment variables, so they
can be set per agent through the agent JSON `params.envVariables` (the same
mechanism used for `AI_AGENT_PROVIDER` / `CLI_ALLOWED_COMMANDS`), in
`dmtools.env`, or in the workflow env.

| Variable | Values | Effect |
|---|---|---|
| `COPILOT_PERMISSION_MODE` | `allow_all` (default) \| `restricted` | `restricted` drops `--allow-all`, never adds `--allow-all-paths`, adds `--disallow-temp-dir`. In non-interactive mode any tool request not allowed below is denied. |
| `COPILOT_ALLOW_TOOLS` | comma list | one `--allow-tool=<item>` per entry, e.g. `shell(git:*),write` |
| `COPILOT_DENY_TOOLS` | comma list | one `--deny-tool=<item>` per entry (deny wins over every allow, also in `allow_all` mode) |
| `COPILOT_AVAILABLE_TOOLS` | comma list | `--available-tools <items...>` — only these tools are exposed to the model |
| `COPILOT_ENV_ALLOWLIST` | comma list of env names | runs the CLI via `env -i HOME=… PATH=… [COPILOT_HOME=…] NAME=value…`; every other variable (tokens, PATs) is absent from the CLI process |
| `COPILOT_SANDBOX` | `off` (default) \| `auto` \| `required` | adds `--sandbox` (OS sandbox for shell commands: bwrap on Linux, Seatbelt on macOS). `auto` falls back to no sandbox when unavailable; `required` fails the run (non-zero exit) instead. |
| `COPILOT_SANDBOX_SETTINGS` | path | optional Copilot `settings.json` holding the sandbox policy; copied to `$COPILOT_HOME/settings.json` (default `~/.copilot`) before the run |

The same flags are used by the cached-credentials auth probe and by all run
paths (stdin, inline prompt, resume); loop guard, session logging and resume
logic are identical in every mode. Invalid values fail closed.

Read-only review agent example:

```json
{
  "parent": { "path": "pr_review@latest" },
  "params": {
    "envVariables": {
      "AI_AGENT_PROVIDER": "copilot",
      "COPILOT_PERMISSION_MODE": "restricted",
      "COPILOT_AVAILABLE_TOOLS": "view,grep,glob,create,edit",
      "COPILOT_ALLOW_TOOLS": "write(outputs/**)",
      "COPILOT_DENY_TOOLS": "shell,url",
      "COPILOT_ENV_ALLOWLIST": "COPILOT_GITHUB_TOKEN,COPILOT_MODEL",
      "COPILOT_SANDBOX": "auto"
    }
  }
}
```

Tool names/patterns follow `copilot help permissions` for your CLI version.

---

## Fa Provider (`AI_AGENT_PROVIDER=fa`)

Runs the [Fa CLI](https://fa1.dev) — a Dart-based AI agent harness (`fa`
binary). Select with `AI_AGENT_PROVIDER=fa`; per-agent overrides work via the
config's `envVariables` like for any other provider.

### Environment variables

fa is driven by its **env preconfig** (headless/Docker contract): the
declaration is self-contained and pins every model role — fa never guesses
catalog defaults.

| Variable | Required | Meaning |
|----------|----------|---------|
| `FA_PROVIDER_TYPE` | yes | catalog provider kind: `anthropic`, `google`, `dial`, `openai-completions`, `zai`, `aiin`, `minimax`, `chatgpt-codex`, `copilot`, `codemie`, `ollama`, `openai`, `openrouter`, `kimi`, … |
| `FA_PROVIDER_CONFIG` | yes | JSON `{"baseUrl": …, "model": …, "apiKeyEnvVar": …}` — `baseUrl` and `model` are mandatory (boot fails without them); `apiKeyEnvVar` names the env var carrying the key (its `_BASE64` twin also accepted) |
| `FA_PROVIDER_NAME` | no | unique entry name override |
| `FA_PROVIDER_API_KEY` | no | convenience key mapped into the config's `apiKeyEnvVar` var — only inside the `fa` subprocess scope |

Example (DIAL):

```
FA_PROVIDER_TYPE=dial
FA_PROVIDER_CONFIG='{"baseUrl":"https://ai-proxy.lab.epam.com","model":"gpt-4o","apiKeyEnvVar":"DIAL_API_KEY"}'
DIAL_API_KEY=sk-...
```

`DIAL_API_VERSION` (optional, `dial` type only) appends the `?api-version=`
query parameter to DIAL chat requests — pass it through the job env when the
DIAL Core deployment requires Azure-style versioning.

### Sessions and CI cache

fa resumes named sessions natively (`--session <name>` resumes when the name
exists for the cwd, creates it otherwise), so — unlike kimi — no post-run
session-directory rewrite is needed. `setup/fa.sh` (and
`scripts/providers/fa.sh`) source `setup/fa-session.sh`, which derives a
deterministic session name from `repo:ticket:group` (same seed and group
mapping as kimi) and exports:

- `FA_SESSION_NAME` / `FA_SESSION_ROOT` — the session name and its isolated
  root `<workspace>/.dmtools/fa-sessions/<repo>/<key>/<group>` (git-excluded)
- `FA_SESSION_CACHE_PATH` / `FA_SESSION_CACHE_KEY` /
  `FA_SESSION_CACHE_RESTORE_KEY` — wire these into the workflow's
  cache-restore/save steps (`actions/cache` or equivalent) exactly like
  `KIMI_SESSION_CACHE_*`; the cache key format is
  `fa-session-<repo>-<key>-<group>-v1-<run id>`.

`setup/cache.sh fa-session` re-exports the cache vars for downstream repos.

### Installation

> **dmtools runtimes:** the default `install.sh all` / `install.sh dmtools`
> installs the **Java DMTools CLI** (epam/dm.ai) — it stays the primary
> orchestrator. The **Dart port** (epam/dmtools-dart) is opt-in only:
> `install.sh dmtools-dart` or `setup/dmtools-dart.sh`. It installs
> side-by-side under `~/.dmtools-dart/bin` (both ship a `dmtools` binary —
> PATH order decides which wins when both are on PATH) and is never pulled
> in by `install.sh all`.


`setup/install.sh fa` installs from the GitHub Releases of
[IstiN/flutter_agent_harness](https://github.com/IstiN/flutter_agent_harness/releases)
— the platform bundle (`fa-<os>-<arch>.tar.gz`: `bin/fa` + `lib/`, same
layout `install_local.sh` produces) lands in `~/.local/bin` + `~/.local/lib`
(override with `FA_INSTALL_DIR`), pin a release with `fa.sh v0.1.324` /
`FA_VERSION`. Fallback: the fa1.dev upstream installer. The bin dir is
registered on PATH for subsequent CI steps.

### Dart SDK (agent legs on Dart repos)

`setup/install.sh dart` (or `setup/dart.sh [stable|beta|dev|<version>]`,
env `DART_VERSION`) provisions the Dart SDK for machine-factory leg sessions —
the same gap the golden-test Flutter toolchain covers for fa legs (gh-918):
hosted runner images ship no `dart`, so a rework leg on a Dart repo could not
run `dart analyze/test/format` or `crap4dart check` and claimed success while
quality-gate violations stayed in place. The installer:

- resolves the target the way the repo's own toolchain intent does (gh-1137) —
  explicit argument/env first, then a `.dart-version` pin at the repo root,
  then the `dart-lang/setup-dart` step's `sdk:`/`channel:`
  inputs in the checked-out repo's `.github/workflows/*.yml` ("same channel
  the repo's quality.yml uses"), else `stable` with a loud warning that local
  format/analyzer results may differ from CI; a repo with no `pubspec.yaml`
  skips the install entirely; an unrecognized target
  (`--help`, a typo) fails fast with a usage error instead of resolving as a
  version and dying as a late CDN 404 (a leading `v` is stripped —
  `dart.sh v3.9.4` works);
- downloads the SDK from the same dart-archive CDN `dart-lang/setup-dart`
  uses (with retries/timeouts and a `.sha256` sidecar checksum check), so
  leg-local gate output matches CI gate output;
- installs under `~/.dart-sdk/dart-sdk` (override `DART_INSTALL_DIR`), registers
  `bin` on PATH for the leg session (and subsequent CI steps), and exports
  `DART_HOME`. `DART_VERSION` stays a pure input pin — the installed version
  is visible via `dart --version`; re-exporting it would make a later bare
  `dart.sh` in the same job pin to the previously installed version instead
  of re-resolving the channel;
- is version-aware: an installed-but-stale SDK is reinstalled on mismatch
  (pool VMs keep a persistent `$HOME` — a presence-only check lets an ancient
  binary shadow the requested toolchain forever).

Cache it with `setup/cache.sh dart` (`DART_CACHE_*`): the key is derived from
the target `dart.sh` actually resolves (explicit `dart:<version>` argument >
`DART_VERSION` env > quality.yml detection > stable), so `cache.sh keys dart`
(restore, pre-install) and `cache.sh save dart` (post-install) derive the same
key and the primary key round-trips.
Network-free inspection: `dart.sh plan` (resolved target/URL/layout) and
`dart.sh status`. Unit-tested in `js/unit-tests/test_dartSetup.js`.

`install.sh all` includes `dart` (pattern-consistent with the other
heavyweight toolchains `android`/`konan`): warmups of non-Dart targets can
pass `--exclude dart` to skip the ~1 GB SDK.

Dart-repo runners wire it via `customParams.setupCommands`:
`["bash agents/setup/dart.sh"]` (see `docs/machine-factory-integration.md` §3.3).

### Pre-commit Quality Gate

Activate the tracked `.githooks/pre-commit` hook once per clone (applies to all git worktrees automatically):

```bash
git config core.hooksPath .githooks
# or: bash scripts/install-hooks.sh
```

For staged `js/**/*.js` files, `.githooks/pre-commit` enforces runtime-artifact checks, `nyc instrument --exit-on-error` (duplicate declarations), `crap4js module-size` (<= 500 lines against `ci/module-size-baseline.json`), `crap4js nesting` (<= 4), and targeted unit-test coverage with `crap4js --threshold 8 --require-coverage`. Never bypass with `--no-verify`.

