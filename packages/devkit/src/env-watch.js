/**
 * env-watch: the `.env` chain as a WATCH INPUT for the web, desktop and extension
 * dev lanes. The backend's stage watch has its own (stage-functions.js).
 *
 * Every layer is watched (company, brand, target), each as TWO files, its `.env`
 * and the `.env.<environment>` overlay that wins over it, there or not yet.
 *
 * Values NEVER reach a log line: a reload names the FILE that changed.
 */

const { envLevelFiles, envEnvironment, reloadEnv } = require('@omega.js/config');
const { watchFiles } = require('./watch.js');

/**
 * Watch every file config's `envLevelFiles` lists and reload the cascade into `env` on a
 * change, so the NEXT rebuild reads the added, edited and dropped keys alike. A SHELL-set
 * value always wins. The watch rides ALONG with a dev lane: it never keeps the process running.
 * @param {object} options - Beside the keys below, `env`, the environment reloaded (default: process.env),
 *   and `log`, a line logger (default: silent).
 * @param {string} options.projectDir - The target root.
 * @param {string} [options.target] - Target name, which delivers the schema's `deliverAs` renames.
 * @param {string} [options.environment] - The environment whose overlay is an input (default: the running one).
 * @param {number} [options.since] - When `env` was loaded, in ms (default: the call).
 * @returns {{ inputs: Array<{ level: string, file: string }>, close: function }} `inputs`: absolute paths, weakest level first.
 */
function watchEnvChain({ projectDir, target, environment, since, log = () => {}, env = process.env }) {
  const named = environment || envEnvironment({ env });
  const inputs = envLevelFiles(projectDir, { environment: named, env });

  const { close } = watchFiles({
    paths: inputs.map(({ file }) => file),
    since,
    onChange: (changes) => {
      reloadEnv(projectDir, { target, env, environment: named });
      log(`Reloaded the .env cascade: ${changes.map(({ file }) => file).join(', ')} changed`);
    },
  });

  return { inputs, close };
}

module.exports = { watchEnvChain };
