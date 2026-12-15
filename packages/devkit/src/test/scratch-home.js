/**
 * The machine home of a framework's own test run: a scratch one for the whole
 * verb process, taken by requiring `./temp-home`, the file the test door loads.
 */
const path = require('node:path');

/**
 * A framework's own run takes `./temp-home` in its verb, before its first config
 * load, and every child inherits it: backend's for its bundled fixture and the
 * sandbox brand, desktop's and extension's for their bundled fixture. Any other
 * project keeps the real home in the verb.
 *
 * @param {string} project - The project the run boots.
 * @param {string[]} own - The package's own projects, each an absolute path.
 * @param {object} [options]
 * @param {object} [options.env] - The run's own env, given the names `./temp-home` sets on the process (default: process.env).
 * @returns {boolean} Whether the scratch home was taken.
 */
function fixtureScratchHome(project, own, { env = process.env } = {}) {
  if (!own.includes(path.resolve(project))) {
    return false;
  }
  Object.assign(env, require('./temp-home'));
  return true;
}

module.exports = { fixtureScratchHome };
