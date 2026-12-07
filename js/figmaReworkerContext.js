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

function parseComments(raw) {
    if (Array.isArray(raw)) return raw;
    var s = cleanString(raw);
    if (!s) return [];
    var parsed;
    try { parsed = JSON.parse(s); } catch (e) {
        var start = s.indexOf('[');
        var end = s.lastIndexOf(']');
        if (start === -1 || end <= start) return [];
        try { parsed = JSON.parse(s.slice(start, end + 1)); } catch (e2) { return []; }
    }
    if (Array.isArray(parsed)) return parsed;
    return parsed && Array.isArray(parsed.comments) ? parsed.comments : [];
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

/** Latest activity in a thread (root or any reply) — ISO strings compare lexicographically. */
function lastActivity(root, replies) {
    var last = cleanString(root.created_at);
    for (var i = 0; i < replies.length; i++) {
        var t = cleanString(replies[i].created_at);
        if (t > last) last = t;
    }
    return last;
}

/**
 * Groups the flat Figma comment list into threads (root comment + replies by
 * parent_id) and applies the includeResolved / commentsSince / maxThreads knobs.
 */
function buildThreads(comments, options) {
    var opts = options || {};
    var maxThreads = toPositiveInt(opts.maxThreads, DEFAULT_MAX_THREADS);
    var since = cleanString(opts.commentsSince);
    var roots = [];
    var repliesByParent = {};
    var i;
    for (i = 0; i < comments.length; i++) {
        var c = comments[i];
        if (!c || !c.id) continue;
        var parentId = cleanString(c.parent_id);
        if (parentId) {
            (repliesByParent[parentId] = repliesByParent[parentId] || []).push(c);
        } else {
            roots.push(c);
        }
    }
    roots.sort(byCreatedAt);

    var threads = [];
    for (i = 0; i < roots.length; i++) {
        var root = roots[i];
        var replies = (repliesByParent[root.id] || []).slice().sort(byCreatedAt);
        var resolved = !!cleanString(root.resolved_at);
        if (resolved && !opts.includeResolved) continue;
        if (since && lastActivity(root, replies) < since) continue;
        var anchor = anchorOf(root);
        var thread = {
            id: String(root.id),
            nodeId: anchor.nodeId,
            author: authorOf(root),
            createdAt: cleanString(root.created_at),
            resolved: resolved,
            message: cleanString(root.message),
            replies: replies.map(function (r) {
                return { id: String(r.id), author: authorOf(r), createdAt: cleanString(r.created_at), message: cleanString(r.message) };
            })
        };
        if (anchor.x !== undefined) {
            thread.x = anchor.x;
            thread.y = anchor.y;
        }
        threads.push(thread);
    }
    return { total: roots.length, truncated: threads.length > maxThreads, threads: threads.slice(0, maxThreads) };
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

function action(params) {
    var actual = (params && params.jobParams && !params.inputFolderPath) ? params.jobParams : (params || {});
    var custom = ciAnalystParams.resolveCustomParams(params, typeof customParams !== 'undefined' ? customParams : undefined);
    var reworkParams = buildReworkParams(custom);
    var fileKey = reworkParams.designFileKey || findTicketFileKey(actual.inputFolderPath);
    reworkParams.fileKey = fileKey;
    file_write({ path: FIGMA_REWORK_PARAMS_TARGET, content: JSON.stringify(reworkParams, null, 2) + '\n' });

    if (!fileKey) {
        stageComments({ status: 'no_file', fileKey: '', total: 0, truncated: false, threads: [] });
        console.log('figma_reworker: no Figma file resolvable from customParams/ticket — agent must resolve it');
        return true;
    }
    try {
        var built = buildThreads(parseComments(figma_get_file_comments(fileKey)), reworkParams);
        stageComments({ status: 'ok', fileKey: fileKey, total: built.total, truncated: built.truncated, threads: built.threads });
        console.log('figma_reworker: staged ' + built.threads.length + ' comment thread(s) of ' + built.total + ' for file ' + fileKey);
    } catch (e) {
        stageComments({ status: 'fetch_failed', fileKey: fileKey, error: cleanString(e && e.message ? e.message : e), total: 0, truncated: false, threads: [] });
        console.warn('figma_reworker: figma_get_file_comments failed (' + e + ') — agent may retry');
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
