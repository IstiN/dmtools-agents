/**
 * gh-155 / dmtools-agents#1555 — the orphaned ai_reviewing carrier sweep
 * (sweep-stale-reviewing localAction). Extracted into its own module to keep
 * prVerdictAndSweepActions.js under its module-size pin (the reviewCarrier.js
 * extraction pattern).
 *
 * The review in-progress carrier ai_reviewing (gh-1540: stamped at leg start
 * by preparePRForReview, cleared only by the leg's own verdict / missing-data
 * / catch exits — reviewCarrier.js) permanently starves a PR when the leg's
 * RUN dies outside those paths (runner kill, SIGINT, concurrency cancel):
 * every review arming rule skips on the carrier (sm_github.json
 * review-on-label / review-after-dev / review-external-once notLabels) and
 * the naked-PR sweep refuses to re-arm under it. Live incident: external PR
 * flutter_agent_harness#2469 sat 8h with agent:review armed, review slots
 * free, and zero review legs since 17:40 UTC 2026-11-28 — the last review
 * dispatch was cancelled and the stamp outlived it.
 *
 * The cure mirrors sweep-stale-validating's guards and is deliberately
 * conservative: fires only on a PR carrying the orphaned ai_reviewing
 * carrier (the rule query — gh-1558: ai_reviewing ALONE, the carrier is the
 * scope; the arm label is irrelevant to both match and safety) whose head's
 * newest ai-teammate.yml dispatch (rule.ciWorkflow) is COMPLETED and older
 * than rule.staleMinutes (default 30 — review legs run 10-30 min and a fresh
 * completion may still be settling its verdict flow). A live leg (run in
 * progress) and a run-list blind spot (no runs visible — a leg dispatched
 * seconds ago) both SKIP, so this sweep can never defeat the gh-1540 in-tick
 * dispatch latch. Unlike the validation twin, a CANCELLED run counts as
 * concluded (a killed leg is exactly the orphan case; the rerun-cancelled
 * rules own validation cancels) and — gh-1558 cancel-awareness — cures with
 * NO staleMinutes wait: a killed leg has no verdict flow that could still
 * be settling. On cure: ai_reviewing comes off the PR and
 * the linked issue (the carrier stamps both anchors), agent:review stays —
 * review-on-label consumes the arm on the next tick. No dispatches, no
 * verdict labels touched.
 */
'use strict';

var reviewCarrierModule = require('../common/reviewCarrier.js');

var SWEEP_LOG_TAG = ' review sweep: ';

function headOf(ticket) {
    return (ticket.pr && ticket.pr.headSha) || ticket.headSha;
}

function branchOf(ticket) {
    return ticket.branch || (ticket.pr && ticket.pr.branch) || '';
}

function linkedIssueOf(ticket) {
    return reviewCarrierModule.branchLinkedIssueNumber(branchOf(ticket));
}

function staleMinutesOf(rule) {
    return typeof rule.staleMinutes === 'number' && rule.staleMinutes > 0 ? rule.staleMinutes : 30;
}

function newestDispatchedRun(rProbe) {
    return rProbe ? rProbe.newest : null;
}

// Null = cure; a string = the skip reason (every skip keeps the gh-1540
// in-flight skip intact — see the module doc).
// gh-1558 cancel-awareness: a CANCELLED conclusion cures IMMEDIATELY — the
// freshness wait exists because a fresh completion "may still be settling
// its verdict flow", but a KILLED leg has no verdict flow to settle (its
// catch never ran — that is exactly the orphan). The fah#2469 carrier sat
// 13h; staleMinutes of pure dead time per cancelled leg buys nothing.
function reviewSweepSkipReason(rRun, staleMin) {
    if (!rRun) return 'no dispatched run visible on the head — carrier stays (list-lag safe)';
    if (rRun.status !== 'completed') return 'live review leg on the head — carrier stays';
    if (rRun.conclusion === 'cancelled') return null;
    var done = Date.parse(rRun.updated_at || rRun.created_at || '');
    var fresh = isNaN(done) || Date.now() - done <= staleMin * 60 * 1000;
    if (fresh) return 'concluded run is fresh — carrier stays (verdict flow may still be settling)';
    return null;
}

// The cure log must state TRUE facts (the fah#2469 forensics read sweep
// logs): a cancelled leg cured this tick is NOT "concluded 30+ min ago" —
// its line names the cancellation and the run's real age (gh-1558 NIT).
function runConcludedAgoText(rRun) {
    var done = Date.parse(rRun.updated_at || rRun.created_at || '');
    if (isNaN(done)) return 'just now';
    return Math.max(0, Math.round((Date.now() - done) / 60000)) + ' min ago';
}

function sweepCarrierLine(key, rRun, staleMin) {
    var conclusion = (rRun && rRun.conclusion === 'cancelled')
        ? 'cancelled ' + runConcludedAgoText(rRun) + ' — killed legs cure immediately per gh-1558'
        : 'concluded ' + staleMin + '+ min ago, never reached a verdict path';
    return '  🧹 ' + key + ' orphaned ai_reviewing carrier swept (review run ' + (rRun.id || '') +
        ' ' + conclusion + ') — agent:review arm re-consumable next tick (#155)';
}

function handleSweepStaleReviewingAction(deps, rule, repoInfo, ticket, key, processedKeys) {
    try {
        var rWf = rule.ciWorkflow || (deps.jobParams || {}).ciWorkflow || 'ai-teammate.yml';
        var rRun = newestDispatchedRun(deps.probeDispatchedState(repoInfo, rWf, headOf(ticket)));
        var staleMin = staleMinutesOf(rule);
        var skip = reviewSweepSkipReason(rRun, staleMin);
        if (skip) {
            deps.log('  ⏭️  ' + key + SWEEP_LOG_TAG + skip);
            return false;
        }
        var rTracker = deps.githubTracker(repoInfo);
        rTracker.removeLabel(ticket.prNumber, 'ai_reviewing');
        var rLinked = linkedIssueOf(ticket);
        if (rLinked) {
            rTracker.removeLabel(rLinked, 'ai_reviewing');
        }
        deps.dropOpenPrsCache(repoInfo);
        deps.log(sweepCarrierLine(key, rRun, staleMin));
        processedKeys.push(key);
    } catch (e) {
        deps.error('  ❌ sweep_stale_reviewing failed for ' + key + ': ' + (e.message || e));
    }
    return false;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        reviewSweepSkipReason: reviewSweepSkipReason,
        handleSweepStaleReviewingAction: handleSweepStaleReviewingAction
    };
}
