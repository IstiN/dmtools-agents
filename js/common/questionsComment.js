/**
 * Questions-as-comment mode (jira.questionsMode: 'comment').
 *
 * Default mode ('subtasks'): story_questions creates one [Q] sub-task per question and
 * po_refinement / story_ba_check work on those sub-tasks.
 *
 * Comment mode: story_questions posts ONE comment on the story with every question and its
 * recommended decision. A human replies in comments and then adds the labels.QUESTIONS_ANSWERED
 * label. story_ba_check waits for that label, and later agents read the comment and the
 * replies through existing_questions.json (fetchQuestionsToInput).
 */

var MARKER = 'h3. Open questions and recommended answers';
// Agent-posted comments that are not human replies: headings and token usage lines.
var AGENT_COMMENT = /^\s*(h3\.\s|\[[\w-]+\]:\s*\{)/;

function isCommentMode(projectConfig) {
    var jira = projectConfig && projectConfig.jira;
    return Boolean(jira) && jira.questionsMode === 'comment';
}

/** Label that releases the questions gate; falls back when a project replaces `labels`. */
function answeredLabel(projectConfig) {
    return (projectConfig && projectConfig.labels && projectConfig.labels.QUESTIONS_ANSWERED) || 'questions_answered';
}

/** items: [{ title, body }] */
function buildQuestionsComment(items, answeredLabel) {
    var lines = [MARKER, '',
        'Reply in a comment below. Add the label {{' + answeredLabel + '}} when you are done, ' +
        'and the flow continues. Unanswered questions use the recommendation.', ''];
    items.forEach(function (item, i) {
        lines.push('h4. ' + (i + 1) + '. ' + item.title, '', String(item.body || '').trim(), '');
    });
    return lines.join('\n').trim();
}

function createdTime(c) {
    var t = Date.parse(c && c.created);
    return isFinite(t) ? t : null;
}

/** Oldest first. Comments without a parsable timestamp keep their list order. */
function oldestFirst(comments) {
    var list = (Array.isArray(comments) ? comments : []).map(function (c, i) { return { c: c, i: i }; });
    list.sort(function (a, b) {
        var ta = createdTime(a.c);
        var tb = createdTime(b.c);
        return ta !== null && tb !== null && ta !== tb ? ta - tb : a.i - b.i;
    });
    return list.map(function (x) { return x.c; });
}

/**
 * The latest questions comment and the human replies posted after it.
 * @returns {{questions: Object|null, replies: Object[]}}
 */
function splitThread(comments) {
    var ordered = oldestFirst(comments);
    var at = -1;
    ordered.forEach(function (c, i) {
        if (c && typeof c.body === 'string' && c.body.indexOf(MARKER) === 0) at = i;
    });
    if (at < 0) return { questions: null, replies: [] };
    var replies = ordered.slice(at + 1).filter(function (c) {
        return c && typeof c.body === 'string' && c.body.trim() && !AGENT_COMMENT.test(c.body);
    });
    return { questions: ordered[at], replies: replies };
}

function hasLabel(ticket, label) {
    return ((ticket && ticket.labels) || []).indexOf(label) >= 0;
}

module.exports = {
    MARKER: MARKER,
    isCommentMode: isCommentMode,
    answeredLabel: answeredLabel,
    buildQuestionsComment: buildQuestionsComment,
    splitThread: splitThread,
    hasLabel: hasLabel
};
