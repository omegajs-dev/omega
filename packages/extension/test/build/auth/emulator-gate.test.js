// The background SW connects Firebase Auth to the local emulator ONLY on a testing
// build, and its whole signal is the `config.environment` the bundle task BAKED into
// OMEGA_BUILD_JSON (a service worker has no `process.env`). This drives the real
// composeBuildJson under each build lane into the real helpers, then pins, by source
// (lib/background-auth.js), that the emulator call sits behind exactly that check.

const path = require('path');
const fs   = require('fs');
const { SRC, stageProject, inProject } = require('../../../dist/test/utils/package-project.js');

const helpers   = require(path.join(SRC, 'utils', 'mode-helpers.js'));
const assert = require('node:assert/strict');
const { describe, test, steps, withEnv } = require('@omega.js/extension/test');
const BACKGROUND = fs.readFileSync(path.join(SRC, 'background.js'), 'utf8');
const BACKGROUND_AUTH = fs.readFileSync(path.join(SRC, 'lib', 'background-auth.js'), 'utf8');

// Compose a real snapshot under the given build mode and hand back its `config`
// blob: exactly what the SW reads out of OMEGA_BUILD_JSON.
async function bakeConfig(mode) {
  const tmp = stageProject({ pkg: `{ "name": "gate-ext", "version": "1.0.0" }` });

  // Each lane the way a real run states it: `omega build` sets OMEGA_BUILD_MODE,
  // `omega test` names OMEGA_ENVIRONMENT=testing, and a dev boot names nothing.
  const env = { OMEGA_ENVIRONMENT: undefined, OMEGA_BUILD_MODE: undefined, NODE_ENV: undefined };
  if (mode === 'testing')    env.OMEGA_ENVIRONMENT = 'testing';
  if (mode === 'production') env.OMEGA_BUILD_MODE  = 'true';

  try {
    return await withEnv(env, () => inProject(tmp, async (task) => (await task.composeBuildJson()).config, 'gulp/tasks/bundle.js'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// The SW's own resolution: no process.env, config-baked signals only.
function isTestingInServiceWorker(config) {
  return withEnv(['OMEGA_ENVIRONMENT', 'OMEGA_BUILD_MODE', 'NODE_ENV'], () => helpers.isTesting.call({ config }));
}

describe('background auth-emulator gate: testing builds only', () => {
  const step = steps();

  test('a testing build bakes environment=testing and the SW resolves isTesting() true', step(async () => {
    const config = await bakeConfig('testing');
    assert.strictEqual(config.environment, 'testing');
    assert.strictEqual(isTestingInServiceWorker(config), true);
  }));

  test('a production build never trips the gate', step(async () => {
    const config = await bakeConfig('production');
    assert.strictEqual(config.environment, 'production');
    assert.strictEqual(isTestingInServiceWorker(config), false);
  }));

  test('a dev build never trips the gate', step(async () => {
    const config = await bakeConfig('development');
    assert.strictEqual(config.environment, 'development');
    assert.strictEqual(isTestingInServiceWorker(config), false);
  }));

  test('the SW calls connectAuthEmulator once, only inside the isTesting() gate', step(() => {
    const calls = BACKGROUND_AUTH.match(/connectAuthEmulator\(/g) || [];
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(BACKGROUND.includes('connectAuthEmulator'), false);
    assert.strictEqual(/if \(this\.omega\.isTesting\(\)\) \{[\s\S]*?const url = getAuthEmulatorUrl\(this\.omega\);\s*this\.logger\.log\([^\n]*\);\s*connectAuthEmulator\(this\._firebaseAuth, url, /.test(BACKGROUND_AUTH), true);
    // The baked map is the ONLY source (a SW can't read a bumped
    // OMEGA_AUTH_PORT, so the bake carries it): no classic 9099 fallback.
    for (const source of [BACKGROUND, BACKGROUND_AUTH]) {
      assert.strictEqual(source.includes('AUTH_EMULATOR_PORT'), false);
      assert.strictEqual(source.includes('9099'), false);
    }
  }));
});
