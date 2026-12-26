/**
 * The once-per-run half of a backend `omega test`, in the verb's own process
 * once the emulator is up: the env the run's processes share, the install,
 * health and project checks, the persona seed, the accounts' rules roles and
 * the `test/_init.js` setups. A failed check is one PreflightError line.
 *
 *   runEnv(config, laneEnv)   -> the env vars every process of the run reads
 *   prepareRun(config, roots) -> { accounts, extraAccounts }, what emulator() hands a suite
 */
const os = require('node:os');
const path = require('node:path');
const Logger = require('@omega.js/devkit/logger');
const { isInside } = require('@omega.js/devkit/typed-path');
const { portsToEnv } = require('@omega.js/config');
const { runInitSetups } = require('@omega.js/devkit/test/init-hooks');
const connectTrap = require('@omega.js/devkit/test/connect-trap');
const HttpClient = require('../../test/utils/http-client.js');
const rulesClient = require('../../test/utils/firestore-rules-client.js');
const { bootRunnerHost } = require('../../test/runner-host.js');
const { seed, frameworkFirst } = require('../../test/seed.js');
const { ON_CREATE_NEVER_COMPLETED, SIGNUP_NEVER_COMPLETED, AUTH_CLEAR_REFUSED } = require('../../test/test-accounts.js');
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
  if (!isInside(homeModules, __dirname)) return;
  throw new PreflightError('install', `@omega.js/backend is running from ~/node_modules (home directory install), likely an accidental global install that shadows local project copies. Fix: rm -rf ${homeModules} ${path.join(os.homedir(), 'package.json')} ${path.join(os.homedir(), 'package-lock.json')} (running from ${__dirname})`);
}

// The running emulator must belong to this project: another project's stack on
// the same ports answers every request with the wrong rewrites.
function checkProjectMismatch(config, healthData) {
  const expected = config.cloud.config.projectId;
  const running = healthData?.projectId;
  if (running && running !== expected) {
    throw new PreflightError('health check', `project mismatch: the running emulator belongs to "${running}", this project is "${expected}". Stop the other emulator first, then run: npx omega emulator`);
  }
}

async function checkHealth(config) {
  let response;
  try {
    response = await new HttpClient({ apiUrl: config.apiUrl }).get('omega/health');
  } catch (error) {
    throw new PreflightError('health check', error.message);
  }

  if (!response.success) {
    throw new PreflightError('health check', `server not responding at ${config.apiUrl}: ${response.error} (are the functions running?)`);
  }

  logger.log('✓ Server health');
  checkProjectMismatch(config, response.data);

  // The emulator re-reads the mode file the test command wrote, so this IS the live mode.
  logger.log(`Mode: ${response.data?.testExtendedMode ? 'extended (real external APIs)' : 'normal (external APIs skipped)'}`);
}

/**
 * The persona seed, what the emulator can refuse of it one `Pre-flight accounts:` line:
 * a dead trigger and a refused clear. Any other error is a fault, and is thrown on whole.
 * @param {object} admin - firebase-admin, its default app the emulator's.
 * @param {object} config - The run's config.
 * @param {Array<object>} hooks - The `_init.js` hooks devkit loaded.
 * @returns {Promise<{accounts: object, extraAccounts: object}>} What `seed()` answered.
 * @throws {PreflightError} When the seed did not complete.
 */
async function seedAccounts(admin, config, hooks) {
  let seeded;
  try {
    seeded = await seed({ admin, domain: config.domain, config, hooks });
  } catch (error) {
    if (![ON_CREATE_NEVER_COMPLETED, SIGNUP_NEVER_COMPLETED, AUTH_CLEAR_REFUSED].includes(error.code)) throw error;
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
    throw new PreflightError('rules context', error.message);
  }
  logger.log('✓ The accounts\' rules roles');
}

/**
 * Check the install and the stack, seed it once and run the `test/_init.js` setup
 * of each root once, in this process, the framework's first as every seed reads them.
 * A custom-server backend has no stack to check or seed, so its setups get `accounts: null`.
 * A setup runs under the connect trap, as a suite does.
 * @param {object} config - The run's config, its env (runEnv) already published.
 * @param {Array<{dir: string, label: string}>} roots - The chosen scopes' `test/` folders, in run order.
 * @param {object} [options]
 * @param {object} [options.env] - The environment the runner host and the connect trap read (default: process.env).
 * @returns {Promise<{accounts: object|null, extraAccounts: object}>} The seeded accounts and the hooks' table.
 * @throws {PreflightError|import('@omega.js/devkit/test/init-hooks').InitHookError} On a failed check or a broken hook.
 */
async function prepareRun(config, roots, { env = process.env } = {}) {
  checkInstall();
  const { admin, omega, ctx } = await bootRunnerHost(config, { env });
  let seeded = { accounts: null, extraAccounts: {} };

  await runInitSetups(frameworkFirst(roots), config.projectDir, {
    factoryArgs: { config, omega, ctx },
    setupContext: async ({ hooks }) => {
      if (!config.custom) {
        await checkHealth(config);
        seeded = await seedAccounts(admin, config, hooks);
        await seedRulesRoles(config, seeded);
      }
      connectTrap.installForPlainRun({ env });
      return { admin, config, accounts: seeded.accounts, omega, ctx };
    },
  });

  return { accounts: seeded.accounts, extraAccounts: seeded.extraAccounts };
}

module.exports = { runEnv, prepareRun, seedAccounts, PreflightError };
