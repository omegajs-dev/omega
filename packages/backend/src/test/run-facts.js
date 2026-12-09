/**
 * The run's facts: what `omega test` hands every suite process of one backend
 * run, written once by the verb after the seed and read by `emulator()`. One
 * JSON file, its path on `OMEGA_TEST_RUN`:
 *
 *   { config, accounts, extraAccounts }
 *
 * `config` is the brand config plus the run's own keys (`apiUrl`, `projectDir`,
 * `emulatorPorts`, `custom`, `adminKey`, `webhookKey`, `domain`); `accounts`
 * the seeded personas with their private keys (null on a custom backend);
 * `extraAccounts` the `test/_init.js` table they were seeded from.
 */
const fs = require('node:fs');
const path = require('node:path');

// The env var naming the facts file.
const RUN_FACTS_ENV = 'OMEGA_TEST_RUN';

/**
 * Write the facts into `dir`.
 * @param {string} dir - A folder the run owns.
 * @param {{config: object, accounts: object|null, extraAccounts: object}} facts - What a suite reads.
 * @returns {string} The file's path, for `RUN_FACTS_ENV`.
 */
function writeRunFacts(dir, facts) {
  const file = path.join(dir, 'run.json');
  fs.writeFileSync(file, JSON.stringify(facts));
  return file;
}

/**
 * Read the facts the verb wrote for this run.
 * @param {object} [env] - The environment naming the file (default process.env).
 * @returns {{config: object, accounts: object|null, extraAccounts: object}} The facts.
 * @throws {Error} When no run named a file: the suite ran outside `npx omega test`.
 */
function readRunFacts(env = process.env) {
  const file = env[RUN_FACTS_ENV];
  if (!file) {
    throw new Error(`${RUN_FACTS_ENV} is not set: a backend suite that calls emulator() runs under \`npx omega test\`, which boots and seeds the emulator first`);
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

module.exports = { RUN_FACTS_ENV, writeRunFacts, readRunFacts };
