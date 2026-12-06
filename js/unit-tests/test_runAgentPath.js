/* global suite, test, assert, loadModule */
var runAgentPath = loadModule('js/common/runAgentPath.js');

suite('runAgentPath', function() {
    test('firstCommandString handles arrays and blanks', function() {
        assert.equal(runAgentPath.firstCommandString(null), '');
        assert.equal(runAgentPath.firstCommandString([]), '');
        assert.equal(runAgentPath.firstCommandString(['']), '');
        assert.equal(runAgentPath.firstCommandString(['  /pack/scripts/run-agent.sh  ']), '/pack/scripts/run-agent.sh');
    });

    test('cliCommandsOf extracts from direct or nested jobParams/jp/params', function() {
        assert.equal(runAgentPath.cliCommandsOf(null), null);
        assert.equal(runAgentPath.cliCommandsOf('str'), null);
        assert.deepEqual(runAgentPath.cliCommandsOf({ cliCommands: ['a'] }), ['a']);
        assert.deepEqual(runAgentPath.cliCommandsOf({ jp: { cliCommands: ['b'] } }), ['b']);
        assert.deepEqual(runAgentPath.cliCommandsOf({ jobParams: { cliCommands: ['c'] } }), ['c']);
        assert.deepEqual(runAgentPath.cliCommandsOf({ params: { cliCommands: ['d'] } }), ['d']);
        assert.equal(runAgentPath.cliCommandsOf({ jobParams: {} }), null);
    });

    test('resolveRunAgentScript prioritizes cliCommands[0], then dirname, then agents default', function() {
        assert.equal(
            runAgentPath.resolveRunAgentScript({ cliCommands: ['/cache/packs/p-1.0/scripts/run-agent.sh'] }, '/other/js'),
            '/cache/packs/p-1.0/scripts/run-agent.sh');
        assert.equal(
            runAgentPath.resolveRunAgentScript(null, '/cache/packs/p-1.0/js/common'),
            '/cache/packs/p-1.0/scripts/run-agent.sh');
        assert.equal(
            runAgentPath.resolveRunAgentScript({}, '/cache/packs/p-1.0/js'),
            '/cache/packs/p-1.0/scripts/run-agent.sh');
        assert.equal(
            runAgentPath.resolveRunAgentScript(null, ''),
            'agents/scripts/run-agent.sh');
    });

    test('resolvePackPrefix extracts unpacked pack root and skips legacy agents/ prefixes', function() {
        assert.equal(
            runAgentPath.resolvePackPrefix({ cliCommands: ['/cache/packs/pr_review-1.0/scripts/run-agent.sh'] }, '', ''),
            '/cache/packs/pr_review-1.0/');
        assert.equal(
            runAgentPath.resolvePackPrefix({ cliCommands: ['./agents/scripts/run-agent.sh'] }, '', 'fallback/'),
            'fallback/');
        assert.equal(
            runAgentPath.resolvePackPrefix(null, '/cache/packs/pr_review-1.0/js/common', 'agents/'),
            '/cache/packs/pr_review-1.0/');
        assert.equal(
            runAgentPath.resolvePackPrefix(null, '', ''),
            '');
    });
});
