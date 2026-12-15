// The env a runner suite hands the runner command in place of the process's own, and the
// runner home another system's machine would take.

// The scratch redirect first: runner.js freezes its home and Startup folder as it loads.
const { FILLED } = require('../../dist/test/utils/runner-scratch.js');
const { ownEnv } = require('@omega.js/desktop/test');
const { defaultRunnerHome } = require('../../dist/utils/runner-env.js');

/**
 * An env of the case's own for one runner run off Windows: the signing box's values the
 * shell holds are gone, the platform gate is opened, then `vars` are set.
 * @param {Object<string, string>} [vars] - The box's values (default: every required one, filled).
 * @returns {Object<string, string>}
 */
const boxEnv = (vars = FILLED) => ({
  ...ownEnv([...Object.keys(FILLED), 'OMEGA_RUNNER_ORGS']),
  OMEGA_RUNNER_FORCE: '1',
  ...vars,
});

/**
 * The runner home a machine of `platform` takes when nothing names one.
 * @param {object} t - The case's context.
 * @param {string} platform - As `process.platform` spells it: one machine runs one system.
 * @param {Object<string, string>} [env] - The box's environment.
 * @returns {string}
 */
function defaultHomeOn(t, platform, env = {}) {
  const { mock } = t.mock.property(process, 'platform', platform);
  const home = defaultRunnerHome({ env });
  mock.restore();
  return home;
}

module.exports = { boxEnv, defaultHomeOn };
