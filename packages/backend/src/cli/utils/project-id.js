/**
 * The Firebase project of a backend target: the ONE answer, for the scaffold and for every
 * verb that names a project.
 *
 * The config is the source of truth. The Firebase key comes next, since it opens one project,
 * and then `.firebaserc`, which the scaffold makes from those two.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const { loadConfig } = require('@omega.js/config');
const { resolveServiceAccountPath } = require('@omega.js/devkit/service-account');
const { loadJSON } = require('../commands/setup-tests/helpers.js');

/**
 * What one source says, or undefined when it is not there or does not load: the target
 * checks name a file that is broken.
 * @param {function(): (string|undefined)} read - Reads the id off the source.
 * @returns {string|undefined}
 */
function idFrom(read) {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/**
 * The project id of a target.
 *
 * @param {string} projectDir - The target root.
 * @param {object} [options]
 * @param {object} [options.env] - The environment the config is resolved in, and `GCLOUD_PROJECT` is read from (default: process.env).
 * @returns {string} The project id; `demo-project`, which opens no live project, when nothing names one.
 */
function resolveProjectId(projectDir, { env = process.env } = {}) {
  const keyPath = resolveServiceAccountPath(projectDir);

  return idFrom(() => loadConfig(projectDir, 'backend', { env }).config.cloud?.config?.projectId)
    || (keyPath && idFrom(() => jetpack.read(keyPath, 'json').project_id))
    || idFrom(() => loadJSON(path.join(projectDir, '.firebaserc')).projects?.default)
    || env.GCLOUD_PROJECT
    || 'demo-project';
}

module.exports = { resolveProjectId };
