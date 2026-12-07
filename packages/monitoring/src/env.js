/**
 * env — the Node/Electron half of core's gate seam (#380).
 *
 * core.js is pure so the browser bundle can import it; every `process.env` read
 * lives HERE, and only hosts with a real process require this file.
 *
 * The switches, in the order they win:
 *   OMEGA_SENTRY_ENABLED=false  kill switch — nothing reports, ever
 *   OMEGA_ENVIRONMENT=testing   a test run never pollutes a live project
 *   OMEGA_SENTRY_FORCE=true     report from a non-production run (local proving)
 *   the ONE environment         the DEFAULT production signal, for hosts that
 *                               pass no runtime one
 *
 * The production signal is the host's to supply, and the DEFAULT is the one
 * environment every OMEGA target answers from
 * ([#817](https://github.com/Omega-JS-Stack/omega/issues/817)):
 * `@omega.js/config/environment`'s `isProduction()`, read off the host the gates
 * were asked for (`process.env.OMEGA_ENVIRONMENT` on Node, the host's baked
 * `config.environment` in a browser-ish context such as a renderer bundle).
 * OMEGA_BUILD_MODE used to be that default, which made it a FIFTH production
 * signal with its own opinion: a build-mode run of a development artifact
 * reported as production, and a packaged production app whose lane did not
 * carry the flag reported as development. @omega.js/backend still passes its
 * own answer in (`omega.isProduction()`), and a boolean a host supplies
 * always wins.
 */

const { readEnvironmentGates } = require('./gates.js');

// What a non-production run is told: the force switch is a process's alone
const FORCE_HINT = 'set OMEGA_SENTRY_FORCE=true to override';

/**
 * Read the environment gates for core.resolveConfig(): the one environment's
 * gates (gates.js, shared with a page), with this process's switches over them.
 * @param {object} [host] - the host's own signals, and the context the one
 *   environment is read off (an Omega instance carrying the baked `config`)
 * @param {boolean} [host.isProduction] - overrides the one environment's answer
 * @param {boolean} [host.allowInDev] - the host's own dev opt-in (e.g. @omega.js/backend's `reportErrorsInDev`)
 * @returns {{ killed: boolean, killedReason: string|null, isProduction: boolean, allowInDev: boolean, forceHint: string }}
 */
function readGates(host) {
  host = host || {};
  const env = process.env;
  const gates = readEnvironmentGates(host, 'OMEGA_ENVIRONMENT');

  // The kill variable sits above a test run, so its reason is the one logged
  const killedReason = env.OMEGA_SENTRY_ENABLED === 'false'
    ? 'OMEGA_SENTRY_ENABLED=false'
    : gates.killedReason;

  return {
    killed:       !!killedReason,
    killedReason,
    isProduction: typeof host.isProduction === 'boolean'
      ? host.isProduction
      : gates.isProduction,
    allowInDev:   !!host.allowInDev || env.OMEGA_SENTRY_FORCE === 'true',
    forceHint:    FORCE_HINT,
  };
}

module.exports = { readGates };
