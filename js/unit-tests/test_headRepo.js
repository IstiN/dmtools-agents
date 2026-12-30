/**
 * headRepo — repo-head attribution predicates (gh-1636 rework CRAP gate).
 *
 * Pure leaf module shared by the autopilot enroll decision core and the
 * githubSource sameRepo guard. Every branch is covered so the CRAP
 * ratchet scores each function at its cyclomatic floor.
 *
 * Uses: loadModule(), makeRequire(), assert, test(), suite()
 */
'use strict';

var mod = loadModule('js/common/headRepo.js', makeRequire({}), {});

suite('headRepo: headFullOf (the gh-1059 payload resolver shape)', function () {

    test('reads the top-level headRepo first', function () {
        assert.equal(mod.headFullOf({ headRepo: 'acme/widget',
            pr: { headRepo: 'other/thing' } }), 'acme/widget');
    });

    test('falls back to the prStatus twin', function () {
        assert.equal(mod.headFullOf({ pr: { headRepo: 'acme/widget' } }), 'acme/widget');
    });

    test('null when the payload cannot attribute (neither spelling)', function () {
        assert.equal(mod.headFullOf({}), null);
        assert.equal(mod.headFullOf(null), null);
        assert.equal(mod.headFullOf({ headRepo: null, pr: null }), null);
    });
});

suite('headRepo: normalizeFullRepo', function () {

    test('lower-cases a well-formed two-segment full name', function () {
        assert.equal(mod.normalizeFullRepo('Acme/Widget'), 'acme/widget');
    });

    test('null for anything that is not a well-formed full name', function () {
        assert.equal(mod.normalizeFullRepo(null), null);
        assert.equal(mod.normalizeFullRepo(undefined), null);
        assert.equal(mod.normalizeFullRepo(42), null);
        assert.equal(mod.normalizeFullRepo('justname'), null,
            'one segment is not attributable');
        assert.equal(mod.normalizeFullRepo('a/b/c'), null, 'three segments');
        assert.equal(mod.normalizeFullRepo('/widget'), null, 'empty owner');
        assert.equal(mod.normalizeFullRepo('acme/'), null, 'empty repo');
    });
});

suite('headRepo: isSameRepoHead (fail-closed same-repo check)', function () {

    test('no base spelled = legacy wiring, every head passes', function () {
        assert.equal(mod.isSameRepoHead('attacker/widget-fork', undefined, 'widget'), true);
        assert.equal(mod.isSameRepoHead('attacker/widget-fork', null, null), true);
    });

    test('a same-repo head matches, case-insensitively', function () {
        assert.equal(mod.isSameRepoHead('ACME/Widget', 'acme', 'widget'), true);
    });

    test('a foreign head does NOT match', function () {
        assert.equal(mod.isSameRepoHead('attacker/widget-fork', 'acme', 'widget'), false);
    });

    test('a head the payload cannot attribute FAILS CLOSED (never enroll blind)', function () {
        assert.equal(mod.isSameRepoHead(null, 'acme', 'widget'), false);
        assert.equal(mod.isSameRepoHead('justname', 'acme', 'widget'), false,
            'a malformed full name is not attributable');
    });
});
