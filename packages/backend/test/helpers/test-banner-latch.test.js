/**
 * Test: the TEST-environment boot lines under the emulator vs deployed.
 *
 * Under the emulator the banner and the resolved-test-mode line are SUPPRESSED:
 * a fresh functions worker boots per invocation, so a per-process line would
 * print once per worker to say what the emulator itself already says. A
 * DEPLOYED process that resolves test mode is a genuine alarm, so it stays
 * loud there, once: `omega.initialize()` can run more than once inside a single
 * process, and the banner is boot information, not per-init information.
 * The omega and test-mode modules are required fresh so their latches start
 * unset; the only stand-in is `console`, the logger's sink.
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, withEnv, captureConsole } = require('@omega.js/backend/test');

const OMEGA_PATH = require.resolve('../../dist/omega/index.js');
const TEST_MODE_PATH = require.resolve('../../dist/test/utils/test-mode-file.js');

// A FRESH copy of the omega module (and the watcher it installs), so the banner
// and the resolved-mode latches start unset.
function freshOmegaModule() {
  delete require.cache[OMEGA_PATH];
  delete require.cache[TEST_MODE_PATH];

  return require(OMEGA_PATH);
}

const BANNER = 'Running in TEST environment';
const RESOLVED = 'test-mode resolved TEST_EXTENDED_MODE=';

// Two boots of a freshly-required omega module, answering the console.log lines of the case `t`.
async function initTwice(t, { emulator: underEmulator }) {
  const { omega } = await emulator();
  const { Omega } = freshOmegaModule();
  const logs = captureConsole(t, ['log']);
  captureConsole(t, ['error']);

  // The environment resolving to testing (the branch that carries the banner),
  // with the emulator signal in a known state: both are read live on every call.
  withEnv({ OMEGA_ENVIRONMENT: 'testing', FUNCTIONS_EMULATOR: underEmulator ? 'true' : undefined }, () => {
    const first = new Omega();
    first.initialize({ cwd: omega.cwd, runnerHost: true });

    assert.strictEqual(first.isTesting(), true, 'the test-environment branch was not reached');

    new Omega().initialize({ cwd: omega.cwd, runnerHost: true });
  });

  return logs;
}

describe('the TEST-environment boot lines: quiet under the emulator, once when deployed', () => {
  test('deployed-two-inits-log-the-banner-once', async (t) => {
    const logs = await initTwice(t, { emulator: false });
    const banners = logs.filter((line) => line.includes(BANNER));

    assert.strictEqual(banners.length, 1, `the banner should log once per process, got ${banners.length}`);
  });

  test('deployed-two-inits-log-the-resolved-test-mode-once', async (t) => {
    // The resolved-mode line rides the test-mode watcher, which installs
    // exactly once per process: this pins that it stays that way.
    const logs = await initTwice(t, { emulator: false });
    const resolved = logs.filter((line) => line.includes(RESOLVED));

    assert.strictEqual(resolved.length, 1, `the resolved test-mode line should log once per process, got ${resolved.length}`);
  });

  test('under-the-emulator-neither-line-prints', async (t) => {
    const logs = await initTwice(t, { emulator: true });
    const banners = logs.filter((line) => line.includes(BANNER));
    const resolved = logs.filter((line) => line.includes(RESOLVED));

    assert.strictEqual(banners.length, 0, `the emulator says it already, got ${banners.length} banner(s)`);
    assert.strictEqual(resolved.length, 0, `the resolved test-mode line should be quiet under the emulator, got ${resolved.length}`);
  });
});
