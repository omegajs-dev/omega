/**
 * The once-per-run half of a backend `omega test`, in the verb's own process
 * once the emulator is up: the env the run's processes share, the install,
 * health and project checks, the persona seed, the accounts' rules roles and
 * the `test/_init.js` setups. A failed check is one PreflightError line.
 *
 *   runEnv(config, laneEnv) -> the env vars every process of the run reads
 *   prepareRun(config)      -> { accounts, extraAccounts }, what emulator() hands a suite
 */
const os = require('node:os');
const path = require('node:path');
const Logger = require('@omega.js/devkit/logger');
const { portsToEnv } = require('@omega.js/config');
const { runInitSetups } = require('@omega.js/devkit/test/init-hooks');
const HttpClient = require('../../test/utils/http-client.js');
const rulesClient = require('../../test/utils/firestore-rules-client.js');
const connectTrap = require('../../test/connect-trap.js');
const { bootRunnerHost } = require('../../test/runner-host.js');
const { seed, testRoots } = require('../../test/seed.js');
const { ON_CREATE_NEVER_COMPLETED } = require('../../test/test-accounts.js');
const { emulatorHostsEnv } = require('./emulator-hosts.js');

const logger = new Logger('test-run');

class PreflightError extends Error {
  /**
   * @param {string} step - The check that failed (`health check`, `accounts`, ...).
   * @param {string} detail - Why.
   */
  constructor(step, detail) {
    super(`Pre-flight ${step}: ${detail}`);
    this.name = 'PreflightError';
  }
}

/**
 * The env every process of the run reads: the RESOLVED ports minus the TLS
 * front (a run is a plain-http client of the stack, hosting's internal port
 * included), every emulator host the Firebase clients connect to, the project
 * the emulator booted with, and an opened lane's own vars.
 * @param {object} config - The run's config, `emulatorPorts` and `cloud.config.projectId` resolved.
 * @param {object} [laneEnv] - What an opened lane brought up.
 * @returns {object} The env vars.
 */
function runEnv(config, laneEnv = {}) {
  const { https: _tlsFront, ...plainHttpPorts } = config.emulatorPorts;
  return {
    ...portsToEnv(plainHttpPorts),
    ...emulatorHostsEnv(config.emulatorPorts),
    GCLOUD_PROJECT: config.cloud.config.projectId,
    ...laneEnv,
  };
}

// An install under ~/node_modules shadows every local project copy.
function checkInstall() {
  const homeModules = path.join(os.homedir(), 'node_modules');
  if (!__dirname.startsWith(homeModules)) return;
  throw new PreflightError('install', `@omega.js/backend is running from ~/node_modules (home directory install), likely an accidental global install that shadows local project copies. Fix: rm -rf ${homeModules} ${path.join(os.homedir(), 'package.json')} ${path.join(os.homedir(), 'package-lock.json')} (running from ${__dirname})`);
}

// The running emulator must belong to this project: another project's stack on
// the same ports answers every request with the wrong rewrites.
function checkProjectMismatch(config, healthData) {
  const expected = config.cloud.config.projectId;
  const running = healthData?.projectId;
  if (running && running !== expected) {
    logger.error(`✗ Project mismatch: the running emulator belongs to "${running}" but this project is "${expected}". Stop the other emulator first, then run: npx omega emulator`);
    throw new PreflightError('health check', `project mismatch: the running emulator belongs to "${running}", this project is "${expected}"`);
  }
}

async function checkHealth(config) {
  let response;
  try {
    response = await new HttpClient({ apiUrl: config.apiUrl }).get('omega/health');
  } catch (error) {
    logger.error(`✗ Server health: ${error.message}`);
    throw new PreflightError('health check', error.message);
  }

  if (!response.success) {
    logger.error(`✗ Server health: not responding at ${config.apiUrl}: ${response.error} (are the functions running?)`);
    throw new PreflightError('health check', `server not responding at ${config.apiUrl}: ${response.error}`);
  }

  logger.log('✓ Server health');
  checkProjectMismatch(config, response.data);

  // The emulator re-reads the mode file the test command wrote, so this IS the live mode.
  logger.log(`Mode: ${response.data?.testExtendedMode ? 'extended (real external APIs)' : 'normal (external APIs skipped)'}`);
}

async function seedAccounts(admin, config, hooks) {
  let seeded;
  try {
    seeded = await seed({ admin, domain: config.domain, config, hooks });
  } catch (error) {
    if (error.code !== ON_CREATE_NEVER_COMPLETED) throw error;
    throw new PreflightError('accounts', error.message);
  }
  if (!seeded.accounts) {
    throw new PreflightError('accounts', 'the persona seed failed (its reason is above)');
  }
  return seeded;
}

async function seedRulesRoles(config, { accounts, extraAccounts }) {
  try {
    await rulesClient.seedRulesAccounts({ projectId: config.cloud.config.projectId, port: config.emulatorPorts.firestore, accounts, extraAccounts });
  } catch (error) {
    logger.error(`✗ The accounts' rules roles: ${error.message}`);
    throw new PreflightError('rules context', error.message);
  }
  logger.log('✓ The accounts\' rules roles');
}

/**
 * Check the install and the stack, seed it once and run each `test/_init.js`
 * setup once, in this process. A custom-server backend has no stack to check or
 * seed, so its setups get `accounts: null`. A setup runs under the connect trap, as a suite does.
 * @param {object} config - The run's config, its env already in process.env (runEnv).
 * @returns {Promise<{accounts: object|null, extraAccounts: object}>} The seeded accounts and the hooks' table.
 * @throws {PreflightError|import('@omega.js/devkit/test/init-hooks').InitHookError} On a failed check or a broken hook.
 */
async function prepareRun(config) {
  checkInstall();
  const { admin, omega, ctx } = await bootRunnerHost(config);
  let seeded = { accounts: null, extraAccounts: {} };

  await runInitSetups(testRoots(config.projectDir), config.projectDir, {
    factoryArgs: { config, omega, ctx },
    setupContext: async ({ hooks }) => {
      if (!config.custom) {
        await checkHealth(config);
        seeded = await seedAccounts(admin, config, hooks);
        await seedRulesRoles(config, seeded);
      }
      connectTrap.installForPlainRun();
      return { admin, config, accounts: seeded.accounts, omega, ctx };
    },
  });

  return { accounts: seeded.accounts, extraAccounts: seeded.extraAccounts };
}

module.exports = { runEnv, prepareRun, PreflightError };
