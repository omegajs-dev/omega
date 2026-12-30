/**
 * How ONE backend target runs: `firebase` (Cloud Functions, the default) or `custom` (a server
 * of its own). It is the loader's answer for that target, so it holds wherever a brand wrote
 * `projectType`. The backend's commands and the manager both ask here.
 * The key: docs/shared/config.md § Backend project type.
 */

const { loadConfig } = require('./load.js');
const { backendProjectType } = require('./schema.js');

/**
 * The project type of the backend target at a folder, which need not be there yet.
 *
 * A config that is missing or does not load reads `firebase`: the step that checks the config
 * names the fault, not a question about the kind. The load writes no line in the machine registry.
 *
 * @param {string} targetRoot - The backend target's root.
 * @param {object} [options]
 * @param {object} [options.env] - The environment the config is resolved in (default: process.env).
 * @param {string} [options.environment] - The overlay's environment (default: the running one).
 * @returns {'firebase'|'custom'}
 */
function resolveProjectType(targetRoot, { env = process.env, environment } = {}) {
  try {
    return backendProjectType(loadConfig(targetRoot, 'backend', { env, environment, record: false }).config);
  } catch {
    return 'firebase';
  }
}

module.exports = { resolveProjectType };
