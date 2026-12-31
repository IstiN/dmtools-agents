/**
 * Verdict-aware and in-flight-aware `unarm_validation` localAction handler —
 * js/sm/unarmValidation.js.
 *
 * Extracted from `js/sm/prVerdictAndSweepActions.js` to keep module size well
 * below the 500-line / 40-function cap while adding pre-approval in-flight
 * starvation protection (live incident: flutter_agent_harness#2876 had its
 * 45-minute validation CI killed and restarted 5x in 20h by sibling merges).
 */
'use strict';

function probeUnarmHeadState(deps, rule, repoInfo, ticket) {
  var uHead = (ticket.pr && ticket.pr.headSha) || ticket.headSha;
  if (!uHead) {
    return null;
  }
  var uCiWf = rule.ciWorkflow || (deps.jobParams || {}).ciWorkflow || 'quality.yml';
  return deps.probeDispatchedState(repoInfo, uCiWf, uHead) || null;
}

function hasStickyApprovalLabel(ticket) {
  var labels = ticket && ticket.labels;
  return Array.isArray(labels) && labels.indexOf('pr_approved') !== -1;
}

function shouldDeferPreApprovalInFlightUnarm(uProbe, ticket) {
  if (!uProbe || !uProbe.active || uProbe.green) {
    return false;
  }
  return !hasStickyApprovalLabel(ticket);
}

function recordSkippedTicketKey(skippedKeys, key) {
  if (Array.isArray(skippedKeys)) {
    skippedKeys.push(key);
  }
}

function stripAndMaybeLatchValidated(deps, repoInfo, prNumber, key, uGreen) {
  var tr = deps.githubTracker(repoInfo);
  tr.removeLabel(prNumber, 'ai_validating');
  if (uGreen) {
    tr.addLabel(prNumber, 'ai_validated');
  }
  deps.dropOpenPrsCache(repoInfo);
  deps.log(uGreen
    ? '  🔓 ' + key + ' BEHIND strip — head validation green, ai_validated latched (verdict consumed, no re-dispatch — gh-751)'
    : '  🔓 ' + key + ' unarmed (validated head went stale) — refresh + re-validate follows');
}

function handleUnarmValidationAction(deps, rule, repoInfo, ticket, key, processedKeys, skippedKeys) {
  try {
    var uProbe = probeUnarmHeadState(deps, rule, repoInfo, ticket);
    if (shouldDeferPreApprovalInFlightUnarm(uProbe, ticket)) {
      deps.log('  ⏳ ' + key + ' BEHIND strip deferred — pre-approval validation is still in flight on the head (lets CI finish for ai_validated / fail-validation instead of starving long suites)');
      recordSkippedTicketKey(skippedKeys, key);
      return;
    }
    stripAndMaybeLatchValidated(deps, repoInfo, ticket.prNumber, key, !!(uProbe && uProbe.green));
    processedKeys.push(key);
  } catch (e) {
    deps.error('  ❌ unarm_validation failed for ' + key + ': ' + (e.message || e));
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    shouldDeferPreApprovalInFlightUnarm: shouldDeferPreApprovalInFlightUnarm,
    handleUnarmValidationAction: handleUnarmValidationAction
  };
}
