/**
 * Unit tests for js/common/tokenBurnPredicates.js — P1–P6 fires and
 * non-fires, plus all nine §4 false-positive guards.
 *
 * Fixtures are generic (gh-123 / pr-45 / acme) and every piece of landing
 * evidence is hand-built into the evidence map — the predicates are pure,
 * so no dmtools/github global is ever touched here.
 */
/* global suite, test, assert, loadModule, makeRequire */

var predicates = loadModule('js/common/tokenBurnPredicates.js',
    makeRequire({
        './tokenBurnEval.js': loadModule('js/common/tokenBurnEval.js',
            makeRequire({ './tokenBurnEvalRows.js': loadModule('js/common/tokenBurnEvalRows.js', makeRequire({}), {}) }), {}),
        './tokenBurnStrikeBuild.js': loadModule('js/common/tokenBurnStrikeBuild.js', makeRequire({}), {}),
        './tokenBurnLandingEvidence.js': loadModule('js/common/tokenBurnLandingEvidence.js',
            makeRequire({ './tokenBurnEval.js': loadModule('js/common/tokenBurnEval.js',
                makeRequire({ './tokenBurnEvalRows.js': loadModule('js/common/tokenBurnEvalRows.js', makeRequire({}), {}) }), {}) }))
    }), {});

var NOW = Date.parse('2026-12-01T12:00:00Z');

function cfgOf(overrides) {
    var cfg = {
        graceMinutes: 15,
        strikeThreshold: 2,
        evalWindowRuns: 10,
        caps: { dev: 60, review: 40, rework: 50 },
        stormMultiplier: 2,
        volumeShortRunMinutes: 20,
        observeOnly: {},
        excludeWorkflows: ['token-burn.yml', 'ci-chaos.yml', 'ci-code-chaos.yml'],
        workflowFile: 'ai-teammate.yml',
        maxKeysPerTick: 25,
        perPage: 100,
        rowWindowBeforeMinutes: 2,
        verdictCommentMarkers: ['Automated PR Review Completed'],
        devBranchPrefix: 'ai/gh-',
        devLandedLabel: 'ai_developed'
    };
    for (var k in (overrides || {})) {
        if (overrides.hasOwnProperty(k)) cfg[k] = overrides[k];
    }
    return cfg;
}

function iso(minuteOffsetFromNow) {
    return new Date(NOW + minuteOffsetFromNow * 60000).toISOString();
}

/** A concluded run 60→50 minutes ago (outside grace by default). */
function run(id, key, leg, conclusion, startMin, endMin) {
    return {
        id: id,
        displayTitle: key + ' ' + (leg || 'leg'),
        conclusion: conclusion || 'success',
        status: 'completed',
        createdAt: iso(startMin !== undefined ? startMin : -60),
        updatedAt: iso(endMin !== undefined ? endMin : -50),
        url: 'https://example.com/acme/acme-org/actions/runs/' + id,
        workflowName: 'ai-teammate.yml'
    };
}

function row(leg, atMin, requests, source) {
    return { leg: leg, at: iso(atMin !== undefined ? atMin : -49),
        requests: requests === undefined ? 10 : requests,
        source: source === undefined ? 'reported' : source,
        total: 1000, prompt: 800, completion: 200, cacheRead: 0, model: 'acme-model' };
}

function pr(number, head, state, mergedAtMin) {
    return {
        number: number,
        headRefName: head,
        state: state || 'OPEN',
        mergedAt: mergedAtMin === undefined ? null : iso(mergedAtMin),
        url: 'https://example.com/acme/acme-org/pull/' + number
    };
}

function review(state, submittedMin) {
    return { state: state, submittedAt: iso(submittedMin === undefined ? -45 : submittedMin) };
}

function comment(body, createdMin) {
    return { body: body, createdAt: iso(createdMin === undefined ? -45 : createdMin) };
}

function commit(sha, dateMin) {
    return { sha: sha, date: iso(dateMin), message: 'acme work' };
}

function evidenceOf(overrides) {
    var evidence = {
        prs: { byNumber: {}, byHead: {} },
        labels: {},
        reviews: {},
        comments: {},
        commits: {}
    };
    var extra = overrides || {};
    for (var section in extra) {
        if (!extra.hasOwnProperty(section)) continue;
        if (section === 'prList') {
            for (var i = 0; i < extra.prList.length; i++) {
                var p = extra.prList[i];
                evidence.prs.byNumber[String(p.number)] = p;
                (evidence.prs.byHead[p.headRefName] = evidence.prs.byHead[p.headRefName] || []).push(p);
            }
        } else {
            evidence[section] = extra[section];
        }
    }
    return evidence;
}

/** Full probe of a synthetic tick: frame → predicates → strikes. */
function strikesOf(runs, rowsMap, evidenceOverrides, cfgOverrides) {
    var evalFrame = loadModule('js/common/tokenBurnEval.js',
        makeRequire({ './tokenBurnEvalRows.js': loadModule('js/common/tokenBurnEvalRows.js', makeRequire({}), {}) }), {});
    var frame = evalFrame.buildFrame({
        runs: runs, rowsMap: rowsMap, cfg: cfgOf(cfgOverrides), nowMs: NOW });
    return predicates.findStrikes(frame, evidenceOf(evidenceOverrides), cfgOf(cfgOverrides));
}

function predicateIds(strikes) {
    var ids = {};
    for (var i = 0; i < strikes.length; i++) ids[strikes[i].predicate] = true;
    return ids;
}

// ── P1 dev-landing ──────────────────────────────────────────────────────────

suite('P1 — dev green but no landing', function() {

    function devTick(extraEvidence) {
        var runs = [
            run(1, 'gh-123', 'dev', 'success', -120, -110),
            run(2, 'gh-123', 'dev', 'success', -60, -50)
        ];
        var rowsMap = { 'issue-123': [row('dev', -109), row('dev', -49)] };
        return strikesOf(runs, rowsMap, extraEvidence || {}, {});
    }

    test('fires: two consecutive green dev legs with no landing artifact', function() {
        var strikes = devTick();
        var ids = predicateIds(strikes);
        assert.ok(ids.P1, 'P1 strike expected, got ' + JSON.stringify(Object.keys(ids)));
        var strike = strikes.filter(function (s) { return s.predicate === 'P1'; })[0];
        assert.equal(strike.key, 'gh-123');
        assert.equal(strike.legType, 'dev');
        assert.equal(strike.streak, 2);
        assert.equal(strike.runs.length, 2);
        assert.ok(strike.missingPostconditions.length >= 3, 'all three postconditions missing');
        assert.ok(strike.missingPostconditions.join(' ').indexOf('no PR with head ai/gh-123') !== -1);
        assert.ok(strike.runs[0].url.indexOf('example.com') !== -1, 'generic fixture urls only');
    });

    test('does not fire: PR with head ai/gh-N exists (any state)', function() {
        assert.equal(predicateIds(devTick({
            prList: [pr(77, 'ai/gh-123', 'MERGED', -40)]
        })).P1, undefined);
    });

    test('does not fire: a commit on the branch inside the run window', function() {
        assert.equal(predicateIds(devTick({
            commits: { 'ai/gh-123': [commit('abc', -55)] }
        })).P1, undefined);
    });

    test('does not fire: ai_developed stamped on the issue', function() {
        assert.equal(predicateIds(devTick({
            labels: { '123': ['ai_developed'] }
        })).P1, undefined);
    });

    test('does not fire: commit OUTSIDE the run window (older than start)', function() {
        var ids = predicateIds(devTick({
            commits: { 'ai/gh-123': [commit('abc', -240)] }
        }));
        assert.ok(ids.P1, 'stale commit is not landing evidence');
    });

    test('first run of a key never fires (FP guard 4: not enough history)', function() {
        var strikes = strikesOf(
            [run(1, 'gh-123', 'dev', 'success', -60, -50)],
            { 'issue-123': [row('dev', -49)] }, {}, {});
        assert.equal(predicateIds(strikes).P1, undefined);
    });

    test('landing between violations resets the streak (§5.2)', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'dev', 'success', -300, -290),
            run(2, 'gh-123', 'dev', 'success', -120, -110),
            run(3, 'gh-123', 'dev', 'success', -60, -50)
        ], { 'issue-123': [row('dev', -288), row('dev', -109, 10), row('dev', -49)] },
        { commits: { 'ai/gh-123': [commit('abc', -115)] } }, {});
        assert.equal(predicateIds(strikes).P1, undefined,
            'landed middle run (commit -115 in its window) resets the streak');
    });

    test('a dev miss and a review miss are NOT a streak (§5.1 same leg)', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'dev', 'success', -120, -110),
            run(2, 'gh-123', 'review', 'success', -60, -50)
        ], { 'issue-123': [row('dev', -109), row('review', -49)] }, {}, {});
        var ids = predicateIds(strikes);
        assert.equal(ids.P1, undefined);
        assert.equal(ids.P2, undefined);
    });
});

// ── P2 review-landing ───────────────────────────────────────────────────────

suite('P2 — review green but no review artifact', function() {

    function reviewTick(extraEvidence) {
        var runs = [
            run(1, 'gh-123', 'review', 'success', -120, -110),
            run(2, 'gh-123', 'review', 'success', -60, -50)
        ];
        var rowsMap = { 'issue-123': [row('review', -109), row('review', -49)] };
        return strikesOf(runs, rowsMap, extraEvidence || {}, {});
    }

    test('fires: two green review legs, no review object, no verdict comment', function() {
        var ids = predicateIds(reviewTick());
        assert.ok(ids.P2, 'P2 strike expected');
    });

    test('does not fire: COMMENTED review after run start (FP guard 1: comment-only)', function() {
        assert.equal(predicateIds(reviewTick({
            prList: [pr(77, 'ai/gh-123', 'OPEN')],
            reviews: { '77': [review('COMMENTED', -45)] }
        })).P2, undefined);
    });

    test('does not fire: verdict comment on the ticket after run start', function() {
        assert.equal(predicateIds(reviewTick({
            comments: { '123': [comment('## 🔍 Automated PR Review Completed\n✅ APPROVED', -45)] }
        })).P2, undefined);
    });

    test('verdict comment BEFORE run start is not evidence', function() {
        var ids = predicateIds(reviewTick({
            comments: { '123': [comment('## 🔍 Automated PR Review Completed', -200)] }
        }));
        assert.ok(ids.P2, 'pre-run comment must not mask the missing landing');
    });

    test('APPROVED is not required — any review state counts (FP guard 1)', function() {
        assert.equal(predicateIds(reviewTick({
            prList: [pr(77, 'ai/gh-123', 'OPEN')],
            reviews: { '77': [review('CHANGES_REQUESTED', -45)] }
        })).P2, undefined);
    });

    test('pr-N keys review their own PR', function() {
        var strikes = strikesOf([
            run(1, 'pr-45', 'review', 'success', -120, -110),
            run(2, 'pr-45', 'review', 'success', -60, -50)
        ], { 'pr-45': [row('review', -109), row('review', -49)] }, {}, {});
        assert.ok(predicateIds(strikes).P2, 'pr-key review leg with no review object fires');
        var withReview = strikesOf([
            run(1, 'pr-45', 'review', 'success', -120, -110),
            run(2, 'pr-45', 'review', 'success', -60, -50)
        ], { 'pr-45': [row('review', -109), row('review', -49)] },
        { reviews: { '45': [review('APPROVED', -45)] } }, {});
        assert.equal(predicateIds(withReview).P2, undefined);
    });
});

// ── P3 rework-landing ───────────────────────────────────────────────────────

suite('P3 — rework green but no head movement', function() {

    function reworkTick(extraEvidence) {
        var runs = [
            run(1, 'pr-45', 'rework', 'success', -120, -110),
            run(2, 'pr-45', 'rework', 'success', -60, -50)
        ];
        var rowsMap = { 'pr-45': [row('rework', -109), row('rework', -49)] };
        return strikesOf(runs, rowsMap, extraEvidence || {}, {});
    }

    test('fires: two green rework legs with no commits, no merge, no verdict', function() {
        var ids = predicateIds(reworkTick());
        assert.ok(ids.P3, 'P3 strike expected');
    });

    test('does not fire: head branch moved inside the run window', function() {
        assert.equal(predicateIds(reworkTick({
            prList: [pr(45, 'acme/fix-45', 'OPEN')],
            commits: { 'acme/fix-45': [commit('abc', -55)] }
        })).P3, undefined);
    });

    test('does not fire: PR merged in the window (terminus)', function() {
        assert.equal(predicateIds(reworkTick({
            prList: [pr(45, 'acme/fix-45', 'MERGED', -40)]
        })).P3, undefined);
    });

    test('does not fire: cycle-closing verdict comment since run start', function() {
        assert.equal(predicateIds(reworkTick({
            comments: { '45': [comment('## 🔍 Automated PR Review Completed', -45)] }
        })).P3, undefined);
    });

    test('head-sha evidence tolerates pr records with snake_case heads', function() {
        var strikes = strikesOf([
            run(1, 'pr-45', 'rework', 'success', -120, -110),
            run(2, 'pr-45', 'rework', 'success', -60, -50)
        ], { 'pr-45': [row('rework', -109), row('rework', -49)] },
        { prList: [{ number: 45, head: { ref: 'acme/fix-45' }, state: 'OPEN', mergedAt: null }],
          commits: { 'acme/fix-45': [commit('abc', -55)] } }, {});
        assert.equal(predicateIds(strikes).P3, undefined);
    });
});

// ── P3 gh-1583 — leg-scoped cycle-closing markers ───────────────────────────

suite('P3 — leg-scoped cycle-closing markers (gh-1583)', function() {

    function reworkTick(extraEvidence) {
        return strikesOf([
            run(1, 'pr-45', 'rework', 'success', -120, -110),
            run(2, 'pr-45', 'rework', 'success', -60, -50)
        ], { 'pr-45': [row('rework', -109), row('rework', -49)] }, extraEvidence || {}, {});
    }

    test('does not fire: machine rework-lap record closes the cycle (no-op lap)', function() {
        assert.equal(predicateIds(reworkTick({
            comments: { '45': [comment('<!-- dmtools:rework-lap {"head":"b22c2e3","pushed":0,"resolved":0} -->', -45)] }
        })).P3, undefined);
    });

    test('does not fire: visible Rework Complete heading closes the cycle', function() {
        assert.equal(predicateIds(reworkTick({
            comments: { '45': [comment('## 🔧 Rework Complete — pr-45\n\naudit-only lap: nothing to fix', -45)] }
        })).P3, undefined);
    });

    test('missing reason names the markers that count for the rework leg', function() {
        var strikes = reworkTick({}).filter(function (s) { return s.predicate === 'P3'; });
        assert.equal(strikes.length, 1, 'P3 strike expected');
        var text = strikes[0].missingPostconditions.join(' | ');
        assert.ok(text.indexOf('no cycle-closing verdict comment') !== -1, 'P3 reason present');
        assert.ok(text.indexOf('dmtools:rework-lap') !== -1, 'reason names the lap marker');
        assert.ok(text.indexOf('Rework Complete') !== -1, 'reason names the completion heading');
        assert.ok(text.indexOf('Automated PR Review Completed') !== -1, 'reason names the review markers too');
    });
});

// ── P2 gh-1583 — review markers stay review-only ────────────────────────────

suite('P2 — review markers stay review-only (gh-1583)', function() {

    function reviewTick(extraEvidence) {
        return strikesOf([
            run(1, 'gh-123', 'review', 'success', -120, -110),
            run(2, 'gh-123', 'review', 'success', -60, -50)
        ], { 'issue-123': [row('review', -109), row('review', -49)] }, extraEvidence || {}, {});
    }

    test('fires: rework markers alone never satisfy the review verdict comment', function() {
        var ids = predicateIds(reviewTick({
            comments: { '123': [
                comment('<!-- dmtools:rework-lap {"head":"abc","pushed":0,"resolved":0} -->', -45),
                comment('## 🔧 Rework Complete — gh-123', -44)
            ] }
        }));
        assert.ok(ids.P2, 'a rework lap record must not count as review landing');
    });

    test('does not fire: a body carrying a review marker counts regardless of rework markers', function() {
        assert.equal(predicateIds(reviewTick({
            comments: { '123': [comment('## 🔍 Automated PR Review Completed\n<!-- dmtools:rework-lap {} -->', -45)] }
        })).P2, undefined);
    });
});

// ── gh-1583 — verdict marker overrides ──────────────────────────────────────

suite('verdict marker overrides (gh-1583)', function() {

    function reviewTickCfg(evidence, cfgOverrides) {
        return strikesOf([
            run(1, 'gh-123', 'review', 'success', -120, -110),
            run(2, 'gh-123', 'review', 'success', -60, -50)
        ], { 'issue-123': [row('review', -109), row('review', -49)] }, evidence, cfgOverrides);
    }

    function reworkTickCfg(evidence, cfgOverrides) {
        return strikesOf([
            run(1, 'pr-45', 'rework', 'success', -120, -110),
            run(2, 'pr-45', 'rework', 'success', -60, -50)
        ], { 'pr-45': [row('rework', -109), row('rework', -49)] }, evidence, cfgOverrides);
    }

    test('verdictCommentMarkers override still honored on the review leg', function() {
        assert.equal(predicateIds(reviewTickCfg({
            comments: { '123': [comment('Custom Verdict Close', -45)] }
        }, { verdictCommentMarkers: ['Custom Verdict Close'] })).P2, undefined,
        'configured override marker counts for P2');
        assert.ok(predicateIds(reviewTickCfg({
            comments: { '123': [comment('## 🔍 Automated PR Review Completed', -45)] }
        }, { verdictCommentMarkers: ['Custom Verdict Close'] })).P2,
        'default review marker is out of scope once the override replaces it');
    });

    test('rework set derives from the verdictCommentMarkers override ∪ rework markers', function() {
        assert.equal(predicateIds(reworkTickCfg({
            comments: { '45': [comment('<!-- dmtools:rework-lap {"head":"abc","pushed":0,"resolved":0} -->', -45)] }
        }, { verdictCommentMarkers: ['Custom Verdict Close'] })).P3, undefined,
        'lap record counts even with a review-marker override active');
    });

    test('reworkVerdictCommentMarkers replaces the whole rework set', function() {
        assert.ok(predicateIds(reworkTickCfg({
            comments: { '45': [comment('<!-- dmtools:rework-lap {"head":"abc","pushed":0,"resolved":0} -->', -45)] }
        }, { reworkVerdictCommentMarkers: ['Custom Rework Close'] })).P3,
        'lap record is out of scope once the rework override replaces the set');
        assert.equal(predicateIds(reworkTickCfg({
            comments: { '45': [comment('Custom Rework Close', -45)] }
        }, { reworkVerdictCommentMarkers: ['Custom Rework Close'] })).P3, undefined,
        'configured rework override marker counts');
    });
});

// ── gh-1583 — verdict marker defaults cannot drift ──────────────────────────

suite('verdict marker defaults cannot drift (gh-1583)', function() {

    function realLandingEvidence() {
        return loadModule('js/common/tokenBurnLandingEvidence.js',
            makeRequire({ './tokenBurnEval.js': loadModule('js/common/tokenBurnEval.js',
                makeRequire({ './tokenBurnEvalRows.js': loadModule('js/common/tokenBurnEvalRows.js',
                    makeRequire({}), {}) }), {}) }), {});
    }

    function realReworkLoopGuard() {
        return loadModule('js/common/reworkLoopGuard.js', makeRequire({
            './machineAuthor.js': loadModule('js/common/machineAuthor.js', makeRequire({}), {}),
            './reviewVerdicts.js': loadModule('js/common/reviewVerdicts.js', makeRequire({}), {})
        }), {});
    }

    test('the review default list stays the verified machine-verdict pair', function() {
        var le = realLandingEvidence();
        assert.equal(le.DEFAULT_VERDICT_COMMENT_MARKERS.length, 2);
        assert.equal(le.DEFAULT_VERDICT_COMMENT_MARKERS[0], 'Automated PR Review Completed');
        assert.equal(le.DEFAULT_VERDICT_COMMENT_MARKERS[1], 'Automated Code Review');
    });

    test('markersOf honors the cfg override; reworkMarkersOf unions it with the rework markers', function() {
        var le = realLandingEvidence();
        assert.deepEqual(le.markersOf({ verdictCommentMarkers: ['X'] }), ['X']);
        assert.deepEqual(le.markersOf({}), ['Automated PR Review Completed', 'Automated Code Review']);
        assert.deepEqual(le.reworkMarkersOf({ verdictCommentMarkers: ['X'] }),
            ['X', 'Rework Complete', 'dmtools:rework-lap']);
        // A rework marker already in the override must not be duplicated.
        assert.deepEqual(le.reworkMarkersOf({ verdictCommentMarkers: ['Rework Complete'] }),
            ['Rework Complete', 'dmtools:rework-lap']);
    });

    test('the machine lap marker string matches reworkLoopGuard.LAP_MARKER_PREFIX', function() {
        var le = realLandingEvidence();
        var guard = realReworkLoopGuard();
        assert.ok(guard.LAP_MARKER_PREFIX.indexOf(le.REWORK_LAP_MARKER) !== -1,
            'token-burn lap marker must stay a substring of the rework lap marker format');
        var body = guard.buildLapMarker('abc123', 0, 0, 'https://example.com/r/actions/runs/1');
        assert.ok(body.indexOf(le.REWORK_LAP_MARKER) !== -1, 'built lap markers carry the marker');
    });
});

// ── P4 token-row integrity ──────────────────────────────────────────────────

suite('P4a — rows with empty source', function() {

    test('fires: two consecutive rows with source "" on the same (key, leg)', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'dev', 'success', -120, -110),
            run(2, 'gh-123', 'dev', 'success', -60, -50)
        ], { 'issue-123': [row('dev', -109, 10, ''), row('dev', -49, 10, '')] }, {}, {});
        var ids = predicateIds(strikes);
        assert.ok(ids.P4a, 'P4a strike expected');
        var strike = strikes.filter(function (s) { return s.predicate === 'P4a'; })[0];
        assert.equal(strike.rows.length, 2);
        assert.equal(strike.rows[0].source, '');
    });

    test('does not fire: estimated is a legitimate source (FP guard 9)', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'dev', 'success', -120, -110),
            run(2, 'gh-123', 'dev', 'success', -60, -50)
        ], { 'issue-123': [row('dev', -109, 10, ''), row('dev', -49, 10, 'estimated')] }, {}, {});
        assert.equal(predicateIds(strikes).P4a, undefined);
    });

    test('does not fire: a single empty row (not enough history)', function() {
        var strikes = strikesOf(
            [run(1, 'gh-123', 'dev', 'success', -60, -50)],
            { 'issue-123': [row('dev', -49, 10, '')] }, {}, {});
        assert.equal(predicateIds(strikes).P4a, undefined);
    });

    test('strikes pair by legType: two empty review rows do not join empty dev rows', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'dev', 'success', -120, -110),
            run(2, 'gh-123', 'dev', 'success', -60, -50)
        ], { 'issue-123': [row('dev', -109, 10, ''), row('review', -49, 10, '')] }, {}, {});
        assert.equal(predicateIds(strikes).P4a, undefined);
    });
});

suite('P4b — concluded runs with no token row', function() {

    test('fires: two consecutive rowless runs older than grace', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'dev', 'success', -300, -290),
            run(2, 'gh-123', 'review', 'success', -60, -50)
        ], {}, {}, {});
        var ids = predicateIds(strikes);
        assert.ok(ids.P4b, 'P4b strike expected');
        var strike = strikes.filter(function (s) { return s.predicate === 'P4b'; })[0];
        assert.equal(strike.legType, null, 'no row → no legType');
        assert.equal(strike.streak, 2);
    });

    test('does not fire: rowless run still inside grace (row may land)', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'dev', 'success', -12, -8)
        ], {}, {}, {});
        assert.equal(predicateIds(strikes).P4b, undefined);
    });

    test('does not fire: a run WITH a row resets the walk (§5.2)', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'dev', 'success', -300, -290),
            run(2, 'gh-123', 'dev', 'success', -60, -50)
        ], { 'issue-123': [row('dev', -49)] }, {}, {});
        assert.equal(predicateIds(strikes).P4b, undefined);
    });

    test('does not fire: short rowless failure runs (<3 min pre-agent infra/install failure) are skipped', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'rework', 'failure', -300, -299),
            run(2, 'gh-123', 'rework', 'failure', -60, -59)
        ], {}, {}, {});
        assert.equal(predicateIds(strikes).P4b, undefined,
            '1-minute rowless red runs are pre-agent infra failures, not token burn');
    });

    test('still fires: long rowless failure runs (>=3 min) count as P4b', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'rework', 'failure', -300, -290),
            run(2, 'gh-123', 'rework', 'failure', -60, -50)
        ], {}, {}, {});
        assert.ok(predicateIds(strikes).P4b,
            '10-minute rowless failure runs burned agent time without landing a row');
    });

    test('does not fire: fast rowless SUCCESS runs (guard no-op legs, gh-1615) are skipped', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'review', 'success', -300, -299),
            run(2, 'gh-123', 'review', 'success', -60, -59)
        ], {}, {}, {});
        assert.equal(predicateIds(strikes).P4b, undefined,
            '1-minute rowless success runs are the guard latch-off / duplicate-dispatch shape — zero AI work');
    });

    test('does not fire: a fast success no-op does not count toward the streak (gh-1615)', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'review', 'success', -300, -299), // the guard no-op — exempt, walk continues past it
            run(2, 'gh-123', 'review', 'success', -60, -50)    // the long-tail leg — the only violating run
        ], {}, {}, {});
        assert.equal(predicateIds(strikes).P4b, undefined,
            'the live gh-1615 case: streak 1 < threshold 2 — no strike');
    });

    test('still fires: slow rowless SUCCESS runs count (the exemption is fast-only)', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'review', 'success', -300, -290),
            run(2, 'gh-123', 'review', 'success', -60, -50)
        ], {}, {}, {});
        assert.ok(predicateIds(strikes).P4b,
            'a 10-minute rowless success run burned agent time — the no-op exemption must not cover it');
    });

    test('does not fire: a zero-token no-op row joins and resets the walk (gh-1615)', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'review', 'success', -300, -290),
            run(2, 'gh-123', 'review', 'success', -60, -50)
        ], { 'issue-123': [row('review', -289, 0, 'no-op'), row('review', -49, 0, 'no-op')] }, {}, {});
        assert.equal(predicateIds(strikes).P4b, undefined,
            'published no-op rows join their runs — every walk step resets');
        assert.equal(predicateIds(strikes).P4a, undefined,
            'no-op is a legitimate source — never the P4a empty-source population');
    });
});

// ── P5 volume-vs-landing ────────────────────────────────────────────────────

suite('P5 — heavy request volume without landing', function() {

    function heavyTick(requests, extraEvidence, cfgOverrides) {
        var runs = [
            run(1, 'gh-123', 'dev', 'success', -120, -110),
            run(2, 'gh-123', 'dev', 'success', -60, -50)
        ];
        var rowsMap = { 'issue-123': [row('dev', -109, requests), row('dev', -49, requests)] };
        return strikesOf(runs, rowsMap, extraEvidence || {}, cfgOverrides || {});
    }

    test('fires: two consecutive rows over the dev cap with no landing', function() {
        var strikes = heavyTick(70);
        var ids = predicateIds(strikes);
        assert.ok(ids.P5, 'P5 strike expected');
        var strike = strikes.filter(function (s) { return s.predicate === 'P5'; })[0];
        assert.equal(strike.streak, 2);
        assert.equal(strike.rows[0].requests, 70);
    });

    test('does not fire: high volume BUT the leg landed', function() {
        assert.equal(predicateIds(heavyTick(70, {
            prList: [pr(77, 'ai/gh-123', 'OPEN')]
        })).P5, undefined);
    });

    test('does not fire: volume below the cap and a long run', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'dev', 'success', -160, -120),
            run(2, 'gh-123', 'dev', 'success', -60, -20)
        ], { 'issue-123': [row('dev', -119, 50), row('dev', -19, 50)] }, {}, {});
        assert.equal(predicateIds(strikes).P5, undefined,
            '50 < cap 60 and both runs longer than volumeShortRunMinutes');
    });

    test('short run at half the cap fires (S6 proxy)', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'dev', 'success', -30, -20),
            run(2, 'gh-123', 'dev', 'success', -60, -50)
        ], { 'issue-123': [row('dev', -19, 31), row('dev', -49, 31)] }, {}, {});
        var p5 = strikes.filter(function (s) { return s.predicate === 'P5'; });
        assert.equal(p5.length, 1, 'one strike for the pair');
        assert.equal(p5[0].streak, 2);
    });

    test('storm: a single row at cap × multiplier fires immediately', function() {
        var strikes = strikesOf(
            [run(1, 'gh-123', 'dev', 'success', -60, -50)],
            { 'issue-123': [row('dev', -49, 120)] }, {}, {});
        var p5 = strikes.filter(function (s) { return s.predicate === 'P5'; });
        assert.equal(p5.length, 1);
        assert.equal(p5[0].streak, 1);
        assert.equal(p5[0].storm, true);
    });

    test('storm below multiplier and below threshold does not fire', function() {
        var strikes = strikesOf(
            [run(1, 'gh-123', 'dev', 'success', -60, -50)],
            { 'issue-123': [row('dev', -49, 100)] }, {}, {});
        assert.equal(predicateIds(strikes).P5, undefined);
    });

    test('caps patch per leg: review cap 40 governs review legs', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'review', 'success', -120, -110),
            run(2, 'gh-123', 'review', 'success', -60, -50)
        ], { 'issue-123': [row('review', -109, 45), row('review', -49, 45)] }, {}, {});
        assert.ok(predicateIds(strikes).P5, '45 ≥ review cap 40 fires');
    });
});

// ── P6 red-after-spend ──────────────────────────────────────────────────────

suite('P6 — red run after heavy spend', function() {

    test('fires: single red run at/over cap with no landing (threshold 1)', function() {
        var strikes = strikesOf(
            [run(1, 'gh-123', 'dev', 'failure', -60, -50)],
            { 'issue-123': [row('dev', -49, 70)] }, {}, {});
        var p6 = strikes.filter(function (s) { return s.predicate === 'P6'; });
        assert.equal(p6.length, 1);
        assert.equal(p6[0].streak, 1);
    });

    test('fires on timed_out too', function() {
        var strikes = strikesOf(
            [run(1, 'gh-123', 'rework', 'timed_out', -60, -50)],
            { 'issue-123': [row('rework', -49, 60)] }, {}, {});
        assert.ok(predicateIds(strikes).P6);
    });

    test('does not fire: red run below the cap', function() {
        var strikes = strikesOf(
            [run(1, 'gh-123', 'dev', 'failure', -60, -50)],
            { 'issue-123': [row('dev', -49, 10)] }, {}, {});
        assert.equal(predicateIds(strikes).P6, undefined);
    });

    test('does not fire: red run with a landing artifact', function() {
        var strikes = strikesOf(
            [run(1, 'gh-123', 'dev', 'failure', -60, -50)],
            { 'issue-123': [row('dev', -49, 70)] },
            { prList: [pr(77, 'ai/gh-123', 'MERGED', -40)] }, {});
        assert.equal(predicateIds(strikes).P6, undefined);
    });

    test('does not fire: an older red followed by a green leg (latest-only)', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'dev', 'failure', -120, -110),
            run(2, 'gh-123', 'dev', 'success', -60, -50)
        ], { 'issue-123': [row('dev', -109, 70), row('dev', -49, 10)] }, {}, {});
        assert.equal(predicateIds(strikes).P6, undefined,
            'the failure streak surface is ci-heal\'s; defender checks the latest only');
    });
});

// ── MAJOR-1 — evidence coverage gates the landing predicates ────────────────

suite('coverage (MAJOR-1) — uncovered keys never fabricate landing strikes', function() {

    function twoGreenDevRuns(key, idBase) {
        return [
            run(idBase, key, 'dev', 'success', -120, -110),
            run(idBase + 1, key, 'dev', 'success', -60, -50)
        ];
    }

    test('beyond-cap key: landed key gets NO strike; covered broken key still strikes', function() {
        // gh-126 is "key #26" — really landed (PR open), but BEYOND the
        // evidence cap (coveredKeys lacks it); gh-100 is covered with no
        // landing evidence at all.
        var runs = twoGreenDevRuns('gh-100', 1).concat(twoGreenDevRuns('gh-126', 9));
        var strikes = strikesOf(runs,
            { 'issue-100': [row('dev', -109), row('dev', -49)],
              'issue-126': [row('dev', -109), row('dev', -49)] },
            { coveredKeys: { 'gh-100': true },
              prList: [pr(178, 'ai/gh-126', 'OPEN')] },
            {});
        var p1 = strikes.filter(function (s) { return s.predicate === 'P1'; });
        assert.equal(p1.length, 1, 'exactly one P1 strike');
        assert.equal(p1[0].key, 'gh-100', 'the covered key strikes; the unprobed key never does');
    });

    test('P4a/P4b still run for uncovered keys (tick-wide data)', function() {
        var runs = twoGreenDevRuns('gh-126', 9);
        var strikes = strikesOf(runs, {}, { coveredKeys: {} }, {});
        var ids = predicateIds(strikes);
        assert.ok(ids.P4b, 'rowless-run integrity needs no per-key probing');
        assert.equal(ids.P1, undefined, 'landing predicates suppressed when unprobed');
        var p4aStrikes = strikesOf([
            run(1, 'gh-126', 'dev', 'success', -120, -110),
            run(2, 'gh-126', 'dev', 'success', -60, -50)
        ], { 'issue-126': [row('dev', -109, 10, ''), row('dev', -49, 10, '')] },
        { coveredKeys: {} }, {});
        assert.ok(predicateIds(p4aStrikes).P4a, 'P4a likewise survives without coverage');
    });

    test('absent coveredKeys (hand-built evidence) means fully covered', function() {
        var strikes = strikesOf(twoGreenDevRuns('gh-100', 1),
            { 'issue-100': [row('dev', -109), row('dev', -49)] }, {}, {});
        assert.ok(predicateIds(strikes).P1, 'manual evidence maps keep the legacy behavior');
    });
});

// ── MINOR-1 — unknown legs carry no cap ⇒ no P5/P6 ──────────────────────────

suite('unknown-leg volume (MINOR-1)', function() {

    test('no P5/P6 for a leg without its own cap, whatever the volume', function() {
        var strikes = strikesOf(
            [run(1, 'gh-123', 'analyst', 'failure', -60, -50)],
            { 'issue-123': [row('analyst', -49, 999)] }, {}, {});
        var ids = predicateIds(strikes);
        assert.equal(ids.P5, undefined, 'no maxCap fallback');
        assert.equal(ids.P6, undefined, 'red-after-spend needs a capped leg too');
    });

    test('no P5 for an unknown leg even on a short high-volume run', function() {
        var strikes = strikesOf(
            [run(1, 'gh-123', 'analyst', 'success', -30, -20)],
            { 'issue-123': [row('analyst', -19, 999)] }, {}, {});
        assert.equal(predicateIds(strikes).P5, undefined);
    });

    test('capped legs still fire exactly as before (dev cap 60)', function() {
        var strikes = strikesOf(
            [run(1, 'gh-123', 'dev', 'failure', -60, -50)],
            { 'issue-123': [row('dev', -49, 70)] }, {}, {});
        assert.ok(predicateIds(strikes).P6, 'capped leg red-after-spend unchanged');
    });
});


// ── fix round 2 — strikes evaluate on REAL bridge records end-to-end ────────

suite('real bridge shape — strikes still evaluate (live-scope fix)', function() {

    function rawRunsPair() {
        return [
            { id: 1, name: 'gh-123 · ${{ github.event_name }} …', path: '.github/workflows/ai-teammate.yml',
                display_title: 'gh-123 dev', conclusion: 'success',
                created_at: iso(-120), updated_at: iso(-110),
                html_url: 'https://example.com/acme/acme-org/actions/runs/1' },
            { id: 2, name: 'gh-123 · ${{ github.event_name }} …', path: '.github/workflows/ai-teammate.yml',
                display_title: 'gh-123 dev', conclusion: 'success',
                created_at: iso(-60), updated_at: iso(-50),
                html_url: 'https://example.com/acme/acme-org/actions/runs/2' }
        ];
    }

    test('two green dev legs on raw records produce the P1 strike', function() {
        var strikes = strikesOf(rawRunsPair(),
            { 'issue-123': [row('dev', -109), row('dev', -49)] }, {}, {});
        var p1 = strikes.filter(function (s) { return s.predicate === 'P1'; });
        assert.equal(p1.length, 1, 'the scope guard no longer blinds the defender');
        assert.equal(p1[0].key, 'gh-123');
        assert.equal(p1[0].legType, 'dev');
        assert.equal(p1[0].runs.length, 2);
    });

    test('chaos-path records yield nothing on the same fixture', function() {
        var runs = rawRunsPair().map(function (r) {
            r.path = '.github/workflows/ci-chaos.yml';
            return r;
        });
        assert.equal(strikesOf(runs,
            { 'issue-123': [row('dev', -109), row('dev', -49)] }, {}, {}).length, 0);
    });
});

// ── drill night (fix round 3) — post-merge landing-history anchor ───────────

suite('drill night — post-merge keys never re-flag (DEFECT #1)', function() {

    /** Drill-recorded live shape: two dead reviews (46711259988,
     * 46711872544), the machine's clean retry (46713178863) whose formal
     * review is INVISIBLE post-merge, a gate-skipped no-row leg (46713905052) that
     * joins the neighbor row, and PR #155 machine-merged mid-drill. */
    function pr155Runs() {
        return [
            run(46711259988, 'pr-155', 'review', 'success', -120, -110),
            run(46711872544, 'pr-155', 'review', 'success', -60, -50),
            run(46713178863, 'pr-155', 'review', 'success', -12, -10),
            run(46713905052, 'pr-155', 'review', 'success', -6, -5)
        ];
    }

    function pr155Rows() {
        // dead1 7 req, dead2 5 req, cleanRetry 8 req; the gate-skipped leg
        // has NO row of its own — its window overlaps the retry's row and
        // joins it (the drill's "skipped legs join neighbor rows").
        return { 'pr-155': [row('review', -109, 7), row('review', -49, 5), row('review', -9, 8)] };
    }

    test('merged key: landed-clean runs never re-flag (P2 streak stays dead)', function() {
        var strikes = strikesOf(pr155Runs(), pr155Rows(), {
            coveredKeys: { 'pr-155': true },
            prList: [pr(155, 'acme/review-155', 'MERGED', -7)]
            // reviews/comments EMPTY — post-merge evidence loss is the defect
        }, {});
        var p2 = strikes.filter(function (s) { return s.predicate === 'P2'; });
        assert.equal(p2.length, 0,
            'the merge is landing-history for the key: no re-file on enforcing ticks');
        assert.equal(strikes.length, 0, 'the merged key is fully silent');
    });

    test('the same dead pair on an OPEN PR still strikes (no over-masking)', function() {
        var strikes = strikesOf(pr155Runs().slice(0, 2), {
            'pr-155': [row('review', -109, 7), row('review', -49, 5)]
        }, {
            coveredKeys: { 'pr-155': true },
            prList: [pr(155, 'acme/review-155', 'OPEN')]
        }, {});
        var p2 = strikes.filter(function (s) { return s.predicate === 'P2'; });
        assert.equal(p2.length, 1, 'open-PR dead reviews still fire');
        assert.equal(p2[0].streak, 2);
    });

    test('P3 symmetric: a merged PR terminates the rework surface', function() {
        var runs = [
            run(46714276077, 'pr-157', 'rework', 'success', -120, -110),
            run(46715087413, 'pr-157', 'rework', 'success', -60, -50)
        ];
        var rowsMap = { 'pr-157': [row('rework', -109, 4), row('rework', -49, 3)] };
        var merged = strikesOf(runs, rowsMap, {
            coveredKeys: { 'pr-157': true },
            prList: [pr(157, 'acme/fix-157', 'MERGED', -40)]
        }, {});
        assert.equal(predicateIds(merged).P3, undefined,
            'post-merge head movement is unobservable — the merge is the landing');
        var open = strikesOf(runs, rowsMap, {
            coveredKeys: { 'pr-157': true },
            prList: [pr(157, 'acme/fix-157', 'OPEN')]
        }, {});
        assert.ok(predicateIds(open).P3, 'open-PR no-op rework still fires');
    });
});

// ── drill night (fix round 3) — pr-156 clearance determinism (OBSERVATION #2) ─

suite('drill night — pr-156 P5/P6 clearance is deterministic', function() {

    /** S5 shapes from notes-drills.md: v1 green under-cap-but-short run
     * (46711966321, 33 req), the engineered red leg (46714822874, failure,
     * 47 req ≥ cap 40), and the machine's clean review leg (4671549810)
     * that landed 18:34 — after the raced tick 46715915142. */
    function pr156StateA() {
        return [
            run(46711966321, 'pr-156', 'review', 'success', -60, -50),
            run(46714822874, 'pr-156', 'review', 'failure', -30, -20)
        ];
    }

    function pr156RowsA() {
        return { 'pr-156': [row('review', -49, 33), row('review', -21, 47)] };
    }

    test('state A (raced tick): P5 strike + P6 observed strike on the red leg', function() {
        var strikes = strikesOf(pr156StateA(), pr156RowsA(), {
            coveredKeys: { 'pr-156': true }, prList: [pr(156, 'acme/review-156', 'OPEN')]
        }, {});
        var ids = predicateIds(strikes);
        assert.ok(ids.P6, 'red-after-spend captured (observe-only in production)');
        assert.ok(ids.P5, 'short-run/high-volume proxy rides the same rows');
        var p6 = strikes.filter(function (s) { return s.predicate === 'P6'; })[0];
        assert.equal(p6.streak, 1);
        assert.equal(p6.runs[0].conclusion, 'failure');
        assert.equal(p6.rows[0].requests, 47);
    });

    test('state B (closing tick): the landed clean review clears BOTH deterministically', function() {
        var runs = pr156StateA().concat([
            run(4671549810, 'pr-156', 'review', 'success', -12, -8)
        ]);
        var rowsMap = { 'pr-156': [row('review', -49, 33), row('review', -21, 47), row('review', -7, 12)] };
        var strikes = strikesOf(runs, rowsMap, {
            coveredKeys: { 'pr-156': true },
            prList: [pr(156, 'acme/review-156', 'OPEN')],
            reviews: { '156': [review('COMMENTED', -7)] },
            comments: { '156': [comment('## Automated Code Review — APPROVE', -8)] }
        }, {});
        var ids = predicateIds(strikes);
        assert.equal(ids.P6, undefined, 'P6 is latest-only: the newest leg is green');
        assert.equal(ids.P5, undefined, 'P5 streak resets on the landed clean leg');
        assert.equal(strikes.length, 0, 'pr-156 fully cleared — the observed 2 → 0 flip');
    });

    test('verdicts are a pure function of the tick inputs (same input → same strikes)', function() {
        var evidence = { coveredKeys: { 'pr-156': true }, prList: [pr(156, 'acme/review-156', 'OPEN')] };
        var one = strikesOf(pr156StateA(), pr156RowsA(), evidence, {});
        var two = strikesOf(pr156StateA(), pr156RowsA(), evidence, {});
        assert.deepEqual(one, two, 'no hidden state — reruns reproduce byte-identical verdicts');
    });
});

// ── PR #1576 r2 — FINDING 1 (one prefix knob) + FINDING 2 (marker union) ────

suite('landing evidence — cfg prefix + marker-comment union (PR #1576 r2)', function() {

    function familyFrame() {
        return { key: 'gh-123', kind: 'issue', number: 123,
            sourceKeys: ['gh-123', 'pr-500'], rows: [], runs: [] };
    }

    function obs(startedMin) {
        return { startedMs: Date.parse(iso(startedMin)),
            endedMs: Date.parse(iso(startedMin + 10)),
            row: { leg: 'review', at: iso(startedMin + 11), requests: 10 } };
    }

    function cfgOfPrefix(prefix) {
        return { devBranchPrefix: prefix || 'ai/gh-', graceMinutes: 15,
            verdictCommentMarkers: ['Automated PR Review Completed'] };
    }

    test('FINDING 1: review objects on team/gh-N head are landing evidence under a custom prefix', function() {
        var evidence = { prs: { byNumber: {}, byHead: {
                'team/gh-123': [pr(77, 'team/gh-123', 'OPEN')] } },
            reviews: { '77': [review('COMMENTED', -45)] },
            comments: {}, labels: {}, commits: {} };
        var ctxEvidence = Object.assign({}, evidence);
        var result = predicates.landingEvidence('review', familyFrame(), obs(-60), ctxEvidence,
            cfgOfPrefix('team/gh-'));
        assert.equal(result.landed, true, 'the review object on PR 77 (head team/gh-123) lands the leg');
        assert.equal(result.missing.join(' ').indexOf('no review object') === -1, true,
            'no false "no review object" postcondition under the custom prefix');
    });

    test('FINDING 1: a MERGED team/gh-N PR is the landing-history anchor under a custom prefix', function() {
        var result = predicates.landingEvidence('review', familyFrame(), obs(-60), {
            prs: { byNumber: {}, byHead: { 'team/gh-123': [pr(77, 'team/gh-123', 'MERGED', -40)] } },
            reviews: {}, comments: {}, labels: {}, commits: {}
        }, cfgOfPrefix('team/gh-'));
        assert.equal(result.missing.join(' ').indexOf('PR not merged yet') === -1, true,
            'keyPrs honors cfg.devBranchPrefix (the old code looked at ai/gh-123 and saw nothing)');
    });

    test('FINDING 2: a verdict marker on the MEMBER PR thread lands the leg (no issue marker)', function() {
        var result = predicates.landingEvidence('review', familyFrame(), obs(-60), {
            prs: { byNumber: {}, byHead: {} },
            reviews: {},
            comments: { '123': [], '500': [comment('## 🔍 Automated PR Review Completed\n✅ APPROVED', -45)] },
            labels: {}, commits: {}
        }, cfgOfPrefix());
        assert.equal(result.landed, true, 'union semantics: found on the member PR conversation = landed');
        assert.equal(result.missing.join(' ').indexOf('no verdict comment') === -1, true);
    });

    test('FINDING 2: a verdict marker on the ANCHOR ISSUE lands the leg (no PR thread)', function() {
        var result = predicates.landingEvidence('review', familyFrame(), obs(-60), {
            prs: { byNumber: {}, byHead: {} },
            reviews: {},
            comments: { '123': [comment('## Automated PR Review Completed', -45)] },
            labels: {}, commits: {}
        }, cfgOfPrefix());
        assert.equal(result.landed, true, 'the anchor-issue surface still works');
    });

    test('FINDING 2: marker on NEITHER surface keeps the postcondition missing', function() {
        var result = predicates.landingEvidence('review', familyFrame(), obs(-60), {
            prs: { byNumber: {}, byHead: {} }, reviews: {},
            comments: { '123': [], '500': [comment('chatter without the marker', -45)] },
            labels: {}, commits: {}
        }, cfgOfPrefix());
        assert.equal(result.landed, false);
        assert.ok(result.missing.join(' ').indexOf('no verdict comment') !== -1,
            'non-marker chatter is not landing evidence on any surface');
    });

    test('FINDING 2: the rework leg unions the surfaces too', function() {
        var result = predicates.landingEvidence('rework', familyFrame(), obs(-60), {
            prs: { byNumber: {}, byHead: {} },
            reviews: {},
            comments: { '500': [comment('## Automated PR Review Completed', -45)] },
            labels: {}, commits: {}
        }, cfgOfPrefix());
        assert.equal(result.missing.join(' ').indexOf('no cycle-closing verdict comment') === -1, true,
            'the cycle-closing marker on the member PR thread lands the rework leg');
    });

    test('FINDING 2: a standalone pr entity still probes its own PR-as-issue thread', function() {
        var standalone = { key: 'pr-45', kind: 'pr', number: 45, sourceKeys: ['pr-45'], rows: [], runs: [] };
        var result = predicates.landingEvidence('review', standalone, obs(-60), {
            prs: { byNumber: {}, byHead: {} }, reviews: {},
            comments: { '45': [comment('chatter without the marker', -45)] },
            labels: {}, commits: {}
        }, cfgOfPrefix());
        assert.ok(result.missing.join(' ').indexOf('no review object') !== -1,
            'no formal review object → still missing');
        var landed = predicates.landingEvidence('review', standalone, obs(-60), {
            prs: { byNumber: {}, byHead: {} },
            reviews: {},
            comments: { '45': [comment('## Automated PR Review Completed', -45)] },
            labels: {}, commits: {}
        }, cfgOfPrefix());
        assert.ok(landed.missing.join(' ').indexOf('no verdict comment') === -1,
            'the marker on the PR thread (ticket 45) lands a standalone pr leg');
    });
});

// ── the nine §4 FP guards, end-to-end ───────────────────────────────────────

suite('FP guards §4 — each row pinned by a probe-level test', function() {

    test('guard 2 (in-progress legs): a frame of only active runs yields nothing', function() {
        var strikes = strikesOf([
            { id: 1, displayTitle: 'gh-123 dev', conclusion: 'in_progress', status: 'in_progress',
                createdAt: iso(-60), updatedAt: iso(-60), workflowName: 'ai-teammate.yml',
                url: 'https://example.com/r/1' },
            { id: 2, displayTitle: 'gh-123 dev', conclusion: null, status: 'queued',
                createdAt: iso(-50), updatedAt: iso(-50), workflowName: 'ai-teammate.yml',
                url: 'https://example.com/r/2' }
        ], { 'issue-123': [row('dev', -49)] }, {}, {});
        assert.equal(strikes.length, 0);
    });

    test('guard 5 (cancelled twins): cancelled neither counts nor resets', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'dev', 'success', -300, -290),
            run(2, 'gh-123', 'dev', 'cancelled', -200, -195),
            run(3, 'gh-123', 'dev', 'success', -60, -50)
        ], { 'issue-123': [row('dev', -288), row('dev', -49)] }, {}, {});
        var ids = predicateIds(strikes);
        assert.ok(ids.P1, 'the cancelled twin between the two violations is invisible');
        var p1 = strikes.filter(function (s) { return s.predicate === 'P1'; })[0];
        assert.equal(p1.streak, 2, 'streak counts only the two concluded violations');
    });

    test('guard 6 (@fa scope): fa-universal runs never enter the frame', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'dev', 'success', -120, -110),
            run(2, 'gh-123', 'dev', 'success', -60, -50)
        ].map(function (r) { r.workflowName = 'fa-universal.yml'; return r; }),
        { 'issue-123': [row('dev', -109), row('dev', -49)] }, {}, {});
        assert.equal(strikes.length, 0);
    });

    test('guard 8 (chaos intentional reds): ci-chaos failures never strike', function() {
        var strikes = strikesOf([
            run(1, 'gh-123', 'dev', 'failure', -120, -110),
            run(2, 'gh-123', 'dev', 'failure', -60, -50)
        ].map(function (r) { r.workflowName = 'ci-chaos.yml'; return r; }),
        { 'issue-123': [row('dev', -109, 70), row('dev', -49, 70)] }, {}, {});
        assert.equal(strikes.length, 0, 'intentional reds are out of scope');
    });

    test('guard 7 (raw title tail): key survives, leg still comes from the row', function() {
        var runs = [
            { id: 1, displayTitle: 'gh-123 · ${ github.event_name == \'workflow_dispatch\' }',
                conclusion: 'success', status: 'completed',
                createdAt: iso(-120), updatedAt: iso(-110),
                workflowName: 'ai-teammate.yml', url: 'https://example.com/r/1' },
            { id: 2, displayTitle: 'gh-123 · ${ github.event_name == \'workflow_dispatch\' }',
                conclusion: 'success', status: 'completed',
                createdAt: iso(-60), updatedAt: iso(-50),
                workflowName: 'ai-teammate.yml', url: 'https://example.com/r/2' }
        ];
        var strikes = strikesOf(runs, { 'issue-123': [row('rework', -109), row('rework', -49)] }, {}, {});
        var p3 = strikes.filter(function (s) { return s.predicate === 'P3'; });
        assert.equal(p3.length, 1, 'rework rows drive P3, not the title tail');
        assert.equal(p3[0].key, 'gh-123');
    });

    test('guard 3 (ci-heal-owned reds) is enforced at reaction level (see reaction suite)', function() {
        assert.ok(true, 'covered by test_tokenBurnDefenderReaction: P6 + open wf:<file> issue → suppressed');
    });
});

// ── acceptance (b) — per-type windows at the strike level ───────────────────

suite('per-type windows (D3) — a type\'s streak survives another type\'s flood', function() {

    /** The live dilution case: one entity with 14 dev legs (NEWEST grid,
     *  -300 min onward) and 14 review legs (OLD grid, -3000 min onward) —
     *  the grids sit far apart so each run joins only its own type's rows.
     *  evalWindowRuns 10. Discriminator layout, deliberately: the OLD mixed
     *  trim kept the newest 10 runs OVERALL — which are all DEV legs here —
     *  so P1 would still fire on old code; what the old trim SILENTLY
     *  EMPTIED is the review slice (no P2 at all). The discriminating
     *  assertions are therefore the P2-independence check below and the
     *  eval-level 20 = 10 dev + 10 review assertions
     *  (test_tokenBurnDefenderEval.js, 'a dev streak survives a review
     *  flood'), not the P1 assertion. */
    function dilutionTick() {
        var runs = [];
        var rows = [];
        for (var i = 0; i < 14; i++) {
            runs.push(run(100 + i, 'gh-123', 'dev', 'success', -300 + i * 4, -298 + i * 4));
            runs.push(run(200 + i, 'gh-123', 'review', 'success', -3000 + i * 4, -2998 + i * 4));
            rows.push(row('dev', -297 + i * 4));
            rows.push(row('review', -2997 + i * 4));
        }
        return { runs: runs, rowsMap: { 'issue-123': rows } };
    }

    test('P1 fires on the newest dev streak even under a review flood', function() {
        var fixture = dilutionTick();
        var strikes = strikesOf(fixture.runs, fixture.rowsMap, {}, { evalWindowRuns: 10 });
        var p1 = strikes.filter(function (s) { return s.predicate === 'P1'; });
        assert.equal(p1.length, 1, 'the dev streak evidence survived the review flood');
        assert.equal(p1[0].streak, 10, 'the full per-type window of dev violations');
        assert.equal(p1[0].legType, 'dev');
    });

    test('P2 fires on its own (older) review slice — the old mixed trim emptied it', function() {
        var fixture = dilutionTick();
        var strikes = strikesOf(fixture.runs, fixture.rowsMap, {}, { evalWindowRuns: 10 });
        var p2 = strikes.filter(function (s) { return s.predicate === 'P2'; });
        assert.equal(p2.length, 1, 'P2 on its own review slice');
        assert.equal(p2[0].legType, 'review');
        assert.equal(p2[0].streak, 10);
    });
});
