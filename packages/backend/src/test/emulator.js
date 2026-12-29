/**
 * `emulator()`: what a backend suite reaches the run's emulator through, built
 * once per file process from the facts `omega test` wrote after it booted and
 * seeded the emulator (run-facts.js). It answers
 *
 *   { http, accounts, firestore, cron, jobs, admin, omega, ctx, rules, config, payments }
 *
 * `http` is unsigned; `http.as('<persona>')` signs in as `admin`, `user` (the
 * basic account), a seeded account id, or `none`. A plain run arms the connect
 * trap here, so a request to a host outside the machine throws; the rules
 * context and the firebase-admin apps end with the file.
 */
const { AsyncLocalStorage } = require('node:async_hooks');
const { after } = require('@omega.js/devkit/test');

const HttpClient = require('./utils/http-client.js');
const rulesClient = require('./utils/firestore-rules-client.js');
const connectTrap = require('@omega.js/devkit/test/connect-trap');
const { readRunFacts } = require('@omega.js/devkit/test/run-facts');
const { bootRunnerHost } = require('./runner-host.js');
const { createFirestoreHelper } = require('./firestore-helper.js');
const { createCronHelper } = require('./cron-helper.js');
const { createJobsHelper } = require('./jobs-helper.js');
const { paymentsMeta } = require('./payments-meta.js');

// The file's own context, taken as the door loads at the top of the file: Node
// hangs a hook on the test it is called in, so the file-end hook is hung from here.
const atFileTop = AsyncLocalStorage.snapshot();

let built = null;

/**
 * The run's emulator helpers, built on the first call in this process.
 * @returns {Promise<{http: HttpClient, accounts: object|null, firestore: object, cron: object, jobs: object, admin: object, omega: object, ctx: object, rules: object|null, config: object, payments: object}>}
 */
function emulator() {
  if (built === null) built = build();
  return built;
}

async function build() {
  const { config, accounts, extraAccounts } = readRunFacts();
  let rules = null;

  // Hung before anything opens, so a boot that throws part way still ends what it opened.
  atFileTop(() => after(async () => {
    if (rules) await rules.cleanup();
    await Promise.all(require('firebase-admin').apps.map((app) => app.delete()));
  }));

  const { admin, omega, ctx } = await bootRunnerHost(config);

  // A custom-server backend has no emulator, so no rules to test against
  if (!config.custom) {
    rules = await rulesClient.createRulesContext({
      projectId: config.cloud.config.projectId,
      port: config.emulatorPorts.firestore,
      accounts,
      extraAccounts,
    });
  }

  connectTrap.installForPlainRun();

  return {
    http: new HttpClient({ apiUrl: config.apiUrl, accounts, adminKey: config.adminKey, webhookKey: config.webhookKey }),
    accounts,
    firestore: createFirestoreHelper(admin),
    cron: createCronHelper(config),
    jobs: createJobsHelper(omega, ctx),
    admin,
    omega,
    ctx,
    rules,
    config,
    payments: paymentsMeta(config),
  };
}

module.exports = { emulator };
