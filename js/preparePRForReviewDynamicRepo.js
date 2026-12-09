/**
 * Prepare PR for Review — Dynamic Repository variant (preCliJSAction)
 *
 * Used by: pr_review_dynamic_repo.json
 *
 * Thin wrapper: resolveRepoFromTicket + .dmtools-target-workingdir marker +
 * preparePRForReview run inside ONE GraalJS hook via the shared
 * js/common/dynamicRepoSetup.js (params mutations do not survive across hooks),
 * so the resolved targetRepository is already in customParams when
 * configLoader.loadProjectConfig() is called inside preparePRForReview.
 *
 * Strict mode (customParams.requireTargetRepo): when no repository resolves
 * from the ticket the leg stops and the ticket is notified — it must not
 * review against the project default repository.
 */

var dynamicRepoSetup = require('./common/dynamicRepoSetup.js');
var dynamicRepoNotify = require('./common/dynamicRepoNotify.js');
var prepareReview   = require('./preparePRForReview.js');

function action(params) {
    var result = dynamicRepoSetup.action(params, prepareReview.action, 'preparePRForReviewDynamicRepo');
    if (result && result.aborted === 'noTargetRepo') {
        dynamicRepoNotify.postNoTargetRepoComment(params);
        return false;
    }
    return result;
}

if (typeof module !== 'undefined') {
    module.exports = { action: action };
}
