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
 */

var dynamicRepoSetup = require('./common/dynamicRepoSetup.js');
var prepareReview   = require('./preparePRForReview.js');

function action(params) {
    return dynamicRepoSetup.action(params, prepareReview.action, 'preparePRForReviewDynamicRepo');
}

if (typeof module !== 'undefined') {
    module.exports = { action: action };
}
