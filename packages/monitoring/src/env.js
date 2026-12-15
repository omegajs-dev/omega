/**
 * env: the Node/Electron half of core's gate seam. core.js is pure so the browser bundle
 * can import it; every `process.env` read lives HERE.
 *
 * The switches, in the order they win:
 *   OMEGA_SENTRY_ENABLED=false  kill switch: nothing reports, ever
 *   OMEGA_ENVIRONMENT=testing   a test run never pollutes a live project
 *   OMEGA_SENTRY_FORCE=true     report from a non-production run (local proving)
 *   the production signal       a boolean the host supplies, else the ONE environment
 * Why, and why never OMEGA_BUILD_MODE: docs/shared/monitoring.md § The switches.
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
 * @param {object} [options]
 * @param {object} [options.env] - the env object to read (default `process.env`)
 * @returns {{ killed: boolean, killedReason: string|null, isProduction: boolean, allowInDev: boolean, forceHint: string }}
 */
function readGates(host, { env = process.env } = {}) {
  host = host || {};
  const gates = readEnvironmentGates(host, 'OMEGA_ENVIRONMENT', { env });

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
