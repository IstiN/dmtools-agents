/**
 * figma_reworker — preCliJSAction: fetch the Figma file's review comments and
 * stage them, grouped into threads, for the CLI agent.
 *
 * Runs BEFORE the CLI agent (prompts/figma_reworker_prompt.md). The project
 * config (`.dmtools/config.js` → `agentParamPatches.figma_reworker`) passes the
 * rework target via customParams:
 *
 *   customParams: {
 *     figma: {
 *       designFileKey:   Figma file key / URL to rework when the ticket has no Figma link
 *       includeResolved: true -> also stage threads already marked resolved (default false)
 *       commentsSince:   ISO timestamp; only threads with activity at/after it are staged
 *       maxThreads:      cap on staged threads (default 50, oldest first)
 *     }
 *   }
 *
 * Target file priority: designFileKey -> first Figma URL in the ticket
 * (input/<KEY>/request.md, comments.md). Output files (FIXED paths the prompt
 * and workflow name explicitly):
 *   input/figma_reworker_params.json — resolved launch knobs
 *   input/figma_comments.json        — { status, fileKey, total, threads[] }
 *
 * `status` is `ok`, `no_file` (no target resolvable — the agent resolves it
 * itself) or `fetch_failed` (the agent may retry `figma_get_file_comments`).
 * Never fails the run: the agent handles every non-`ok` status as documented.
 *
 * GraalJS-compatible: var declarations, plain functions, no arrow functions,
 * no template literals, no Node APIs. Globals: file_read, file_write,
 * figma_get_file_comments.
 */

var FIGMA_REWORK_PARAMS_TARGET = 'input/figma_reworker_params.json';
var FIGMA_COMMENTS_TARGET = 'input/figma_comments.json';
var DEFAULT_MAX_THREADS = 50;
var ciAnalystParams = require('./common/ciAnalystParams.js');

function cleanString(value) {
    if (value === null || value === undefined) return '';
    return String(value).trim();
}

function toBoolean(value) {
    if (value === true) return true;
    return cleanString(value).toLowerCase() === 'true';
}

function toPositiveInt(value, fallback) {
    var n = parseInt(value, 10);
    return n > 0 ? n : fallback;
}

/** Figma file key from a design/file/board URL, or a bare key; '' when none. */
function extractFileKey(text) {
    var s = cleanString(text);
    var m = /figma\.com\/(?:file|design|board|proto)\/([A-Za-z0-9]+)/.exec(s);
    if (m) return m[1];
    return /^[A-Za-z0-9]+$/.test(s) ? s : '';
}

function buildReworkParams(customParams) {
    var figma = (customParams && customParams.figma) || {};
    return {
        designFileKey: extractFileKey(figma.designFileKey),
        includeResolved: toBoolean(figma.includeResolved),
        commentsSince: cleanString(figma.commentsSince),
        maxThreads: toPositiveInt(figma.maxThreads, DEFAULT_MAX_THREADS)
    };
}

function tryParse(text) {
    try { return JSON.parse(text); } catch (e) { return undefined; }
}

/** Outermost `[...]` embedded in log noise; '' when absent. */
function embeddedArrayText(text) {
    var start = text.indexOf('[');
    var end = text.lastIndexOf(']');
    return start === -1 || end <= start ? '' : text.slice(start, end + 1);
}

function commentListOf(parsed) {
    if (Array.isArray(parsed)) return parsed;
    return parsed && Array.isArray(parsed.comments) ? parsed.comments : [];
}

function parseComments(raw) {
    if (Array.isArray(raw)) return raw;
    var s = cleanString(raw);
    if (!s) return [];
    var parsed = tryParse(s);
    if (parsed === undefined) parsed = tryParse(embeddedArrayText(s));
    return commentListOf(parsed);
}

function authorOf(comment) {
    var user = comment && comment.user;
    return cleanString(user && (user.handle || user.name || user.email));
}

/** Figma anchors a pinned comment to a node (client_meta.node_id) plus an offset inside it. */
function anchorOf(comment) {
    var meta = (comment && comment.client_meta) || {};
    var offset = meta.node_offset || meta;
    var anchor = { nodeId: cleanString(meta.node_id) };
    if (typeof offset.x === 'number' && typeof offset.y === 'number') {
        anchor.x = offset.x;
        anchor.y = offset.y;
    }
    return anchor;
}

function byCreatedAt(a, b) {
    var x = cleanString(a.created_at);
    var y = cleanString(b.created_at);
    return x < y ? -1 : (x > y ? 1 : 0);
}

/** Epoch millis of an ISO-8601 timestamp (any UTC offset); NaN when unparseable. */
function toMillis(text) {
    return Date.parse(cleanString(text));
}

/** Latest activity in a thread (root or any reply) as epoch millis. */
function lastActivity(root, replies) {
    var last = toMillis(root.created_at);
    for (var i = 0; i < replies.length; i++) {
        var t = toMillis(replies[i].created_at);
        if (t > last) last = t;
    }
    return last;
}

/** Splits the flat comment list into root comments and replies keyed by parent_id. */
function groupComments(comments) {
    var roots = [];
    var repliesByParent = {};
    for (var i = 0; i < comments.length; i++) {
        var c = comments[i];
        if (!c || !c.id) continue;
        var parentId = cleanString(c.parent_id);
        if (!parentId) {
            roots.push(c);
        } else {
            (repliesByParent[parentId] = repliesByParent[parentId] || []).push(c);
        }
    }
    roots.sort(byCreatedAt);
    return { roots: roots, repliesByParent: repliesByParent };
}

function isStaged(root, replies, opts) {
    if (cleanString(root.resolved_at) && !opts.includeResolved) return false;
    var since = toMillis(opts.commentsSince);
    return isNaN(since) || lastActivity(root, replies) >= since;
}

function toReply(reply) {
    return { id: String(reply.id), author: authorOf(reply), createdAt: cleanString(reply.created_at), message: cleanString(reply.message) };
}

function toThread(root, replies) {
    var anchor = anchorOf(root);
    var thread = {
        id: String(root.id),
        nodeId: anchor.nodeId,
        author: authorOf(root),
        createdAt: cleanString(root.created_at),
        resolved: !!cleanString(root.resolved_at),
        message: cleanString(root.message),
        replies: replies.map(toReply)
    };
    if (anchor.x !== undefined) {
        thread.x = anchor.x;
        thread.y = anchor.y;
    }
    return thread;
}

/**
 * Groups the flat Figma comment list into threads (root comment + replies by
 * parent_id) and applies the includeResolved / commentsSince / maxThreads knobs.
 */
function buildThreads(comments, options) {
    var opts = options || {};
    var maxThreads = toPositiveInt(opts.maxThreads, DEFAULT_MAX_THREADS);
    var grouped = groupComments(comments);
    var threads = [];
    for (var i = 0; i < grouped.roots.length; i++) {
        var root = grouped.roots[i];
        var replies = (grouped.repliesByParent[root.id] || []).slice().sort(byCreatedAt);
        if (isStaged(root, replies, opts)) threads.push(toThread(root, replies));
    }
    return { total: grouped.roots.length, truncated: threads.length > maxThreads, threads: threads.slice(0, maxThreads) };
}

function readInputText(inputFolderPath, name) {
    try {
        var text = file_read({ path: inputFolderPath + '/' + name });
        return text === null || text === undefined ? '' : String(text);
    } catch (e) {
        return '';
    }
}

/** First Figma file key found in the ticket's staged request/comments; '' when none. */
function findTicketFileKey(inputFolderPath) {
    if (!inputFolderPath) return '';
    var names = ['request.md', 'comments.md'];
    for (var i = 0; i < names.length; i++) {
        var m = /figma\.com\/(?:file|design|board|proto)\/[A-Za-z0-9]+/.exec(readInputText(inputFolderPath, names[i]));
        if (m) return extractFileKey(m[0]);
    }
    return '';
}

function stageComments(result) {
    file_write({ path: FIGMA_COMMENTS_TARGET, content: JSON.stringify(result, null, 2) + '\n' });
}

function emptyResult(status, fileKey, extra) {
    return Object.assign({ status: status, fileKey: fileKey, total: 0, truncated: false, threads: [] }, extra || {});
}

/** Fetches and groups the file's comments; a failed fetch is staged as `fetch_failed`, never thrown. */
function fetchResult(fileKey, reworkParams) {
    try {
        var built = buildThreads(parseComments(figma_get_file_comments(fileKey)), reworkParams);
        console.log('figma_reworker: staged ' + built.threads.length + ' comment thread(s) of ' + built.total + ' for file ' + fileKey);
        return { status: 'ok', fileKey: fileKey, total: built.total, truncated: built.truncated, threads: built.threads };
    } catch (e) {
        console.warn('figma_reworker: figma_get_file_comments failed (' + e + ') — agent may retry');
        return emptyResult('fetch_failed', fileKey, { error: cleanString(e && e.message ? e.message : e) });
    }
}

/** Folder with the staged ticket files: params itself, or jobParams when the engine nests them. */
function inputFolderOf(params) {
    var p = params || {};
    var actual = p.jobParams && !p.inputFolderPath ? p.jobParams : p;
    return actual.inputFolderPath;
}

function action(params) {
    var custom = ciAnalystParams.resolveCustomParams(params, typeof customParams !== 'undefined' ? customParams : undefined);
    var reworkParams = buildReworkParams(custom);
    var fileKey = reworkParams.designFileKey || findTicketFileKey(inputFolderOf(params));
    reworkParams.fileKey = fileKey;
    file_write({ path: FIGMA_REWORK_PARAMS_TARGET, content: JSON.stringify(reworkParams, null, 2) + '\n' });

    if (fileKey) {
        stageComments(fetchResult(fileKey, reworkParams));
    } else {
        stageComments(emptyResult('no_file', ''));
        console.log('figma_reworker: no Figma file resolvable from customParams/ticket — agent must resolve it');
    }
    return true;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        action: action,
        buildReworkParams: buildReworkParams,
        buildThreads: buildThreads,
        parseComments: parseComments,
        extractFileKey: extractFileKey,
        FIGMA_REWORK_PARAMS_TARGET: FIGMA_REWORK_PARAMS_TARGET,
        FIGMA_COMMENTS_TARGET: FIGMA_COMMENTS_TARGET
    };
}
