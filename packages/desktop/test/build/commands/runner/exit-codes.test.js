// Build-layer cases for the exit code the runner command answers. runner.js is
// required only inside a case, after the shared scratch redirect below.

require('../../../../dist/test/utils/runner-scratch.js');
const path = require('path');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp } = require('@omega.js/desktop/test');
const { boxEnv } = require('../../../lib/_box-env.js');

const QUIET = { log: () => {}, warn: () => {}, error: () => {} };

describe('runner command: the exit code it answers', () => {
  const step = steps();

  test('`start` with no Startup shortcut still answers exit code 1 when an org registration failed', step(async () => {
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));
    const home = mkTmp('omega-runner-case-');
    // Installed and current, with no Startup shortcut for any org
    jetpack.write(path.join(home, '_template', 'config.cmd'), 'config');
    jetpack.write(path.join(home, 'config.json'), { actionsRunnerVersion: runner.ACTIONS_RUNNER_VERSION, registeredOrgs: [] });

    const code = await runner({
      _: ['runner', 'start'], _home: home, env: boxEnv(), _logger: QUIET, _interactive: false, _prompt: {},
      _listeners:    () => [],
      _spawn:        () => ({ ok: true, pid: 8 }),
      _discoverOrgs: async () => ['beta'],
      _registerOrg:  async () => { throw new Error('GitHub said no'); },
    });

    assert.deepStrictEqual(jetpack.find(runner.STARTUP_DIR, { matching: 'omega-runner-*.cmd' }), []);
    assert.strictEqual(code, 1);
  }));
});
