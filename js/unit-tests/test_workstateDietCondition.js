/**
 * Unit tests for js/conditions/isWorkstateDiet.js and isLegacyReworkPrompts.js
 *
 * The two scripts gate the pr_rework prompt fork: customParams.workstateDiet === true
 * selects the workstate-diet instruction set (instructions/pr_rework_v2/*); anything
 * else selects the legacy set (instructions/pr_rework/*). Both conditions must be
 * exactly complementary so the assembled prompt always contains exactly one variant.
 */

function loadCondition(path, mocks) {
    return loadModule(path, null, mocks || {});
}

suite('isWorkstateDiet condition', function () {

    test('returns true when customParams.workstateDiet is exactly true', function () {
        var mod = loadCondition('js/conditions/isWorkstateDiet.js');
        assert.equal(mod.action({ customParams: { workstateDiet: true } }), true,
            'flat customParams, true');
    });

    test('returns true for jobParams.customParams nesting', function () {
        var mod = loadCondition('js/conditions/isWorkstateDiet.js');
        assert.equal(mod.action({ jobParams: { customParams: { workstateDiet: true } } }), true,
            'jobParams-nested customParams, true');
    });

    test('returns false for null/missing params and absent flag', function () {
        var mod = loadCondition('js/conditions/isWorkstateDiet.js');
        assert.equal(mod.action(null), false, 'null params');
        assert.equal(mod.action({}), false, 'empty params');
        assert.equal(mod.action({ customParams: {} }), false, 'no flag');
    });

    test('returns false for truthy-but-not-true values', function () {
        var mod = loadCondition('js/conditions/isWorkstateDiet.js');
        assert.equal(mod.action({ customParams: { workstateDiet: 'true' } }), false,
            'string "true" is not the flag');
        assert.equal(mod.action({ customParams: { workstateDiet: 1 } }), false,
            '1 is not the flag');
    });
});

suite('isLegacyReworkPrompts condition', function () {

    test('returns true when the flag is absent (default path)', function () {
        var mod = loadCondition('js/conditions/isLegacyReworkPrompts.js');
        assert.equal(mod.action({}), true, 'no params -> legacy');
        assert.equal(mod.action({ customParams: {} }), true, 'no flag -> legacy');
    });

    test('returns true for falsy and non-strict-true values', function () {
        var mod = loadCondition('js/conditions/isLegacyReworkPrompts.js');
        assert.equal(mod.action({ customParams: { workstateDiet: false } }), true,
            'explicit false -> legacy');
        assert.equal(mod.action({ customParams: { workstateDiet: 'true' } }), true,
            'string "true" -> legacy (strict-true contract)');
    });

    test('returns false exactly when the diet flag is strictly true', function () {
        var mod = loadCondition('js/conditions/isLegacyReworkPrompts.js');
        assert.equal(mod.action({ customParams: { workstateDiet: true } }), false,
            'flag on -> not legacy');
    });
});

suite('condition complementarity', function () {

    var cases = [
        null,
        {},
        { customParams: {} },
        { customParams: { workstateDiet: false } },
        { customParams: { workstateDiet: 'true' } },
        { jobParams: { customParams: { workstateDiet: true } } }
    ];

    test('exactly one of the two conditions holds for every params shape', function () {
        var diet = loadCondition('js/conditions/isWorkstateDiet.js');
        var legacy = loadCondition('js/conditions/isLegacyReworkPrompts.js');
        cases.forEach(function (params, i) {
            var d = diet.action(params);
            var l = legacy.action(params);
            assert.notEqual(d, l, 'case ' + i + ': conditions must differ');
            assert.equal(d !== l, true, 'case ' + i + ': boolean complement');
        });
    });
});
