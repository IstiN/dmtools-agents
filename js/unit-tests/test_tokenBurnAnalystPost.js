/**
 * Unit tests for js/tokenBurnAnalystPost.js — the token-burn analyst
 * postJSAction (verdict routing).
 *
 * Covers:
 *  - the tolerant verdict-line parser (analyst v0.2.1 contract: active-burn /
 *    contained / clean; fence + noise tolerance; cause normalization);
 *  - the arming route (contained + tracked-file) and its LOUD machineAuthor
 *    guard: fails BEFORE any GitHub call, result record written first;
 *  - the three routing paths: active-burn (agent:skip on stopActions anchors
 *    with OWNER/REPO write naming + report onto the filed issues), contained
 *    (report only), clean (closing rationale, NEVER a close/edit/reopen call);
 *  - the owner gate: disabled pack -> ZERO io (no GitHub call, no result file);
 *  - dryRun: verdict recorded locally, zero GitHub calls;
 *  - marker dedup by verdict hash (best-effort read, post-through on failure);
 *  - never-assign: github_assign_issue is zero on EVERY branch.
 *
 * Uses: loadModule(), makeRequire(), assert, test(), suite(). All dmtools
 * globals (file_read, file_write, github_*) are mocked — no real services.
 */

/* global suite, test, assert, loadModule, makeRequire */

// ── loader helpers ───────────────────────────────────────────────────────────

function realCommon() {
    var mcpParse = loadModule('js/common/mcpParse.js', makeRequire({}));
    return {
        'mcpParse': mcpParse,
        './common/mcpParse.js': mcpParse,
        './common/tokenBurnIo.js': loadModule('js/common/tokenBurnIo.js', makeRequire({ 'mcpParse': mcpParse, './tokenBurnLandingEvidence.js': loadModule('js/common/tokenBurnLandingEvidence.js', makeRequire({ './tokenBurnEval.js': loadModule('js/common/tokenBurnEval.js', makeRequire({ './tokenBurnEvalRows.js': loadModule('js/common/tokenBurnEvalRows.js', makeRequire({}), {}) }), {}) }), {}) })),
        './common/tokenBurnAnalystResolve.js': loadModule('js/common/tokenBurnAnalystResolve.js', makeRequire({})),
        './common/tokenBurnAnalystVerdict.js': loadModule('js/common/tokenBurnAnalystVerdict.js', makeRequire({}))
    };
}

function packRequire() {
    return makeRequire(realCommon());
}

function loadPost(mocks) {
    return loadModule('js/tokenBurnAnalystPost.js', packRequire(), mocks || {});
}

// ── fixtures ─────────────────────────────────────────────────────────────────

var VERDICT_ACTIVE = '{"verdict": "active-burn", "shapes": [{"shape": "burn-no-landing", "keys": ["gh-999"], "cause": "tracked-file", "evidence": "2 green runs, nothing landed"}], "spend": {"requests": 12, "tokens": null}, "stopActions": ["gh-999 — agent:skip on anchor #999"], "summary": "uncontained and producing"}';
var VERDICT_ACTIVE_KEYED = '{"verdict": "active-burn", "shapes": [{"shape": "replace-loop", "keys": ["gh-999"], "cause": "provider", "evidence": "e"}], "spend": {}, "stopActions": ["gh-999 — suppression needed (agent:skip on the anchor)"], "summary": "s"}';
var VERDICT_CONTAINED_TF = '{"verdict": "contained", "shapes": [{"shape": "burn-no-landing", "keys": ["gh-999"], "cause": "tracked-file", "evidence": "issue #321 filed, anchor stamped"}], "spend": {"requests": 12}, "stopActions": [], "summary": "machinery tripped"}';
var VERDICT_CONTAINED_PROVIDER = '{"verdict": "contained", "shapes": [{"shape": "provider-spiral", "keys": ["gh-999"], "cause": "provider", "evidence": "estimated rows repeating"}], "spend": {}, "stopActions": [], "summary": "s"}';
var VERDICT_CLEAN = '{"verdict": "clean", "shapes": [{"shape": "drill-burn", "keys": ["gh-999"], "cause": "human-owned", "evidence": "drill key, burned on purpose"}], "spend": {"requests": 4}, "stopActions": [], "summary": "false alarm"}';

var DOSSIER = {
    strikeFamily: { keys: ['gh-999'] },
    keyDossier: {},
    containment: {
        filedIssues: [{ number: 321, title: '[token-burn] gh-999 dev: green but no landing (needs-human)', state: 'open', labels: ['token-burn', 'needs-human', 'agent:skip', 'tb:gh-999'], assignee: null }],
        anchorLabels: { 'gh-999': ['enhancement'] },
        agentSkipOnAnchor: { 'gh-999': false },
        anchorPr: { 'gh-999': { state: 'none' } }
    },
    providerSignals: { observed: [], note: '' }
};

var DOSSIER_TEXT = JSON.stringify(DOSSIER);

function responseOf(verdictLine) {
    return 'prefix noise\n' + verdictLine + '\n## Report\nthe decisive evidence, fenced';
}

// ── action scaffold (ciAnalyst action-routing suite parity) ──────────────────

function postModule(opts) {
    var calls = [];
    var files = opts && opts.files ? opts.files : {};
    var mocks = ioMocks(files, calls);
    guardMocks(mocks, calls);
    existingCommentMock(opts, mocks, calls);
    labelFailMock(opts, mocks, calls);
    commentFailMocks(opts, mocks, calls);
    return {
        mod: loadPost(mocks),
        calls: calls,
        files: files
    };
}

/** The file/io mock pair (file_read serves the opts.files fixture map). */
function ioMocks(files, calls) {
    return {
        file_read: function (o) {
            var p = o && (o.path || o);
            return files[p] !== undefined ? files[p] : null;
        },
        file_write: function (o) { calls.push({ tool: 'file_write', args: o }); }
    };
}

/** Every plausible write/dedup bridge is recorded; the NEVER-tools (assign/
 *  create/close/update/reopen) are asserted at ZERO calls on every branch. */
function guardMocks(mocks, calls) {
    var guarded = ['github_add_labels', 'github_get_pr_comments', 'github_create_comment', 'github_add_issue_comment', 'github_add_pr_comment',
        'github_assign_issue', 'github_create_issue', 'github_close_issue', 'github_update_issue',
        'github_edit_issue', 'github_set_issue_state', 'github_reopen_issue'];
    for (var g = 0; g < guarded.length; g++) {
        (function (name) {
            mocks[name] = function (args) { calls.push({ tool: name, args: args }); };
        })(guarded[g]);
    }
}

/** The dedup-read override (an existing-comments payload to match markers against). */
function existingCommentMock(opts, mocks, calls) {
    if (opts && opts.existingComments) {
        mocks.github_get_pr_comments = function (args) {
            calls.push({ tool: 'github_get_pr_comments', args: args });
            return opts.existingComments;
        };
    }
}

/** A failing github_add_labels (the anchor stamp failure leg). */
function labelFailMock(opts, mocks, calls) {
    if (opts && opts.labelFails) {
        mocks.github_add_labels = function (args) {
            calls.push({ tool: 'github_add_labels', args: args });
            throw new Error('bridge down');
        };
    }
}

/** Failing comment bridges (the candidate-chain failure leg). */
function commentFailMocks(opts, mocks, calls) {
    if (opts && opts.commentFails) {
        mocks.github_create_comment = function (args) {
            calls.push({ tool: 'github_create_comment', args: args });
            throw new Error('bridge down');
        };
        mocks.github_add_issue_comment = function (args) {
            calls.push({ tool: 'github_add_issue_comment', args: args });
            throw new Error('bridge down');
        };
        mocks.github_add_pr_comment = function (args) {
            calls.push({ tool: 'github_add_pr_comment', args: args });
            throw new Error('bridge down');
        };
    }
}

/** Run action() with the kit-lane call shape: customParams.tokenBurnAnalyst
 *  block + jobParams.repo/machineAuthor + the CLI response text. */
function analystBlockPatch(opts) {
    var block = {
        enabled: opts.enabled !== undefined ? opts.enabled : true,
        dryRun: opts.dryRun !== undefined ? opts.dryRun : false
    };
    if (opts.blockPatch) {
        for (var k in opts.blockPatch) {
            if (opts.blockPatch.hasOwnProperty(k)) block[k] = opts.blockPatch[k];
        }
    }
    return block;
}

/** jobParamsFor: the kit-lane call shape (repo defaults to acme/acme-org). */
function jobParamsFor(opts, block) {
    var jobParams = {
        response: opts.response,
        customParams: { tokenBurnAnalyst: block }
    };
    if (opts.repo !== undefined) jobParams.repo = opts.repo;
    else jobParams.repo = 'acme/acme-org';
    if (opts.machineAuthor !== undefined) jobParams.machineAuthor = opts.machineAuthor;
    return jobParams;
}

function runAction(m, opts) {
    var jobParams = jobParamsFor(opts, analystBlockPatch(opts));
    var threw = null;
    var res;
    try {
        res = m.mod.action({ jobParams: jobParams });
    } catch (e) {
        threw = e;
    }
    return { res: res, threw: threw };
}

function callsOf(m, tool) {
    return m.calls.filter(function (c) { return c.tool === tool; });
}

function writtenResult(m) {
    for (var i = m.calls.length - 1; i >= 0; i--) {
        var c = m.calls[i];
        if (c.tool === 'file_write' && c.args.path === 'outputs/token_burn_analyst_result.json') {
            return JSON.parse(c.args.content);
        }
    }
    return null;
}

// ── parsing ──────────────────────────────────────────────────────────────────

suite('tokenBurnAnalystPost.parseVerdict', function () {
    test('all three analyst verdicts parse with their line number', function () {
        var mod = loadPost();
        var a = mod.parseVerdict(responseOf(VERDICT_ACTIVE));
        assert.equal(a.verdict, 'active-burn');
        assert.equal(a.line, 2);
        assert.equal(mod.parseVerdict(responseOf(VERDICT_CONTAINED_TF)).verdict, 'contained');
        assert.equal(mod.parseVerdict(responseOf(VERDICT_CLEAN)).verdict, 'clean');
    });

    test('tolerant: fence-wrapped verdict line and surrounding noise', function () {
        var mod = loadPost();
        var text = '## Analysis\n\n```json\n' + VERDICT_CLEAN + '\n```\n\nbody';
        var v = mod.parseVerdict(text);
        assert.equal(v.verdict, 'clean');
        assert.ok(v.summary, 'summary carried');
    });

    test('tolerant: whitespace around the line, junk JSON lines skipped', function () {
        var mod = loadPost();
        var text = '{"unrelated": true}\n   ' + VERDICT_CONTAINED_PROVIDER + '   \ntail';
        var v = mod.parseVerdict(text);
        assert.equal(v.verdict, 'contained');
        assert.equal(v.line, 2);
    });

    test('shapes normalized: off-vocabulary cause degrades to unknown, junk keys dropped', function () {
        var mod = loadPost();
        var line = '{"verdict": "contained", "shapes": [{"shape": "x", "keys": ["gh-1", "gh-1", 42], "cause": "aliens", "evidence": "e"}, "junk"], "stopActions": ["", "gh-2 — agent:skip on anchor #7"]}';
        var v = mod.parseVerdict(line);
        assert.equal(v.verdict, 'contained');
        assert.equal(v.shapes.length, 2);
        assert.deepEqual(v.shapes[0].keys, ['gh-1', '42']);
        assert.equal(v.shapes[0].cause, 'unknown');
        assert.equal(v.shapes[1].shape, '');
        assert.equal(v.shapes[1].cause, 'unknown');
        assert.deepEqual(v.stopActions, ['gh-2 — agent:skip on anchor #7']);
    });

    test('no verdict line / non-analyst verdict -> null', function () {
        var mod = loadPost();
        assert.equal(mod.parseVerdict('plain text, no JSON'), null);
        assert.equal(mod.parseVerdict('{"verdict": "repo-fixable"}'), null, 'ci_analyst vocabulary is not the analyst contract');
        assert.equal(mod.parseVerdict(''), null);
        assert.equal(mod.parseVerdict(null), null);
    });

    test('spend carried verbatim when it is an object (tokens:null honesty kept)', function () {
        var mod = loadPost();
        var v = mod.parseVerdict(responseOf(VERDICT_ACTIVE));
        assert.equal(v.spend.requests, 12);
        assert.equal(v.spend.tokens, null);
        assert.deepEqual(mod.parseVerdict(responseOf('{"verdict": "clean", "spend": "junk"}')).spend, {});
    });
});

suite('tokenBurnAnalystPost.routesArming', function () {
    test('contained + tracked-file is THE arming route', function () {
        var mod = loadPost();
        assert.equal(mod.routesArming(mod.parseVerdict(responseOf(VERDICT_CONTAINED_TF))), true);
        assert.equal(mod.routesArming(mod.parseVerdict(responseOf(VERDICT_CONTAINED_PROVIDER))), false);
        assert.equal(mod.routesArming(mod.parseVerdict(responseOf(VERDICT_ACTIVE))), false, 'active-burn suppresses, never arms');
        assert.equal(mod.routesArming(mod.parseVerdict(responseOf(VERDICT_CLEAN))), false);
        assert.equal(mod.routesArming(null), false);
    });
});

suite('tokenBurnAnalystPost.anchor resolution', function () {
    test('anchorNumberFromAction: #N first, then the gh-N/pr-N key tail', function () {
        var mod = loadPost();
        assert.equal(mod.anchorNumberFromAction('gh-999 — agent:skip on anchor #999'), 999);
        assert.equal(mod.anchorNumberFromAction('pr-45 — stop-arming'), 45);
        assert.equal(mod.anchorNumberFromAction('stop the arm loop (issue #12)'), 12);
        assert.equal(mod.anchorNumberFromAction('no numbers here'), null);
        assert.equal(mod.anchorNumberFromAction(''), null);
    });

    test('anchorNumbersFor: stopActions anchors, deduped; key fallback when none parse', function () {
        var mod = loadPost();
        var ctx = { keys: ['gh-999'] };
        var v = mod.parseVerdict(responseOf(VERDICT_ACTIVE));
        assert.deepEqual(mod.anchorNumbersFor(v, ctx), [999]);
        // stopActions that name the key WITHOUT '#N' -> key-derived anchor
        var keyed = mod.parseVerdict(responseOf(VERDICT_ACTIVE_KEYED));
        assert.deepEqual(mod.anchorNumbersFor(keyed, ctx), [999]);
        // no stopActions at all -> family keys + shape keys
        var bare = mod.parseVerdict('{"verdict": "active-burn", "shapes": [{"shape": "s", "keys": ["pr-7"], "cause": "provider", "evidence": "e"}], "stopActions": []}');
        assert.deepEqual(mod.anchorNumbersFor(bare, ctx), [999, 7]);
        assert.deepEqual(mod.anchorNumbersFor(bare, null), [7]);
    });
});

suite('tokenBurnAnalystPost comment assembly + dedup', function () {
    test('verdictHash: deterministic, hex8, input-sensitive', function () {
        var mod = loadPost();
        assert.equal(mod.verdictHash('abc'), mod.verdictHash('abc'));
        assert.notEqual(mod.verdictHash('abc'), mod.verdictHash('abd'));
        assert.equal(mod.verdictHash('').length, 8);
    });

    test('buildCommentBody: marker + verdict header + shapes + report below the line', function () {
        var mod = loadPost();
        var v = mod.parseVerdict(responseOf(VERDICT_ACTIVE));
        var body = mod.buildCommentBody(v, responseOf(VERDICT_ACTIVE));
        assert.ok(body.indexOf('<!-- token-burn-analyst: ') === 0, 'dedup marker is the FIRST line');
        assert.ok(body.indexOf('`active-burn`') !== -1);
        assert.ok(body.indexOf('**burn-no-landing** (tracked-file)') !== -1);
        assert.ok(body.indexOf('the decisive evidence, fenced') !== -1, 'full report embedded');
        assert.ok(body.indexOf('"verdict"') === -1, 'the raw verdict line is not repeated');
        assert.ok(body.indexOf('never assigns and never closes') !== -1);
    });

    test('clean body states the never-close rationale', function () {
        var mod = loadPost();
        var body = mod.buildCommentBody(mod.parseVerdict(responseOf(VERDICT_CLEAN)), responseOf(VERDICT_CLEAN));
        assert.ok(body.indexOf('NOT closed by the analyst') !== -1);
        assert.ok(body.indexOf('humans close') !== -1);
    });

    test('reportBelowVerdict truncates an oversized report', function () {
        var mod = loadPost();
        var big = '{"verdict": "clean"}\n' + new Array(70000).join('x');
        assert.ok(mod.reportBelowVerdict(big).length < 70000);
        assert.ok(mod.reportBelowVerdict(big).indexOf('(truncated)') !== -1);
    });

    test('parseContext: missing/unparsable dossier degrades to empty (no comment targets)', function () {
        var files = { 'input/token_burn_analyst_context.md': DOSSIER_TEXT };
        var mod = loadPost({
            file_read: function (o) { var p = o && (o.path || o); return files[p] !== undefined ? files[p] : null; }
        });
        var ctx = mod.parseContext('input/token_burn_analyst_context.md');
        assert.deepEqual(mod.filedIssueNumbers(ctx), [321]);
        assert.deepEqual(ctx.keys, ['gh-999']);
        var missing = loadPost({ file_read: function () { return null; } });
        assert.deepEqual(missing.parseContext('nope.md').filedIssues, []);
        assert.deepEqual(mod.filedIssueNumbers(missing.parseContext('nope.md')), []);
        var broken = loadPost({ file_read: function () { return '{not json'; } });
        assert.deepEqual(broken.parseContext('x.md').filedIssues, []);
    });
});

var DOSSIER_TEXT = JSON.stringify(DOSSIER);

// ── module surface ───────────────────────────────────────────────────────────

suite('tokenBurnAnalystPost.module surface', function () {
    test('fixed file targets line up with the preJS staging contract', function () {
        var mod = loadPost();
        assert.equal(mod.ANALYST_CONTEXT_TARGET, 'input/token_burn_analyst_context.md');
        assert.equal(mod.ANALYST_RESULT_TARGET, 'outputs/token_burn_analyst_result.json');
        assert.equal(mod.SKIP_LABEL, 'agent:skip');
        assert.deepEqual(mod.VERDICT_CLASSES, ['active-burn', 'contained', 'clean']);
        assert.equal(mod.ARMING_CAUSE, 'tracked-file');
    });
});

// ── action routing ───────────────────────────────────────────────────────────

suite('tokenBurnAnalystPost.action: owner gate (structural inertness)', function () {
    test('enabled absent/false -> ZERO io: no GitHub call, no result file', function () {
        var m = postModule({ files: { 'input/token_burn_analyst_context.md': DOSSIER_TEXT } });
        var out = runAction(m, { enabled: false, response: responseOf(VERDICT_ACTIVE) });
        assert.equal(out.res, true);
        assert.equal(m.calls.length, 0, 'disabled pack: not even the result record');
    });
});

suite('tokenBurnAnalystPost.action: dryRun + no-verdict', function () {
    test('dryRun=true -> verdict recorded locally, ZERO GitHub calls', function () {
        var m = postModule({ files: { 'input/token_burn_analyst_context.md': DOSSIER_TEXT } });
        var out = runAction(m, { dryRun: true, response: responseOf(VERDICT_ACTIVE) });
        assert.equal(out.res, true);
        var result = writtenResult(m);
        assert.equal(result.dryRun, true);
        assert.equal(result.verdict, 'active-burn');
        assert.equal(callsOf(m, 'github_add_labels').length, 0);
        assert.equal(callsOf(m, 'github_create_comment').length, 0);
        assert.equal(callsOf(m, 'github_assign_issue').length, 0);
        assert.equal(callsOf(m, 'file_write').length, 1, 'exactly the result record');
    });

    test('no strict verdict line -> recorded error, zero GitHub calls, still true', function () {
        var m = postModule({ files: { 'input/token_burn_analyst_context.md': DOSSIER_TEXT } });
        var out = runAction(m, { response: 'the agent wrote no verdict line' });
        assert.equal(out.res, true);
        var result = writtenResult(m);
        assert.equal(result.verdictParsed, false);
        assert.equal(result.error, 'no verdict JSON line in response');
        assert.equal(callsOf(m, 'github_add_labels').length, 0);
    });
});

suite('tokenBurnAnalystPost.action: active-burn routing', function () {
    test('stopActions anchor gets agent:skip via OWNER/REPO naming; report lands on the filed issue', function () {
        var m = postModule({ files: { 'input/token_burn_analyst_context.md': DOSSIER_TEXT } });
        var out = runAction(m, { response: responseOf(VERDICT_ACTIVE) });
        assert.equal(out.res, true);
        var labels = callsOf(m, 'github_add_labels');
        assert.equal(labels.length, 1);
        assert.equal(labels[0].args.owner, 'acme', 'WRITE bridge: owner/repo naming (tokenBurnIo round-4)');
        assert.equal(labels[0].args.repo, 'acme-org');
        assert.equal(labels[0].args.number, 999);
        assert.deepEqual(labels[0].args.labels, ['agent:skip']);
        var comments = callsOf(m, 'github_create_comment');
        assert.equal(comments.length, 1);
        assert.equal(comments[0].args.owner, 'acme');
        assert.equal(comments[0].args.repo, 'acme-org');
        assert.equal(comments[0].args.pullRequestId, '321');
        assert.ok(comments[0].args.body.indexOf('`active-burn`') !== -1);
        var result = writtenResult(m);
        assert.deepEqual(result.anchorsLabeled, [999]);
        assert.deepEqual(result.commentsPosted, [321]);
        assert.deepEqual(result.stopAnchors, [999]);
        assert.equal(callsOf(m, 'github_assign_issue').length, 0, 'never assigns, on any branch');
    });

    test('no filed issue in the dossier -> report embedded in the result record', function () {
        var emptyDossier = JSON.stringify({ containment: { filedIssues: [] } });
        var m = postModule({ files: { 'input/token_burn_analyst_context.md': emptyDossier } });
        var out = runAction(m, { response: responseOf(VERDICT_ACTIVE) });
        assert.equal(out.res, true);
        assert.equal(callsOf(m, 'github_create_comment').length, 0);
        var result = writtenResult(m);
        assert.equal(result.reportEmbedded, true);
        assert.deepEqual(result.anchorsLabeled, [999], 'suppression does not depend on a comment target');
    });

    test('anchor labeling failure is non-fatal: recorded loudly, report still lands', function () {
        var m = postModule({ labelFails: true, files: { 'input/token_burn_analyst_context.md': DOSSIER_TEXT } });
        var out = runAction(m, { response: responseOf(VERDICT_ACTIVE) });
        assert.equal(out.res, true);
        var result = writtenResult(m);
        assert.equal(result.anchorsLabeled.length, 0);
        assert.equal(result.anchorLabelErrors.length, 1);
        assert.ok(result.anchorLabelErrors[0].indexOf('bridge down') !== -1);
        assert.deepEqual(result.commentsPosted, [321]);
    });

    test('dedup: an identical verdict comment already on the issue -> skipped', function () {
        var mod = loadPost();
        var marker = '<!-- token-burn-analyst: ' + mod.verdictHash(JSON.stringify(mod.parseVerdict(responseOf(VERDICT_ACTIVE)))) + ' -->';
        var m = postModule({
            existingComments: [{ body: 'human note\n' + marker + '\ndone' }],
            files: { 'input/token_burn_analyst_context.md': DOSSIER_TEXT }
        });
        var out = runAction(m, { response: responseOf(VERDICT_ACTIVE) });
        assert.equal(out.res, true);
        var result = writtenResult(m);
        assert.deepEqual(result.commentSkippedDuplicates, [321]);
        assert.deepEqual(result.commentsPosted, []);
        assert.equal(callsOf(m, 'github_create_comment').length, 0);
        // the dedup READ tolerates workspace/repository naming (read-bridge parity)
        assert.equal(callsOf(m, 'github_get_pr_comments')[0].args.workspace, 'acme');
        assert.equal(callsOf(m, 'github_get_pr_comments')[0].args.repository, 'acme-org');
    });

    test('dedup read failure -> posts anyway (duplicate beats silence)', function () {
        var files = { 'input/token_burn_analyst_context.md': DOSSIER_TEXT };
        var calls = [];
        var mod = loadPost({
            file_read: function (o) { var p = o && (o.path || o); return files[p] !== undefined ? files[p] : null; },
            file_write: function (o) { calls.push({ tool: 'file_write', args: o }); },
            github_get_pr_comments: function () { throw new Error('read boom'); },
            github_create_comment: function (args) { calls.push({ tool: 'github_create_comment', args: args }); },
            github_add_labels: function (args) { calls.push({ tool: 'github_add_labels', args: args }); }
        });
        var out = mod.action({
            jobParams: {
                response: responseOf(VERDICT_ACTIVE),
                repo: 'acme/acme-org',
                customParams: { tokenBurnAnalyst: { enabled: true, dryRun: false } }
            }
        });
        assert.equal(out, true);
        var result = null;
        for (var i = calls.length - 1; i >= 0; i--) {
            if (calls[i].tool === 'file_write' && calls[i].args.path === 'outputs/token_burn_analyst_result.json') {
                result = JSON.parse(calls[i].args.content);
            }
        }
        assert.deepEqual(result.commentsPosted, [321]);
        assert.deepEqual(result.commentSkippedDuplicates, []);
    });

    test('every comment candidate failing is recorded, not thrown', function () {
        var m = postModule({ commentFails: true, files: { 'input/token_burn_analyst_context.md': DOSSIER_TEXT } });
        var out = runAction(m, { response: responseOf(VERDICT_ACTIVE) });
        assert.equal(out.res, true);
        var result = writtenResult(m);
        assert.equal(result.commentsPosted.length, 0);
        assert.equal(result.commentErrors.length, 1);
        assert.ok(result.commentErrors[0].indexOf('#321') === 0);
    });
});

suite('tokenBurnAnalystPost.action: contained routing', function () {
    test('contained + tracked-file + machineAuthor (jobParams, kit contract) -> report only, no labels, no assign', function () {
        var m = postModule({ files: { 'input/token_burn_analyst_context.md': DOSSIER_TEXT } });
        var out = runAction(m, { response: responseOf(VERDICT_CONTAINED_TF), machineAuthor: 'workflow-login' });
        assert.equal(out.res, true);
        var result = writtenResult(m);
        assert.equal(result.routesArming, true);
        assert.equal(result.machineAuthor, 'workflow-login');
        assert.deepEqual(result.commentsPosted, [321]);
        assert.equal(callsOf(m, 'github_add_labels').length, 0, 'contained never changes labels');
        assert.equal(callsOf(m, 'github_assign_issue').length, 0, 'arming is the LOOP calling a repair leg — the analyst never assigns');
    });

    test('contained + tracked-file + NO machineAuthor -> LOUD failure BEFORE any GitHub call', function () {
        var m = postModule({ files: { 'input/token_burn_analyst_context.md': DOSSIER_TEXT } });
        var out = runAction(m, { response: responseOf(VERDICT_CONTAINED_TF), machineAuthor: '' });
        assert.ok(out.threw, 'the arming route without machineAuthor must throw');
        assert.ok(out.threw.message.indexOf('machineAuthor') !== -1);
        var result = writtenResult(m);
        assert.equal(result.machineAuthorMissing, true);
        assert.equal(result.success, false);
        assert.equal(callsOf(m, 'github_add_labels').length, 0, 'loud guard fires before ANY tracker call');
        assert.equal(callsOf(m, 'github_create_comment').length, 0);
    });

    test('machineAuthor from the knob BLOCK also satisfies the guard', function () {
        var m = postModule({ files: { 'input/token_burn_analyst_context.md': DOSSIER_TEXT } });
        var out = runAction(m, { response: responseOf(VERDICT_CONTAINED_TF), blockPatch: { machineAuthor: 'block-login' } });
        assert.equal(out.threw, null);
        var result = writtenResult(m);
        assert.equal(result.machineAuthor, 'block-login');
        assert.deepEqual(result.commentsPosted, [321]);
    });

    test('contained WITHOUT a tracked-file cause needs no machineAuthor', function () {
        var m = postModule({ files: { 'input/token_burn_analyst_context.md': DOSSIER_TEXT } });
        var out = runAction(m, { response: responseOf(VERDICT_CONTAINED_PROVIDER), machineAuthor: '' });
        assert.equal(out.threw, null);
        assert.deepEqual(writtenResult(m).commentsPosted, [321]);
    });
});

suite('tokenBurnAnalystPost.action: clean routing', function () {
    test('clean -> closing-rationale comment; NO labels, NO close/update/reopen, NO assign', function () {
        var m = postModule({ files: { 'input/token_burn_analyst_context.md': DOSSIER_TEXT } });
        var out = runAction(m, { response: responseOf(VERDICT_CLEAN) });
        assert.equal(out.res, true);
        var result = writtenResult(m);
        assert.equal(result.verdict, 'clean');
        assert.deepEqual(result.commentsPosted, [321]);
        assert.equal(callsOf(m, 'github_add_labels').length, 0);
        assert.equal(callsOf(m, 'github_close_issue').length, 0);
        assert.equal(callsOf(m, 'github_update_issue').length, 0);
        assert.equal(callsOf(m, 'github_edit_issue').length, 0);
        assert.equal(callsOf(m, 'github_set_issue_state').length, 0);
        assert.equal(callsOf(m, 'github_reopen_issue').length, 0);
        assert.equal(callsOf(m, 'github_assign_issue').length, 0);
        var body = callsOf(m, 'github_create_comment')[0].args.body;
        assert.ok(body.indexOf('NOT closed by the analyst') !== -1);
    });
});

suite('tokenBurnAnalystPost.action: unbound repo + comment candidate chain', function () {
    test('no repo anywhere -> write args go unbound (runtime-configured repo applies)', function () {
        var emptyDossier = JSON.stringify({ containment: { filedIssues: [] } });
        var m = postModule({ files: { 'input/token_burn_analyst_context.md': emptyDossier } });
        var out = runAction(m, { repo: '', response: responseOf(VERDICT_ACTIVE) });
        assert.equal(out.res, true);
        var labels = callsOf(m, 'github_add_labels');
        assert.equal(labels.length, 1);
        assert.equal(labels[0].args.owner, undefined);
        assert.equal(labels[0].args.repo, undefined);
        assert.equal(labels[0].args.number, 999);
    });

    test('first comment candidate failing falls to the next name', function () {
        var files = { 'input/token_burn_analyst_context.md': DOSSIER_TEXT };
        var calls = [];
        var mod = loadPost({
            file_read: function (o) { var p = o && (o.path || o); return files[p] !== undefined ? files[p] : null; },
            file_write: function (o) { calls.push({ tool: 'file_write', args: o }); },
            github_create_comment: function () { throw new Error('first down'); },
            github_add_issue_comment: function (args) { calls.push({ tool: 'github_add_issue_comment', args: args }); },
            github_add_labels: function () { throw new Error('unused on this branch'); }
        });
        var out = mod.action({
            jobParams: {
                response: responseOf(VERDICT_CONTAINED_PROVIDER),
                repo: 'acme/acme-org',
                customParams: { tokenBurnAnalyst: { enabled: true, dryRun: false } }
            }
        });
        assert.equal(out, true);
        assert.equal(calls.filter(function (c) { return c.tool === 'github_add_issue_comment'; }).length, 1);
        var result = null;
        for (var i = calls.length - 1; i >= 0; i--) {
            if (calls[i].tool === 'file_write' && calls[i].args.path === 'outputs/token_burn_analyst_result.json') {
                result = JSON.parse(calls[i].args.content);
            }
        }
        assert.equal(result.commentVia, 'github_add_issue_comment');
    });
});

// ── response resolution (jobParams | params | global | '') ───────────────────

suite('tokenBurnAnalystPost.resolveResponseText: source chain', function () {
    test('jobParams.response wins; flat params.response is the next source', function () {
        var mod = loadPost();
        assert.equal(mod.resolveResponseText({ jobParams: { response: 'from jobParams' }, response: 'flat' }), 'from jobParams');
        assert.equal(mod.resolveResponseText({ response: 'flat' }), 'flat');
        assert.equal(mod.resolveResponseText({ jobParams: {} , response: 'flat' }), 'flat');
    });

    test('the injected response global is the last source; absent everywhere -> ""', function () {
        var withGlobal = loadModule('js/tokenBurnAnalystPost.js', packRequire(), { response: 'global text' });
        assert.equal(withGlobal.resolveResponseText(undefined), 'global text');
        assert.equal(withGlobal.resolveResponseText({}), 'global text');
        var mod = loadPost();
        assert.equal(mod.resolveResponseText(undefined), '');
        assert.equal(mod.resolveResponseText(null), '');
        assert.equal(mod.resolveResponseText({}), '');
        assert.equal(mod.resolveResponseText({ jobParams: {}, response: '' }), '');
    });
});

// ── shared resolver contract (js/common/tokenBurnAnalystResolve.js) ──────────

suite('tokenBurnAnalystPost: shared resolver contract (deduped module)', function () {
    test('resolveOwnerRepo: object forms (repository | repo | full_name) and strings', function () {
        var mod = loadPost();
        assert.deepEqual(mod.resolveOwnerRepo({ repository: 'o1/r1' }), { owner: 'o1', repo: 'r1' });
        assert.deepEqual(mod.resolveOwnerRepo({ repo: 'o2/r2' }), { owner: 'o2', repo: 'r2' });
        assert.deepEqual(mod.resolveOwnerRepo({ full_name: 'o3/r3' }), { owner: 'o3', repo: 'r3' });
        assert.deepEqual(mod.resolveOwnerRepo({}), { owner: null, repo: null });
        assert.deepEqual(mod.resolveOwnerRepo('o/r'), { owner: 'o', repo: 'r' });
        assert.deepEqual(mod.resolveOwnerRepo('justname'), { owner: null, repo: null });
        assert.deepEqual(mod.resolveOwnerRepo('/leading'), { owner: null, repo: null });
        assert.deepEqual(mod.resolveOwnerRepo('trailing/'), { owner: null, repo: null });
        assert.deepEqual(mod.resolveOwnerRepo(''), { owner: null, repo: null });
        assert.deepEqual(mod.resolveOwnerRepo(undefined), { owner: null, repo: null });
    });

    test('resolveRepoCfg: jobParams.repo wins incl. deep names; legacy targetRepository falls back', function () {
        var mod = loadPost();
        assert.deepEqual(mod.resolveRepoCfg({ jobParams: { repo: 'acme/deep/repo' } }, {}), { owner: 'acme', repo: 'deep/repo', repository: 'acme/deep/repo' });
        assert.deepEqual(
            mod.resolveRepoCfg({ jobParams: {} }, { targetRepository: { repo: 'o/legacy' } }),
            { owner: 'o', repo: 'legacy', repository: 'o/legacy' });
        assert.deepEqual(mod.resolveRepoCfg({}, {}), { owner: '', repo: '', repository: '' });
        assert.deepEqual(mod.resolveRepoCfg(undefined, undefined), { owner: '', repo: '', repository: '' });
        assert.deepEqual(mod.resolveRepoCfg({ jobParams: { repo: 'noslash' } }, { targetRepository: 'o/l' }),
            { owner: 'o', repo: 'l', repository: 'o/l' });
    });

    test('resolveMachineAuthor: present-but-blank jobParams still beats the fallbacks', function () {
        var mod = loadPost();
        // blank-but-present jobParams wins over the block (trim-to-'' precedence)
        assert.equal(mod.resolveMachineAuthor({ jobParams: { machineAuthor: '   ' } }, { tokenBurnAnalyst: { machineAuthor: 'block-login' } }), '');
        assert.equal(mod.resolveMachineAuthor({ jobParams: { machineAuthor: null } }, { tokenBurnAnalyst: { machineAuthor: 'block-login' } }), 'block-login');
        assert.equal(mod.resolveMachineAuthor({ jobParams: { machineAuthor: ' jp ' } }, {}), 'jp');
        assert.equal(mod.resolveMachineAuthor({}, { tokenBurnAnalyst: { machineAuthor: 'block-login' } }), 'block-login');
        assert.equal(mod.resolveMachineAuthor({}, { machineAuthor: 'legacy-login' }), 'legacy-login');
        assert.equal(mod.resolveMachineAuthor({}, { machineAuthor: ' legacy ' }), 'legacy');
        assert.equal(mod.resolveMachineAuthor(undefined, undefined), '');
        assert.equal(mod.resolveMachineAuthor({ jobParams: {} }, {}), '');
    });

    test('resolveDryRun: knob block wins, legacy falls back, NOTHING set defaults true', function () {
        var mod = loadPost();
        assert.equal(mod.resolveDryRun({ tokenBurnAnalyst: { dryRun: false } }), false);
        assert.equal(mod.resolveDryRun({ tokenBurnAnalyst: { dryRun: 'false' } }), false);
        assert.equal(mod.resolveDryRun({ tokenBurnAnalyst: {}, dryRun: false }), false);
        assert.equal(mod.resolveDryRun({ tokenBurnAnalyst: { dryRun: '' }, dryRun: false }), false);
        assert.equal(mod.resolveDryRun({}), true);
        assert.equal(mod.resolveDryRun(undefined), true);
    });
});

// ── dedup read payload shapes (mcpCommentList parity) ────────────────────────

suite('tokenBurnAnalystPost.commentAlreadyPosted: payload shapes', function () {
    test('array payload, {items}, {comments} and junk payloads all resolve', function () {
        var marker = '<!-- token-burn-analyst: deadbeef -->';
        var ownerRepo = { owner: 'acme', repo: 'acme-org' };

        function modWith(payload) {
            return postModule({ existingComments: payload }).mod;
        }
        assert.equal(modWith([{ body: 'x ' + marker + ' y' }]).commentAlreadyPosted(ownerRepo, 1, marker), true);
        assert.equal(modWith([{ text: marker }]).commentAlreadyPosted(ownerRepo, 1, marker), true);
        assert.equal(modWith({ items: [{ body: marker }] }).commentAlreadyPosted(ownerRepo, 2, marker), true);
        assert.equal(modWith({ comments: [{ body: 'nope' }, { body: marker }] }).commentAlreadyPosted(ownerRepo, 3, marker), true);
        assert.equal(modWith({}).commentAlreadyPosted(ownerRepo, 4, marker), false);
        assert.equal(modWith('junk').commentAlreadyPosted(ownerRepo, 5, marker), false);
        assert.equal(modWith([{ body: 'clean comment' }]).commentAlreadyPosted(ownerRepo, 6, marker), false);
    });
});

// ── anchor candidate guards (null / dup / cap) ───────────────────────────────

suite('tokenBurnAnalystPost.anchorNumbersFor: candidate guards', function () {
    test('unparsable stopActions are skipped, dupes collapse, MAX_ANCHORS caps', function () {
        var mod = loadPost();
        var noNumbers = mod.parseVerdict('{"verdict": "active-burn", "shapes": [], "stopActions": ["nothing parseable here"], "summary": "s"}');
        assert.deepEqual(mod.anchorNumbersFor(noNumbers, { keys: ['gh-not-a-number'] }), []);

        var dupes = mod.parseVerdict('{"verdict": "active-burn", "shapes": [], "stopActions": ["#77", "again #77", "anchor #88"], "summary": "s"}');
        assert.deepEqual(mod.anchorNumbersFor(dupes, null), [77, 88]);

        var stopActions = [];
        for (var i = 1; i <= 30; i++) stopActions.push('anchor #' + i);
        var capped = mod.parseVerdict(JSON.stringify({ verdict: 'active-burn', shapes: [], stopActions: stopActions, summary: 's' }));
        var anchors = mod.anchorNumbersFor(capped, null);
        assert.equal(anchors.length, 25);
        assert.equal(anchors[24], 25);
    });
});

// ── staged dossier guards (parseContext branches) ────────────────────────────

suite('tokenBurnAnalystPost.parseContext: tolerant shapes', function () {
    test('absent path, unreadable file, junk JSON, non-object JSON, garbage strikeFamily', function () {
        var mod = loadPost();
        assert.deepEqual(mod.parseContext(''), { filedIssues: [], agentSkipOnAnchor: {}, anchorPr: {}, keys: [] });

        var files = {};
        files['input/token_burn_analyst_context.md'] = 'not json at all {';
        assert.deepEqual(postModule({ files: files }).mod.parseContext('input/token_burn_analyst_context.md').filedIssues, []);

        files['input/token_burn_analyst_context.md'] = '"a json string"';
        var strCtx = postModule({ files: files }).mod.parseContext('input/token_burn_analyst_context.md');
        assert.deepEqual(strCtx, { filedIssues: [], agentSkipOnAnchor: {}, anchorPr: {}, keys: [] });

        files['input/token_burn_analyst_context.md'] = '{"strikeFamily": ["array form is garbage"]}';
        var arrCtx = postModule({ files: files }).mod.parseContext('input/token_burn_analyst_context.md');
        assert.deepEqual(arrCtx.keys, []);
        assert.deepEqual(arrCtx.agentSkipOnAnchor, {});

        files['input/token_burn_analyst_context.md'] = '{"strikeFamily": {"keys": ["gh-5"]}, "containment": {"filedIssues": "not an array", "agentSkipOnAnchor": "junk"}}';
        var halfCtx = postModule({ files: files }).mod.parseContext('input/token_burn_analyst_context.md');
        assert.deepEqual(halfCtx.keys, ['gh-5']);
        assert.deepEqual(halfCtx.filedIssues, []);
        assert.deepEqual(halfCtx.agentSkipOnAnchor, {});
    });
});
