/**
 * Boot smoke for @omega.js/backend's own run (`npm test` in packages/backend):
 * the target the self-test points at (the sandbox brand's backend, or the one
 * OMEGA_TEST_BOOT_PROJECT names) boots `omega.initialize()` inside the emulator,
 * the `omega_api` function is wired, and the hosting rewrite routes to it. The
 * scratch-home case runs only when OMEGA_TEST_BOOT_PROJECT names the bundled
 * fixture (src/test/fixtures/firebase-project), and skips otherwise.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess } = require('@omega.js/backend/test');

// The fixture the verb points a run at when OMEGA_TEST_BOOT_PROJECT names none.
const BUNDLED_FIXTURE = path.resolve(__dirname, '..', '..', 'dist', 'test', 'fixtures', 'firebase-project');

describe('Boot smoke: fixture emulator + omega_api reachable', () => {
  test('omega_api-health-responds-over-hosting-rewrite', async () => {
    const { http } = await emulator();
    const response = await http.get('omega/health');
    assertSuccess(response, 'omega_api /health should respond through the emulator hosting rewrite');
  });

  test('manager-booted-in-functions-runtime', async () => {
    const { http } = await emulator();
    // /health is served by the omega_api function, which only exists if
    // omega.initialize() ran in the fixture's functions runtime. A success here
    // means the local @omega.js/backend (the workspace copy the fixture reaches) booted.
    const response = await http.get('omega/health');
    assertSuccess(response, 'omega.initialize() should have wired omega_api in the fixture functions runtime');
  });

  test('fixture-run-takes-a-scratch-home', async (t) => {
    if (process.env.OMEGA_TEST_BOOT_PROJECT !== BUNDLED_FIXTURE) {
      return t.skip('OMEGA_TEST_BOOT_PROJECT names a consumer, which keeps the real home');
    }
    const home = process.env.OMEGA_HOME || '';
    assert.strictEqual(path.dirname(home), fs.realpathSync(os.tmpdir()), 'the fixture run\'s OMEGA_HOME should sit in the OS temp folder');
    assert.match(path.basename(home), /^omega-test-home-/, 'the fixture run\'s OMEGA_HOME should be the folder temp-home makes');
  });
});
