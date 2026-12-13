// Build-layer cases for the exit code the runner command answers. runner.js is
// required only inside a case, after the shared scratch redirect below.

const { FILLED } = require('../../../../dist/test/utils/runner-scratch.js');
const path = require('path');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');
const { describe, test, steps, withEnv } = require('@omega.js/desktop/test');
const { makeTempDir } = require('../../../../dist/vendor/devkit/temp-dir.js');

const QUIET = { log: () => {}, warn: () => {}, error: () => {} };

describe('runner command: the exit code it answers', () => {
  const step = steps();

  test('`start` with no Startup shortcut still answers exit code 1 when an org registration failed', step(async () => {
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
    const home = makeTempDir('omega-runner-case-');
    // The platform gate reads process.env with no seam, so the case runs under withEnv
    try {
      await withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
        // Installed and current, with no Startup shortcut for any org
        home.write('_template/config.cmd', 'config');
        home.write('config.json', { actionsRunnerVersion: runner.ACTIONS_RUNNER_VERSION, registeredOrgs: [] });

        const code = await runner({
          _: ['runner', 'start'], _home: home.path(), _env: FILLED, _logger: QUIET, _interactive: false, _prompt: {},
          _listeners:    () => [],
          _spawn:        () => ({ ok: true, pid: 8 }),
          _discoverOrgs: async () => ['beta'],
          _registerOrg:  async () => { throw new Error('GitHub said no'); },
        });

        assert.deepStrictEqual(jetpack.find(runner.STARTUP_DIR, { matching: 'omega-runner-*.cmd' }), []);
        assert.strictEqual(code, 1);
      });
    } finally {
      home.remove();
    }
  }));
});
