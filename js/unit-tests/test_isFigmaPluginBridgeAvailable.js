/**
 * Unit tests for js/conditions/isFigmaPluginBridgeAvailable.js
 */

function loadCondition(mocks) {
    return loadModule(
        'js/conditions/isFigmaPluginBridgeAvailable.js',
        null,
        Object.assign({
            cli_execute_command: function () { return ''; }
        }, mocks || {})
    );
}

suite('isFigmaPluginBridgeAvailable condition', function () {

    test('returns true when status reports running bridge and connected plugin', function () {
        var commands = [];
        var mod = loadCondition({
            cli_execute_command: function (args) {
                commands.push(args.command);
                return JSON.stringify({ running: true, pluginConnected: true, lastPluginPoll: '2026-11-30T10:00:00Z' });
            }
        });

        assert.equal(mod.action({}), true);
        assert.equal(commands.length, 1);
        assert.contains(commands[0], 'figma_plugin_status');
    });

    test('parses status JSON embedded in dmtools log noise', function () {
        var mod = loadCondition({
            cli_execute_command: function () {
                return '[INFO] figma: probing bridge\n{"running":true,"pluginConnected":true}\n[INFO] done';
            }
        });

        assert.equal(mod.action({}), true);
    });

    test('returns false when the plugin is not connected (bridge only)', function () {
        var mod = loadCondition({
            cli_execute_command: function () {
                return JSON.stringify({ running: true, pluginConnected: false });
            }
        });

        assert.equal(mod.action({}), false);
    });

    test('returns false when dmtools does not know the tool (old dmtools)', function () {
        var mod = loadCondition({
            cli_execute_command: function () { throw new Error('Command execution failed (exit code 1)'); }
        });

        assert.equal(mod.action({}), false);
    });

    test('returns false when status output is not JSON', function () {
        var mod = loadCondition({
            cli_execute_command: function () { return 'bridge not configured: FIGMA_PLUGIN_BRIDGE_TOKEN missing'; }
        });

        assert.equal(mod.action({}), false);
    });

    test('isPluginConnected requires pluginConnected === true and running !== false', function () {
        var mod = loadCondition();
        assert.equal(mod.isPluginConnected({ pluginConnected: true }), true);
        assert.equal(mod.isPluginConnected({ pluginConnected: 'true' }), false);
        assert.equal(mod.isPluginConnected({ pluginConnected: true, running: false }), false);
        assert.equal(mod.isPluginConnected(null), false);
    });

    test('extractJson: pure JSON, JSON embedded in noise, and non-JSON all resolve without throwing', function () {
        var mod = loadCondition();
        assert.equal(mod.extractJson(null), null);
        assert.equal(mod.extractJson(undefined), null);
        assert.equal(mod.extractJson('   '), null);
        assert.deepEqual(mod.extractJson('{"running":true}'), { running: true });
        assert.deepEqual(mod.extractJson('[INFO] x\n{"a":1}\n[INFO] y'), { a: 1 });
        assert.equal(mod.extractJson('bridge not configured'), null);
        assert.equal(mod.extractJson('{not json'), null);
    });
});
