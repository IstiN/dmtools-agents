/**
 * Post PR Review Comments — Dynamic Repository variant (postJSAction)
 *
 * Used by: pr_review_dynamic_repo.json
 *
 * Re-resolves the target repository from the ticket and then runs the
 * standard postPRReviewComments action in the same GraalJS execution, so the
 * resolved targetRepository (repo, baseBranch, workingDir, owner) is in
 * customParams when configLoader.loadProjectConfig() builds the run context.
 *
 * Why a wrapper instead of the direct postJSAction?
 * Each dmtools JS hook is a separate GraalJS invocation; params mutations
 * made in one hook do NOT survive to the next.
 */

var resolveRepo = require('./resolveRepoFromTicket.js');
var dynamicRepoSetup = require('./common/dynamicRepoSetup.js');
var postReview = require('./postPRReviewComments.js');

function action(params) {
    // 1. Re-resolve target repo from ticket summary into params
    resolveRepo.action(params);

    // Strict mode (customParams.requireTargetRepo): same gate as the pre-CLI
    // hook — the leg never started, so there is no review to post, and the
    // default-repository fallback must never receive review comments.
    if (dynamicRepoSetup.targetRepoMissing(params)) {
        console.warn('postPRReviewCommentsDynamicRepo: no target repository resolved — aborting');
        return false;
    }
    // 2. Run standard post-action (inline comments, verdict, ticket updates)
    return postReview.action(params);
}

if (typeof module !== 'undefined') {
    module.exports = { action: action };
}
