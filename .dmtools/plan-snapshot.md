# gh-1585 plan — naked-PR rearm work-signal gate

## Tasks

- [ ] T1 — RED: extend `js/unit-tests/test_nakedPrReconcile.js` with the gate suite (AC1–AC9 shapes: incident fixture skip, threads>0 arm, red-gate arm, pending skip, no-data skip, no-op-lap-record skip with census disagreement, review path unchanged, unknown census arm, fetch sharing, skip logging/counters, backward-compat partial deps); update `nakedMod()` to resolve the new sibling require. Verify: `dmtools run js/unit-tests/run_nakedPrReconcile.json` FAILS (new suite red, no implementation yet).
- [ ] T2 — pure gate: `js/common/nakedPrReconcile.js` — hoist `reworkLoopGuard` require; add `hasRedGates` / `isNopLapRecorded` / `reworkArmSkipReason`; gate `applyPlan` for `label === 'agent:rework'` (skip → log line + return false); `sweep` counts skips + summary log; export new helpers. Verify: module suite green.
- [ ] T3 — support wiring: export `isNopLap` from `js/common/reworkLoopGuard.js`; register `reworkLoopGuard` in `REAL_COMMON_MODULES` (`js/unit-tests/testRunner.js`). Verify: `test_packRequirePath.js` + `test_smAgent.js` suites green (sandbox map resolution).
- [ ] T4 — production wiring: `js/sm/verdictAndFailState.js` `runNakedPrSweep` deps gain `openThreads` (via `deps.unresolvedThreadCount`, -1 unknown) and `headChecks` (via `deps.headCheckRunsSafe`); `js/smAgent.js` `buildReworkVerdictsDeps` exposes `unresolvedThreadCount` (reworkAndVerdictsModule — same pattern as prLifecycleActions; no require cycle). Verify: `dmtools run js/unit-tests/run_smAgent.json` green.
- [ ] T5 — docs: gate table in `docs/agents/sm_github.md` naked-PR section; regenerate `docs/agents/generated/sm_github.md` (node `js/agentDocGenerator.js`). Verify: generated page contains the new gate text; `test_agentDocsCoverage.js` green.
- [ ] T6 — full suite: `dmtools run js/unit-tests/run_all.json` green (292 files). Verify: summary line, no failures.

## Decisions

- Unknown thread census (-1 / missing dep) → legacy arm (positive-evidence doctrine, `reworkLoopGuard.escalationIsFalsePositive` parity); AC6 lap record still bounds residual burn to one lap per head.
- Census dep reuses `reworkAndVerdicts.unresolvedThreadCount` exposed on SM rvDeps (no verdictAndFailState→reworkAndVerdicts require — that edge would cycle).
- Gate probe uses raw `headCheckRunsSafe` rollup; red = any conclusion FAILURE/TIMED_OUT (noopGuardHeadIsRed parity); empty/absent rollup = neutral signal (spec rule 4 — deliberately NOT `headHasRealFailure`'s fail-open-to-red).
- Lap-record check is author-agnostic by default (same doctrine as this file's `alreadyRearmed`/`isConsumeExplained`); production wiring may pass `lapAuthorLogins` — none for now, keeping deps minimal.
- `applyPlan` returns true/false now (applied/skipped); `sweep` return contract unchanged (applied plans array).
- Gate evaluated inside `applyPlan` (BEFORE addLabel) so direct callers are gated; comments fetched once per plan and shared (gh-1392 discipline).

## Open questions

- none blocking — spec is explicit (AC1–AC13).
