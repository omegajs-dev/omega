/**
 * Test: there is no `omega setup`.
 *
 * Nothing dispatches it, nothing lists it, and a bare `omega` at a backend
 * target prints the help listing instead of running a command nobody asked
 * for. The verbs set a target up themselves: the local scaffold in
 * `ensureTarget()` (every verb, through ensureStaged) and the target checks
 * in `omega test`.
 *
 * Run (from packages/backend): npm test -- test/scaffold/setup-retired.test.js
 */
const { COMMANDS, tokensOf, matchCommand, defaultCommand, buildHelpText } = require('../../dist/cli/command-table.js');
const assert = require('node:assert/strict');
const { describe, test, captureConsole } = require('@omega.js/backend/test');

describe('There is no setup command: the verbs set a target up', () => {
  test('no-setup-entry-in-the-table', async () => {
    const tokens = COMMANDS.flatMap(tokensOf);

    assert.strictEqual(tokens.includes('setup'), false, 'nothing dispatches `omega setup`');
    assert.strictEqual(buildHelpText().includes('setup'), false, 'nothing lists it either');
  });

  test('no-command-claims-the-default-slot', async () => {
    assert.strictEqual(COMMANDS.some((command) => command.default), false, 'no command holds the default slot');
    assert.strictEqual(defaultCommand(), undefined, 'defaultCommand() answers "none" instead of throwing');
  });

  test('a-bare-invocation-resolves-to-help', async (t) => {
    const help = COMMANDS.find((command) => command.name === 'help');
    const lines = captureConsole(t);

    help.run();

    assert.match(lines.join('\n'), /^Usage: omega <command>/, 'the fallback prints the listing');
    assert.strictEqual(matchCommand(help, {}), false, 'help still only matches when it is named');
  });
});
