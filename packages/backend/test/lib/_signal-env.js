/**
 * An env of a case's own for an instance whose environment the case decides.
 * `OMEGA_ENVIRONMENT` is the one input getEnvironment() reads; the other three
 * are the ambient signals a boot resolves it from. All four are off unless the
 * case names one. `_`-prefixed: the runner skips it in discovery.
 */
const { ownEnv } = require('@omega.js/backend/test');

/**
 * @param {Object<string, string|undefined>} [vars] - The signals the case names, and any other var it sets
 * @returns {Object<string, string>} The env
 */
const signalEnv = (vars = {}) => ownEnv({
  OMEGA_ENVIRONMENT: undefined,
  ENVIRONMENT: undefined,
  FUNCTIONS_EMULATOR: undefined,
  TERM_PROGRAM: undefined,
  ...vars,
});

/**
 * The env of a deployed production run.
 * @param {Object<string, string|undefined>} [vars] - Any other var the case sets
 * @returns {Object<string, string>} The env
 */
const productionEnv = (vars = {}) => signalEnv({ OMEGA_ENVIRONMENT: 'production', ENVIRONMENT: 'production', ...vars });

module.exports = { signalEnv, productionEnv };
