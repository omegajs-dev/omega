/**
 * Test: a running emulator follows the mode of the test command, which writes it to
 * `<projectDir>/.temp/test-mode.json`. The system tells the watch nothing here, as a
 * busy machine does, and each mode is written once.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, silentWatch, SPAWN_TIMEOUT } = require('@omega.js/backend/test');

const { watchTestMode, writeTestMode } = require('../../dist/test/utils/test-mode-file.js');

describe('the test mode a running emulator follows', () => {
  test('the-env-of-the-instance-follows-each-write-of-the-file', async (t) => {
    silentWatch(t);
    const projectDir = mkTmp('omega-test-mode-');
    const env = ownEnv({ TEST_EXTENDED_MODE: undefined });
    const follows = (value) => t.waitFor(() => assert.strictEqual(env.TEST_EXTENDED_MODE, value), { timeout: SPAWN_TIMEOUT });

    // The emulator can be up before any test command has written the file
    watchTestMode(projectDir, { log: () => {} }, { quiet: true, env });

    writeTestMode(projectDir, { TEST_EXTENDED_MODE: 'true' });
    await follows('true');
    writeTestMode(projectDir, {});
    await follows(undefined);
  });
});
