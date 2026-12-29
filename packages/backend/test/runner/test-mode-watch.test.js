/**
 * Test: a running emulator follows the mode of the test command, which writes it to a
 * file of that emulator's own in `<projectDir>/.temp/`. The system tells the watch nothing
 * here, as a busy machine does, and each mode is written once.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, silentWatch, SPAWN_TIMEOUT } = require('@omega.js/backend/test');

const { watchTestMode, writeTestMode } = require('../../dist/test/utils/test-mode-file.js');

/** The env of an instance whose emulator has its hub on `hub`, in no mode yet. */
const instanceOn = (hub) => ownEnv({ OMEGA_HUB_PORT: String(hub), TEST_EXTENDED_MODE: undefined });

/** Follow the mode file of `env`'s own emulator, with nothing logged. */
const follow = (projectDir, env) => watchTestMode(projectDir, { log: () => {} }, { quiet: true, env });

describe('the test mode a running emulator follows', () => {
  test('the-env-of-the-instance-follows-each-write-of-the-file', async (t) => {
    silentWatch(t);
    const projectDir = mkTmp('omega-test-mode-');
    const env = instanceOn(24400);
    const follows = (value) => t.waitFor(() => assert.strictEqual(env.TEST_EXTENDED_MODE, value), { timeout: SPAWN_TIMEOUT });

    // The emulator can be up before any test command has written the file
    follow(projectDir, env);

    writeTestMode(projectDir, { TEST_EXTENDED_MODE: 'true' }, { env });
    await follows('true');
    writeTestMode(projectDir, {}, { env });
    await follows(undefined);
  });

  test('of-two-emulators-of-one-project-the-extended-run-of-one-leaves-the-other-normal', (t) => {
    silentWatch(t);
    const projectDir = mkTmp('omega-test-mode-');
    const [extended, normal] = [instanceOn(24400), instanceOn(24401)];

    writeTestMode(projectDir, { TEST_EXTENDED_MODE: 'true' }, { env: extended });
    follow(projectDir, extended);
    follow(projectDir, normal);

    assert.deepStrictEqual([extended.TEST_EXTENDED_MODE, normal.TEST_EXTENDED_MODE], ['true', undefined]);
  });
});
