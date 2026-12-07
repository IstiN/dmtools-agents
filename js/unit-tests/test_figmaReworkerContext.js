/**
 * Unit tests for js/figmaReworkerContext.js — fetches Figma review comments,
 * groups them into threads and stages them for the CLI agent.
 */

var FILE_URL = 'https://www.figma.com/design/AbC123xyz/My-File?node-id=1-2';

function comment(id, message, extra) {
    return Object.assign({
        id: id,
        message: message,
        created_at: '2025-01-0' + id + 'T10:00:00Z',
        user: { handle: 'alice' },
        parent_id: '',
        resolved_at: null,
        client_meta: { node_id: '12:34', node_offset: { x: 5, y: 7 } }
    }, extra || {});
}

/** Runs action() with mocked globals; returns the staged files by path. */
function runAction(opts) {
    var writes = {};
    var calls = [];
    var mod = loadModule('js/figmaReworkerContext.js', makeRequire({}), {
        customParams: opts.customParams,
        file_read: function (o) {
            var p = o && (o.path || o);
            if (p && p.indexOf('.dmtools/config') !== -1) return null;
            return opts.files && opts.files[p] !== undefined ? opts.files[p] : null;
        },
        file_write: function (w) { writes[w.path] = w.content; },
        figma_get_file_comments: function (href) {
            calls.push(href);
            if (opts.fetchError) throw new Error(opts.fetchError);
            return opts.fetchResult;
        }
    });
    var result = mod.action(opts.params || {});
    return {
        result: result,
        calls: calls,
        params: JSON.parse(writes['input/figma_reworker_params.json']),
        comments: JSON.parse(writes['input/figma_comments.json'])
    };
}

suite('figmaReworkerContext', function () {

    test('extractFileKey handles design/file URLs, bare keys and garbage', function () {
        var mod = loadModule('js/figmaReworkerContext.js', makeRequire({}), {});
        assert.equal(mod.extractFileKey(FILE_URL), 'AbC123xyz');
        assert.equal(mod.extractFileKey('https://www.figma.com/file/Key9/x'), 'Key9');
        assert.equal(mod.extractFileKey(' Key9 '), 'Key9');
        assert.equal(mod.extractFileKey('not a key!'), '');
        assert.equal(mod.extractFileKey(null), '');
    });

    test('buildThreads groups replies under their root, sorted, and skips resolved threads', function () {
        var mod = loadModule('js/figmaReworkerContext.js', makeRequire({}), {});
        var built = mod.buildThreads([
            comment('3', 'later root', { client_meta: {} }),
            comment('1', 'make it blue'),
            comment('2', 'agreed', { parent_id: '1', user: { handle: 'bob' } }),
            comment('4', 'old thread', { resolved_at: '2025-01-05T00:00:00Z' }),
            comment('5', 'orphan reply', { parent_id: '999' })
        ]);

        assert.equal(built.total, 3);
        assert.equal(built.threads.length, 2);
        assert.equal(built.threads[0].id, '1');
        assert.equal(built.threads[0].nodeId, '12:34');
        assert.equal(built.threads[0].x, 5);
        assert.equal(built.threads[0].replies.length, 1);
        assert.equal(built.threads[0].replies[0].author, 'bob');
        assert.equal(built.threads[1].id, '3');
        assert.equal(built.threads[1].nodeId, '');
        assert.equal(built.threads[1].x, undefined);
    });

    test('buildThreads honours includeResolved, commentsSince and maxThreads', function () {
        var mod = loadModule('js/figmaReworkerContext.js', makeRequire({}), {});
        var all = [
            comment('1', 'a'),
            comment('2', 'b', { resolved_at: '2025-01-09T00:00:00Z' }),
            comment('3', 'c')
        ];
        assert.equal(mod.buildThreads(all, { includeResolved: true }).threads.length, 3);
        assert.equal(mod.buildThreads(all, { includeResolved: true }).threads[1].resolved, true);

        var since = mod.buildThreads(all.concat([comment('4', 'reply', { parent_id: '1', created_at: '2025-02-01T00:00:00Z' })]),
            { commentsSince: '2025-01-31T00:00:00Z' });
        assert.deepEqual(since.threads.map(function (t) { return t.id; }), ['1']);

        var offset = mod.buildThreads(all, { commentsSince: '2025-01-02T13:00:00+03:00' });
        assert.deepEqual(offset.threads.map(function (t) { return t.id; }), ['3']);
        assert.equal(mod.buildThreads(all, { commentsSince: 'garbage' }).threads.length, 2);

        var capped = mod.buildThreads(all, { maxThreads: 1 });
        assert.equal(capped.threads.length, 1);
        assert.equal(capped.truncated, true);
    });

    test('parseComments accepts arrays, JSON strings, log-noise-wrapped arrays and garbage', function () {
        var mod = loadModule('js/figmaReworkerContext.js', makeRequire({}), {});
        assert.equal(mod.parseComments([{ id: '1' }]).length, 1);
        assert.equal(mod.parseComments('[{"id":"1"}]').length, 1);
        assert.equal(mod.parseComments('noise [{"id":"1"},{"id":"2"}] tail').length, 2);
        assert.equal(mod.parseComments('{"comments":[{"id":"1"}]}').length, 1);
        assert.equal(mod.parseComments('nope').length, 0);
        assert.equal(mod.parseComments(null).length, 0);
    });

    test('action fetches by customParams key and stages params + threads', function () {
        var r = runAction({
            customParams: { figma: { designFileKey: FILE_URL, maxThreads: '10', includeResolved: 'true' } },
            fetchResult: JSON.stringify([comment('1', 'fix padding')])
        });

        assert.equal(r.result, true);
        assert.deepEqual(r.calls, ['AbC123xyz']);
        assert.deepEqual(r.params, { designFileKey: 'AbC123xyz', includeResolved: true, commentsSince: '', maxThreads: 10, fileKey: 'AbC123xyz' });
        assert.equal(r.comments.status, 'ok');
        assert.equal(r.comments.fileKey, 'AbC123xyz');
        assert.equal(r.comments.threads[0].message, 'fix padding');
    });

    test('action falls back to the Figma link in the ticket input', function () {
        var r = runAction({
            params: { inputFolderPath: 'input/PROJ-1' },
            files: { 'input/PROJ-1/request.md': 'See design: ' + FILE_URL },
            fetchResult: '[]'
        });

        assert.deepEqual(r.calls, ['AbC123xyz']);
        assert.equal(r.params.fileKey, 'AbC123xyz');
        assert.equal(r.comments.status, 'ok');
        assert.equal(r.comments.threads.length, 0);
    });

    test('action reads the ticket input folder from jobParams when the engine nests it', function () {
        var r = runAction({
            params: { jobParams: { inputFolderPath: 'input/PROJ-1' } },
            files: { 'input/PROJ-1/comments.md': FILE_URL },
            fetchResult: '[]'
        });

        assert.deepEqual(r.calls, ['AbC123xyz']);
    });

    test('action stages no_file without fetching when no target is resolvable', function () {
        var r = runAction({ params: { inputFolderPath: 'input/PROJ-1' } });

        assert.equal(r.result, true);
        assert.equal(r.calls.length, 0);
        assert.equal(r.comments.status, 'no_file');
        assert.equal(r.params.fileKey, '');
        assert.equal(r.params.maxThreads, 50);
    });

    test('action stages fetch_failed and never fails the run when the fetch throws', function () {
        var r = runAction({
            customParams: { figma: { designFileKey: 'AbC123xyz' } },
            fetchError: 'Figma 403'
        });

        assert.equal(r.result, true);
        assert.equal(r.comments.status, 'fetch_failed');
        assert.ok(r.comments.error.indexOf('403') !== -1);
        assert.equal(r.comments.threads.length, 0);
    });
});
