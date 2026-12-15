/**
 * The run's facts: what `omega test` hands every suite process of one run,
 * written once by the verb before the runner starts and read in each suite.
 * One JSON file, its path on `OMEGA_TEST_RUN`; each framework's verb owns its
 * shape (backend's is `{ config, accounts, extraAccounts }`, read by `emulator()`).
 */
const fs = require('node:fs');
const path = require('node:path');

// The env var naming the facts file.
const RUN_FACTS_ENV = 'OMEGA_TEST_RUN';

/**
 * Write the facts into `dir`.
 * @param {string} dir - A folder the run owns.
 * @param {object} facts - What a suite reads, as JSON.
 * @returns {string} The file's path, for `RUN_FACTS_ENV`.
 */
function writeRunFacts(dir, facts) {
  const file = path.join(dir, 'run.json');
  fs.writeFileSync(file, JSON.stringify(facts));
  return file;
}

/**
 * Read the facts the verb wrote for this run.
 * @param {object} [options]
 * @param {object} [options.env] - The environment naming the file (default: process.env).
 * @returns {object} The facts.
 * @throws {Error} When no run named a file: the suite ran outside `npx omega test`.
 */
function readRunFacts({ env = process.env } = {}) {
  const file = env[RUN_FACTS_ENV];
  if (!file) {
    throw new Error(`${RUN_FACTS_ENV} is not set: a suite that reads the run's facts runs under \`npx omega test\`, which writes them before any suite starts`);
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

module.exports = { RUN_FACTS_ENV, writeRunFacts, readRunFacts };
