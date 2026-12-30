/**
 * gh-1632: merge-train combined-rework context — input/train_members.md.
 *
 * A rework leg on the TRAIN PR (ai/train-* head or merge_train label) fixes
 * a CROSS-PR seam: the input folder must name every frozen member PR and
 * carry its diff, so the agent never touches member branches blindly.
 * Non-fatal by contract — a missing manifest or a failed member probe skips
 * the file (the standard rework context still runs).
 *
 * Extracted from preCliReworkSetup.js (the module-size pin forced the split:
 * the train context is the only merge-train-aware piece of the rework setup).
 * GraalJS: var only, load-time requires (gh-823).
 */

'use strict';

var mergeTrain = require('./mergeTrain.js');
var gitOps = require('../common/gitOps.js');

function isTrainReworkPr(prDetails) {
    return mergeTrain.isTrainBranch(prDetails && prDetails.head && prDetails.head.ref) ||
        mergeTrain.isTrainPr({ labels: (prDetails && prDetails.labels) || [] });
}

/** One member's live title, probed through the SCM (non-fatal). */
function probeMemberTitle(scm, m, titleByPr) {
    try {
        if (scm && typeof scm.getPr === 'function') {
            var d = scm.getPr(m.pr);
            if (d && d.title) titleByPr[m.pr] = d.title;
        }
    } catch (eT) {
        console.warn('train member #' + m.pr + ' title probe failed (non-fatal):', eT.message || eT);
    }
}

/** One member's diff, probed through the github_get_pr_diff_text tool (non-fatal). */
function probeMemberDiff(repoInfo, m, diffByPr) {
    try {
        if (typeof github_get_pr_diff_text === 'function' && repoInfo) {
            diffByPr[m.pr] = github_get_pr_diff_text({
                workspace: repoInfo.owner,
                repository: repoInfo.repo,
                pullRequestId: String(m.pr)
            });
        }
    } catch (eD) {
        console.warn('train member #' + m.pr + ' diff probe failed (non-fatal):', eD.message || eD);
    }
}

function collectTrainMembers(repoInfo, members, scm) {
    var collected = { titleByPr: {}, diffByPr: {} };
    (members || []).forEach(function (m) {
        probeMemberTitle(scm, m, collected.titleByPr);
        probeMemberDiff(repoInfo, m, collected.diffByPr);
    });
    return collected;
}

function writeTrainMembersContext(inputFolder, scm, prDetails, failedChecks, repoInfo) {
    if (!isTrainReworkPr(prDetails)) return null;
    var members = mergeTrain.parseManifestFromBody(prDetails.body);
    if (!members || !members.length) {
        console.warn('⚠️ train PR #' + prDetails.number + ' carries no parseable merge-train manifest — train_members.md skipped');
        return null;
    }
    var collected = collectTrainMembers(repoInfo, members, scm);
    var md = mergeTrain.trainMembersMarkdown(members, {
        trainPr: prDetails.number,
        failingJobs: (failedChecks || []).map(function (c) { return c && c.name; }).filter(function (n) { return !!n; }),
        diffByPr: collected.diffByPr,
        titleByPr: collected.titleByPr
    });
    gitOps.writeInputFile(
        inputFolder + '/train_members.md',
        md,
        'train_members.md (merge-train member context — gh-1632)'
    );
    console.log('✅ train_members.md written — ' + members.length + ' member PR(s) frozen behind in_merge_train');
    return md;
}

/**
 * The action() call site: any context failure logs a warning and moves on
 * (non-fatal by contract — the standard rework context still runs).
 */
function writeTrainMembersContextSafe(inputFolder, scm, prDetails, failedChecks, repoInfo) {
    try {
        return writeTrainMembersContext(inputFolder, scm, prDetails, failedChecks, repoInfo);
    } catch (eTrainCtx) {
        console.warn('⚠️ train_members.md context failed (non-fatal):', eTrainCtx.message || eTrainCtx);
        return null;
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        isTrainReworkPr: isTrainReworkPr,
        collectTrainMembers: collectTrainMembers,
        writeTrainMembersContext: writeTrainMembersContext,
        writeTrainMembersContextSafe: writeTrainMembersContextSafe
    };
}
