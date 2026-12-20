/**
 * target-env: the env a target's own script starts with. A process gets its keys from
 * ONE fold, whoever runs it: omega's CLI folds its target's `.env` cascade on boot, so a
 * script that runs it starts from the shell alone; any other script cannot fold, so the
 * manager folds for it. The contract: docs/shared/config.md § The .env cascade.
 */
const { loadEnv } = require('@omega.js/config');
const { scriptName } = require('@omega.js/devkit/verb-scripts');
const { verbEnvironment } = require('@omega.js/devkit/verbs');

const { targetScripts } = require('./custom-target.js');
const { isFrameworkScript } = require('./framework-bin.js');

/**
 * The env one target's script for a verb starts with. `entry.target` is null on a custom
 * target, so it gets every key of the cascade under its own name; a framework target on
 * the brand's own script gets its own keys, renamed, as its artifact does.
 *
 * @param {object} entry - A discoverTargets entry ({ name, dir, path, target, custom }).
 * @param {string} verb - The verb's row name ('dev', 'deploy', 'build', ...).
 * @param {object} options - `shell`: the env as the terminal had it, before any `.env` was loaded into it.
 * @returns {object} An env of its own; `shell` is never written to.
 */
function targetEnv(entry, verb, { shell }) {
  const env = { ...shell };
  if (isFrameworkScript(targetScripts(entry.path)[scriptName(verb)], verb)) return env;

  loadEnv(entry.path, { target: entry.target, environment: verbEnvironment(verb, { env }), env });
  return env;
}

module.exports = { targetEnv };
