/**
 * Autopilot executor — js/sm/autopilotRunner.js (gh-1636).
 *
 * The transport half of the `enroll_autopilot_pr` localAction: it probes
 * the PR's machine marker + the arm timeline, runs the
 * `autopilotEnrollSequence` decision (js/common/autopilot.js) and
 * executes the steps (marker comment post, assignee add, label removal).
 * The decision is PURE and unit-tested; this file is transport only.
 */
'use strict';

var autopilotModule = require('../common/autopilot.js');
var trustedActorsModule = require('../common/trustedActors.js');

function cliText(res) {
  return String(res && (res.output || res.stdout) || res || '');
}

function parseCommentsArray(raw) {
  if (!raw) {
    return [];
  }
  var parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (Array.isArray(parsed)) {
    return parsed;
  }
  return parsed.comments || parsed.items || [];
}

function autopilotMarker(deps, repoInfo, prNumber, machineLogins) {
  try {
    var list = parseCommentsArray(deps.getPrComments(repoInfo, prNumber));
    return autopilotModule.parseAutopilotMarker(list, machineLogins);
  } catch (e) {
    deps.warn('  ⚠️  autopilot marker probe failed (fail closed): ' + (e.message || e));
    return null;
  }
}

// The arm-event probe: the trusted-actors timeline replay over the
// trigger label (latestLabelArmEvent — an unlabeled-last sequence reads
// not armed; a re-label by another actor surfaces THEIR login).
function autopilotArmEvent(deps, repoInfo, prNumber, label) {
  try {
    var res = deps.exec({
      command: guestTransplantListEventsCommand(repoInfo, prNumber)
    });
    return trustedActorsModule.latestLabelArmEvent(cliText(res), [label]);
  } catch (e) {
    deps.warn('  ⚠️  autopilot arm-event probe failed (fail closed): ' + (e.message || e));
    return null;
  }
}

function guestTransplantListEventsCommand(repoInfo, prNumber) {
  return 'gh api repos/' + repoInfo.owner + '/' + repoInfo.repo + '/issues/' +
    String(prNumber) + '/events --paginate';
}

function applyCommentStep(deps, repoInfo, s, dry) {
  if (dry) {
    deps.log('  🧪 [dry] would post the autopilot marker on PR #' + s.prNumber);
    return;
  }
  deps.tracker.postComment(s.prNumber, s.text);
  deps.log('  🤖 autopilot marker stamped on PR #' + s.prNumber);
}

function applyAddAssigneeStep(deps, repoInfo, s, dry) {
  if (dry) {
    deps.log('  🧪 [dry] would assign ' + s.assignee + ' on PR #' + s.prNumber);
    return;
  }
  deps.exec({
    command: autopilotModule.buildAddAssigneeCommand(repoInfo.owner, repoInfo.repo, s.prNumber, s.assignee)
  });
  deps.log('  🤖 ' + s.assignee + ' assigned on PR #' + s.prNumber);
}

function applyRemoveLabelStep(deps, repoInfo, s, dry) {
  if (dry) {
    deps.log('  🧪 [dry] would remove ' + s.label + ' on PR #' + s.prNumber);
    return;
  }
  deps.tracker.removeLabel(s.prNumber, s.label);
  deps.log('  🤖 ' + s.label + ' removed on PR #' + s.prNumber + ' (disenrolled)');
}

function applyStep(deps, repoInfo, s, dry) {
  if (s.op === 'comment') return applyCommentStep(deps, repoInfo, s, dry);
  if (s.op === 'add_assignee') return applyAddAssigneeStep(deps, repoInfo, s, dry);
  if (s.op === 'remove_label') return applyRemoveLabelStep(deps, repoInfo, s, dry);
  deps.warn('  ⚠️  unknown autopilot step: ' + s.op);
}

// Returns true when the tick consumed the item (steps ran, or a
// decision consumed the enrollment slot); false = no action.
function enrollAutopilotPrAction(deps, repoInfo, ticket, cfg, machineLogins, trustedActors) {
  var prNumber = ticket.prNumber;
  var marker = autopilotMarker(deps, repoInfo, prNumber, machineLogins);
  var seq = autopilotModule.autopilotEnrollSequence({
    cfg: cfg,
    source: {
      prNumber: prNumber,
      labels: ticket.labels || [],
      state: ticket.pr && ticket.pr.state ? ticket.pr.state : ticket.state
    },
    armEvent: autopilotArmEvent(deps, repoInfo, prNumber, cfg.label),
    trustedActors: Array.isArray(trustedActors) ? trustedActors : undefined,
    machineLogins: machineLogins,
    assignee: Array.isArray(machineLogins) && machineLogins.length ? machineLogins[0] : null,
    marker: marker
  });
  deps.log('  🤖 ' + seq.audit);
  if (!seq.steps || !seq.steps.length) {
    return seq.decision === 'noop';
  }
  for (var i = 0; i < seq.steps.length; i++) {
    try {
      applyStep(deps, repoInfo, seq.steps[i], deps.dry === true);
    } catch (e) {
      deps.error('  ❌ autopilot step ' + seq.steps[i].op + ' failed for pr-' + prNumber + ': ' + (e.message || e));
      return false;
    }
  }
  return true;
}

module.exports = {
  enrollAutopilotPrAction: enrollAutopilotPrAction
};
