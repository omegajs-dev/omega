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

  // Config and the services load; the Firebase init, the function wiring, the server and Sentry stay off
  const omega = require('../omega/index.js').initialize({ cwd: path.join(config.projectDir, 'dist'), runnerHost: true, env });
  const Context = require('../omega/context.js');
  const ctx = new Context(omega, {}, { functionName: 'backend-test-runner', accept: 'json' });

  return { admin, omega, ctx };
}

module.exports = { bootRunnerHost };
