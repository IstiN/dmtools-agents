/**
 * Unit tests for js/figmaDesignerContext.js — stages customParams.figma.* into
 * input/figma_designer_params.json so the CLI agent can read them.
 */

function loadContext(mocks) {
    return loadModule('js/figmaDesignerContext.js', makeRequire({}), mocks || {});
}

/** Runs action({}) with a capturing file_write; returns the parsed staged params. */
function stagedParams(mocks) {
    var writes = [];
    var mod = loadContext(Object.assign({ file_write: function (w) { writes.push(w); } }, mocks || {}));
    var result = mod.action({});
    return { mod: mod, result: result, write: writes[0] };
}

suite('figmaDesignerContext', function () {

    test('stages customParams.figma to the fixed input path and returns true', function () {
        var r = stagedParams({ customParams: { figma: { designFileKey: ' abc123 ', teamProjectUrl: 'https://example.com/team/t', defaultPlatform: 'mobile' } } });

        assert.equal(r.result, true);
        assert.equal(r.write.path, 'input/figma_designer_params.json');
        assert.deepEqual(JSON.parse(r.write.content), {
            designFileKey: 'abc123',
            teamProjectUrl: 'https://example.com/team/t',
            defaultPlatform: 'mobile'
        });
    });

    test('params.customParams / jobParams.customParams take precedence over the global', function () {
        var writes = [];
        var mod = loadModule('js/figmaDesignerContext.js', makeRequire({}), {
            customParams: { figma: { designFileKey: 'from-global' } },
            file_write: function (w) { writes.push(w); }
        });
        mod.action({ jobParams: { customParams: { figma: { designFileKey: 'from-job' } } } });
        assert.equal(JSON.parse(writes[0].content).designFileKey, 'from-job');

        mod.action({ customParams: { figma: { designFileKey: 'from-params' } } });
        assert.equal(JSON.parse(writes[1].content).designFileKey, 'from-params');

        mod.action({});
        assert.equal(JSON.parse(writes[2].content).designFileKey, 'from-global');
    });

    test('missing figma block stages empty strings with the desktop default — never fails the run', function () {
        var r = stagedParams({});

        assert.equal(r.result, true);
        assert.deepEqual(JSON.parse(r.write.content), { designFileKey: '', teamProjectUrl: '', defaultPlatform: 'desktop' });
    });

    test('buildFigmaParams trims, normalizes platform case and rejects unknown platforms', function () {
        var mod = loadContext();
        assert.deepEqual(mod.buildFigmaParams({ figma: { designFileKey: null, teamProjectUrl: '  ', defaultPlatform: ' Tablet ' } }),
            { designFileKey: '', teamProjectUrl: '', defaultPlatform: 'tablet' });
        assert.equal(mod.buildFigmaParams({ figma: { defaultPlatform: 'watch' } }).defaultPlatform, 'desktop');
        assert.deepEqual(mod.buildFigmaParams(null), { designFileKey: '', teamProjectUrl: '', defaultPlatform: 'desktop' });
    });
});
