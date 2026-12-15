/**
 * gates: the host half of core's gate seam, the ONE home both gate builders
 * share. `env.js` layers a process's switches over it; `browser.js` hands it to
 * a page as is.
 *
 * The rule it owns: the one environment (`@omega.js/config/environment`), read
 * off the host, is the production signal, and a testing run is killed with its
 * reason. No `process` read here: a page bundle imports this file.
 */

const { isProduction, isTesting } = require('@omega.js/config/environment');

/**
 * Read the gates the one environment answers for a host.
 * @param {object} host - the context the one environment is read off (an
 *   instance carrying the baked `config`, or none on a Node host)
 * @param {string} input - the input's name, for the testing reason
 *   (`OMEGA_ENVIRONMENT` on Node, `config.environment` on a page)
 * @param {object} [options]
 * @param {object} [options.env] - the env object to read (default: the process's own, if any)
 * @returns {{ killed: boolean, killedReason: string|null, isProduction: boolean, allowInDev: boolean }}
 */
function readEnvironmentGates(host, input, { env } = {}) {
  const killedReason = isTesting.call(host, { env }) ? `test run (${input}=testing)` : null;

  return {
    killed:       !!killedReason,
    killedReason,
    isProduction: isProduction.call(host, { env }),
    allowInDev:   false,
  };
}

module.exports = { readEnvironmentGates };
