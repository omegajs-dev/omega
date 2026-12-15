/**
 * The machine home of a run of a project that is no brand of this machine: a
 * scratch one for the whole process, taken by requiring `./temp-home`.
 */
const path = require('node:path');

/**
 * A run of a project that is no brand of this machine takes `./temp-home` before
 * its first config load, and every child inherits it. Backend's and desktop's test
 * verbs call it for their bundled fixture, and web's test door for a run from the
 * web package itself. Any other project keeps the real home.
 *
 * @param {string} project - The project the run boots.
 * @param {string} bundled - The project that takes the scratch home (an absolute path).
 * @param {object} [options]
 * @param {object} [options.env] - The run's own env, given the names `./temp-home` sets on the process (default: process.env).
 * @returns {boolean} Whether the scratch home was taken.
 */
function fixtureScratchHome(project, bundled, { env = process.env } = {}) {
  if (path.resolve(project) !== bundled) {
    return false;
  }
  Object.assign(env, require('./temp-home'));
  return true;
}

module.exports = { fixtureScratchHome };
