/**
 * dev-facts.js: the ONE missing-dev-fact error. Browser code can read neither env nor
 * files, so every surface BAKES the resolved port map into `OMEGA_BUILD_JSON.config.dev`,
 * and a read that finds none throws THIS error.
 *
 * Never fall back to a classic port number here or in a reader: nothing identity-checks
 * what answers on a port, so a guess fails as an auth mystery or a silent connection
 * refusal. Why: docs/shared/config.md § Port auto-allocation.
 *
 * This module requires NOTHING: it is bundled into browser artifacts (the
 * desktop renderer, every extension bundle) and vendored into @omega.js/client.
 */

// The ONE key every surface bakes the resolved map under, spelled once.
const DEV_FACT_CHANNEL = 'OMEGA_BUILD_JSON.config.dev';

/**
 * The error a surface throws when a dev fact it needs was never baked.
 *
 * @param {string} what - the fact, named the way the caller wanted it
 *   ("dev port for `auth`", "dev website origin").
 * @param {string} writer - the build step that writes the map on THIS surface,
 *   so the message says where to go and not just what is absent.
 * @returns {Error} the error to throw.
 */
function devFactMissing(what, writer) {
  return new Error(`No resolved ${what} in ${DEV_FACT_CHANNEL}. It is written by ${writer}. A build made without it is not a build, so nothing here assumes a classic port.`);
}

/**
 * Env-var name for a port ('auth' -> 'OMEGA_AUTH_PORT').
 * @param {string} name - Port name.
 * @returns {string} Env var name.
 */
function envName(name) {
  return `OMEGA_${name.toUpperCase()}_PORT`;
}

/**
 * A raw port value (an env string, a baked number) as a port, or null.
 * @param {string|number} [raw] - The value to read.
 * @returns {number|null} The positive integer port, or null when unset/invalid.
 */
function parsePort(raw) {
  const port = Number.parseInt(raw, 10);
  return Number.isInteger(port) && port > 0 ? port : null;
}

module.exports = {
  DEV_FACT_CHANNEL,
  devFactMissing,
  envName,
  parsePort,
};
