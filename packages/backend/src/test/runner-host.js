/**
 * The process a backend test run's code runs in, as a host of the real
 * instance: firebase-admin from emulatorAdmin, pointed at the run's emulator
 * (the hosts ride the env `omega test` sets), and the instance booted as a
 * runner host on the staged tree the function workers read, with a Context on
 * it. The verb boots one for the seed and the `test/_init.js` hooks, `emulator()` one per suite file.
 */
const path = require('node:path');
const { emulatorAdmin } = require('./emulator-admin.js');

/**
 * Boot firebase-admin and the instance for a run.
 * @param {{projectDir: string, emulatorPorts: object, cloud: {config: {projectId: string, storageBucket: string}}}} config - The run's config.
 * @param {object} [options]
 * @param {object} [options.env] - The env object the instance boots on (default `process.env`).
 * @returns {Promise<{admin: object, omega: object, ctx: object}>} firebase-admin, the instance and a Context on it.
 */
async function bootRunnerHost(config, { env = process.env } = {}) {
  const { projectId, storageBucket } = config.cloud.config;
  const admin = await emulatorAdmin(projectId, config.emulatorPorts, storageBucket);
  const omega = bootInstance(config.projectDir, { env });
  const Context = require('../omega/context.js');
  const ctx = new Context(omega, {}, { functionName: 'backend-test-runner', accept: 'json' });

  return { admin, omega, ctx };
}

/**
 * Boot the instance alone: config and the services load, while the Firebase init, the
 * function wiring, the server and Sentry stay off.
 * @param {string} projectDir - The target, whose staged `dist/` it reads.
 * @param {object} options
 * @param {object} options.env - The env object it boots on.
 * @returns {object} The instance.
 */
function bootInstance(projectDir, { env }) {
  return require('../omega/index.js').initialize({ cwd: path.join(projectDir, 'dist'), runnerHost: true, env });
}

module.exports = { bootRunnerHost, bootInstance };
