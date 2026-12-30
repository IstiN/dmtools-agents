// Machine loop wiring for THIS repository (see dmtools-agents
// docs/machine-factory-integration.md §5a). The factory resolves leg →
// runner here; runner paths are repo-relative. bug/story may share a
// single 'dev' entry instead of two.
//
// gh-1408: the reviewPolicy block below IS the gh-1403 trial start. The
// opt-in could not land earlier: released packs cut from pre-gh-1403
// mains reject the unknown `verification` key at leg setup
// (preCliReworkSetup / preparePRForReview → ReviewPolicyValidationError),
// which kills every machine leg before the agent boots. Release
// agents-rel-20261109-142157 is cut from a main that ships
// js/common/reviewFilter.js (gh-1403, PR #1407), so the key now
// validates and every post-merge PR reviews under 'filter'.
//
// TRIAL REVERT: flip verification back to 'none' if the gh-1403 trial
// bar fails — rework laps/PR ↓ AND precision ↑ AND wrongly-dropped ≈ 0
// (gh-1403 §Trial).
module.exports = {
  repository: {
    owner: 'IstiN',
    repo: 'dmtools-agents'
  },
  // #687: whose login is "the machine" — auto rework (prMachineAuthor)
  // and pr_approved arming fire only on PRs authored by this login.
  machineAuthor: 'ai-teammate,github-actions[bot],dmtools-factory-bot',
  // gh-1403 finding verification: 'filter' re-verifies every
  // rework/polish-tier finding with a fresh-context ReviewFilter pass
  // (keep | demote | drop) before it costs a lap; 'none' posts findings
  // exactly as the review leg raised them (the trial-revert value).
  reviewPolicy: {
    verification: 'filter'
  },
  sm: {
    runners: {
      bug: '.dmtools/runners/fa-bug-dev.json',
      story: '.dmtools/runners/fa-story-dev.json',
      review: '.dmtools/runners/fa-review.json',
      rework: '.dmtools/runners/fa-rework.json'
    }
  },

  // Token-burn defender + analyst (enable step 1 of the agentic-workflows
  // README; the lane is .github/workflows/factory-token-burn.yml with a
  // 30-min schedule). ENFORCING from day one (owner decision 2026-12-02,
  // «включай по нормальному»): real needs-human filing ON, with the
  // polygon-proven guardrails — observeOnly {P4a,P5,P6} (P4a until the
  // factory-data contract is confirmed live, P5/P6 never file), streak
  // threshold 2, grace 15m, tb: dedup, coverage guard. Requires the
  // SOURCE_GITHUB_TOKEN secret to file (fails loud without it).
  tokenBurnDefender: {
    enabled: true,
    dryRun: false
  },
  tokenBurnAnalyst: {
    enabled: true,
    dryRun: false
  },

  // CI Heal (enable steps of the agentic-workflows README §"CI Heal"):
  // adopted from the kit canonical lane (.github/workflows/factory-ci-heal.yml,
  // kit PR #105) REPLACING the deleted hand-maintained ci-heal.yml — the
  // duplicate died, the coverage stays. ENFORCING (owner decision
  // 2026-12-10: «ci heal должен остаться в боевом режиме»): real issue
  // filing ON. machineAuthor comes from the top-level machineAuthor above.
  // monitored stays default (discover all minus the lane's exclude set —
  // the same discover-all-but-system-lanes semantics the old lane had).
  ciHeal: {
    enabled: true,
    dryRun: false
  },

  // Per-repo safety knobs (configLoader layers: defaults < entry json <
  // THIS patch < config.tokenBurnDefender section). Same values the
  // polygon enforcing trial proved (0.0.5): observe-only P4a/P5/P6, and
  // excludeWorkflows for THIS repo's factory SYSTEM lanes (the lanes that
  // dispatch runs but are not the monitored ai-teammate legs; deepMerge
  // replaces arrays wholesale, so this list wins).
  jobParamPatches: {
    token_burn_defender: {
      customParams: {
        tokenBurnDefender: {
          dryRun: false,
          observeOnly: {
            P4a: true,
            P5: true,
            P6: true
          },
          graceMinutes: 15,
          strikeThreshold: 2,
          evalWindowRuns: 10,
          // OWNER DECISION (2026-12-01, polygon): effectively unbounded —
          // measure the REAL cost of full-window evidence probing. Still
          // guarded against pathology (perPage 100 bounds the run list).
          maxKeysPerTick: 1000,
          excludeWorkflows: [
            'factory-token-burn.yml',
            'machine-sm.yml',
            'factory-sm-kicker.yml',
            'machine-merge.yml',
            'merge-trigger.yml',
            'sm-merge-guard.yml',
            'factory-ci-heal.yml',
            'factory-probe.yml'
          ]
        }
      }
    }
  }
};
