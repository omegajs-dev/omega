/**
 * The backend test verb's seed: check and seed the stack once and run the chosen
 * scopes' `test/_init.js` setups. A method mixed into TestCommand (test.js) with
 * `Object.assign(TestCommand.prototype, ...)`, so it stays on the instance.
 */
const { InitHookError } = require('@omega.js/devkit/test/init-hooks');
const { prepareRun, PreflightError } = require('../utils/test-run.js');

const seedMethods = {
  /**
   * Check and seed the stack once and run the chosen scopes' `test/_init.js` setups,
   * in this process: the setups' stand-in in runScopes, since the seed takes the hooks'
   * accounts. The facts it answers are what `emulator()` hands a suite.
   * @param {object} config - The run's config, its ports the resolved ones and its env published (prepareStack).
   * @param {Array<{dir: string, label: string}>} roots - The chosen scopes' `test/` folders runScopes hands the setups.
   * @returns {Promise<{exitCode: number}|{facts: object}>} The run's facts; 1 on a failed check or a broken hook.
   */
  async seedStack(config, roots) {
    try {
      return { facts: { config, ...await prepareRun(config, roots, { env: this.env }) } };
    } catch (error) {
      if (!(error instanceof PreflightError) && !(error instanceof InitHookError)) throw error;
      this.logError(error.message);
      return { exitCode: 1 };
    }
  },
};

module.exports = { seedMethods };
