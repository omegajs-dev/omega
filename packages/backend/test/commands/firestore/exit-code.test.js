/**
 * Test: a `firestore:` command that did not do what it was asked for ends with 1, so a script that
 * calls it stops there. Each is a real `omega` run in a target of its own.
 *
 * Run (from packages/backend): npm test -- test/commands/firestore/exit-code.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, run } = require('@omega.js/backend/test');
const { backendTarget, childEnv } = require('../../lib/_backend-target.js');

const CLI_RUN = require.resolve('../../../dist/cli/run.js');

describe('a firestore: command that failed', () => {
  test('ends with 1 for a document that is not there', async () => {
    const { config } = await emulator();
    const env = childEnv({ OMEGA_FIRESTORE_PORT: String(config.emulatorPorts.firestore), NO_COLOR: '1' });

    const { status, output } = run(process.execPath, [CLI_RUN, 'firestore:get', 'recipes/none'], { cwd: backendTarget(), env });

    assert.strictEqual(status, 1, output);
    assert.ok(output.includes('recipes/none'), output);
  });

  // The live project is opened with a key, and the target has none
  test('ends with 1 where Firebase cannot be started', () => {
    const { status, output } = run(process.execPath, [CLI_RUN, 'firestore:get', 'recipes/none', '--production'], { cwd: backendTarget(), env: childEnv({ NO_COLOR: '1' }) });

    assert.strictEqual(status, 1, output);
    assert.ok(output.includes('service-account.json'), output);
  });
});
