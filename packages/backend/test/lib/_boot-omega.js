/**
 * A REAL Omega instance, booted fresh (`new Omega()`, never the singleton)
 * against the bundled fixture, for the suites that run with no emulator. The
 * boot is the test-runner boot (`runnerHost: true`: no Firebase init, no
 * function wiring); the fixture's required env keys are seeded as the test
 * command's `ensureFixtureEnv` seeds them, for the boot only. A process no lane
 * has named an environment for is named `testing`, and stays named. The process
 * that loads this file runs on a scratch home, so the boot adds no line to the
 * machine's brand list. `_`-prefixed: the runner skips it in discovery.
 */
require('../../dist/vendor/devkit/test/temp-home.js');
const path = require('node:path');
const { baseMissingKeys } = require('./_shared-config.js');
const { Omega } = require('../../dist/omega/index.js');
const { withEnv } = require('@omega.js/backend/test');

const FIXTURE_DIR = path.join(__dirname, '..', '..', 'dist', 'test', 'fixtures', 'firebase-project');

/**
 * Boot a fresh instance.
 * @param {Omega} [instance] - the instance to initialize (a new one by default).
 * @returns {Omega} what initialize() returned.
 */
function bootOmega(instance = new Omega()) {
  if (!process.env.OMEGA_ENVIRONMENT) {
    process.env.OMEGA_ENVIRONMENT = 'testing';
  }

  const fixtureKeys = baseMissingKeys({}, { target: 'backend', verb: 'start' })
    .map((row) => row.key)
    .filter((key) => !process.env[key])
    .map((key) => [key, `fixture-${key.toLowerCase().replace(/_/g, '-')}`]);

  return withEnv(Object.fromEntries(fixtureKeys), () => instance.initialize({ cwd: FIXTURE_DIR, runnerHost: true }));
}

module.exports = { bootOmega, FIXTURE_DIR };
