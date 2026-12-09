/**
 * Ticket notification for a dynamic-repository strict-mode abort.
 *
 * The gate itself lives in js/common/dynamicRepoSetup.js (targetRepoMissing),
 * which stays dependency-free so every dynamic-repo agent can load it. This
 * module owns the side effect — posting the tracker comment — and is
 * required only by the wrappers that opt into strict mode.
 */

var branchSetup = require('./branchSetup.js');
var commentMarkup = require('./commentMarkup.js');
var configLoader = require('../configLoader.js');
var trackersModule = require('./trackers.js');

/** Ticket comment explaining a strict-mode abort (tracker markup by ticket key). */
function buildNoTargetRepoComment(ticketKey) {
    var markup = commentMarkup.forTicket(ticketKey);
    return markup.h(3, '⚠️ Target Repository Not Resolved') + '\n\n' +
        'This ticket names no target repository, so the dynamic-repository action ' +
        'was not started: running it against the project default repository ' +
        'could act on the wrong repository.\n\n' +
        'Please ensure:\n' +
        '* The ticket summary starts with a ' + markup.bold('[repo-name]') + ' tag matching an entry in the repositories file\n\n' +
        '_Set ' + markup.inline('customParams.requireTargetRepo') + ' to ' + markup.inline('false') +
        ' to fall back to the project default repository instead._';
}

/** The ticket a strict abort is reported on; null for PR-anchored runs. */
function ticketKeyOf(params) {
    return (params && params.ticket && params.ticket.key) || null;
}

/** True when the run must stay side-effect free. */
function isSilentRun(params, ticketKey) {
    return branchSetup.isDryRunParams(params) || !ticketKey;
}

/** Tracker for the run's project config (configLoader + tracker provider). */
function createTrackerFor(params) {
    var config = configLoader.loadProjectConfig(params.jobParams || params);
    return trackersModule.createTracker(config,
        (params.jobParams && params.jobParams.customParams) || params.customParams || {});
}

/**
 * Posts the strict-mode comment best-effort; never in dryRun, never throws.
 * A tracker/config failure is swallowed — the abort decision is already made
 * and reporting must not fail the leg a second time.
 */
function postNoTargetRepoComment(params) {
    var ticketKey = ticketKeyOf(params);
    if (isSilentRun(params, ticketKey)) return;
    try {
        createTrackerFor(params).postComment(ticketKey, buildNoTargetRepoComment(ticketKey));
        console.log('dynamicRepoNotify: posted the no-target-repo comment on ' + ticketKey);
    } catch (e) {
        console.warn('dynamicRepoNotify: could not post the no-target-repo comment (non-fatal):', e);
    }
}

if (typeof module !== 'undefined') {
    module.exports = {
        buildNoTargetRepoComment: buildNoTargetRepoComment,
        ticketKeyOf: ticketKeyOf,
        isSilentRun: isSilentRun,
        createTrackerFor: createTrackerFor,
        postNoTargetRepoComment: postNoTargetRepoComment
    };
}
