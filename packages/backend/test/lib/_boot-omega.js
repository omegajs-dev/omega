/**
 * A REAL Omega instance, booted fresh (`new Omega()`, never the singleton)
 * against the bundled fixture, for the suites that run with no emulator. The
 * boot is the test-runner boot (`runnerHost: true`: no Firebase init, no
 * function wiring), on an env of its own holding the fixture's required keys,
 * seeded as the test command's `ensureFixtureEnv` seeds them. The process that
 * loads this file runs on a scratch home, so the boot adds no line to the
 * machine's brand list. `_`-prefixed: the runner skips it in discovery.
 */
require('../../dist/vendor/devkit/test/temp-home.js');
const path = require('node:path');
const { baseMissingKeys } = require('./_shared-config.js');
const { Omega } = require('../../dist/omega/index.js');
const { applyEnv, ownEnv } = require('@omega.js/backend/test');

const FIXTURE_DIR = path.join(__dirname, '..', '..', 'dist', 'test', 'fixtures', 'firebase-project');

// A process no lane named an environment for is `testing`: a library with no instance asks the process.
applyEnv({ OMEGA_ENVIRONMENT: process.env.OMEGA_ENVIRONMENT || 'testing' });

/**
 * Boot a fresh instance.
 * @param {Omega} [instance] - the instance to initialize (a new one by default).
 * @param {object} [options]
 * @param {Object<string, string>} [options.env] - the env the instance runs on (a copy of the process's by default); each required key it lacks is written into it.
 * @returns {Omega} what initialize() returned.
 */
function bootOmega(instance = new Omega(), { env = ownEnv() } = {}) {
  for (const { key } of baseMissingKeys(env, { target: 'backend', verb: 'start' })) {
    env[key] = `fixture-${key.toLowerCase().replace(/_/g, '-')}`;
  }

  return instance.initialize({ cwd: FIXTURE_DIR, runnerHost: true, env });
}

module.exports = { bootOmega, FIXTURE_DIR };
