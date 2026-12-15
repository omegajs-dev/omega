/**
 * in-project: `createInProject(src, task)` makes the `inProject` of one framework,
 * which runs a build module or gulp task over a staged project. Those modules read
 * their project (package.json, config, dist) from the cwd as they load, so each run
 * gets the folder, the env and a module cache of its own, all handed back after it.
 */
const path = require('node:path');
const { replaceEnv } = require('./replace-env.js');
const { isInside } = require('../typed-path.js');

/**
 * The `inProject` of one framework.
 * @param {string} src - The root its modules load from; every cached one inside it is loaded again.
 * @param {string} [task] - The module a call that names none loads.
 * @returns {Function} `inProject`, below.
 */
function createInProject(src, task) {
  /**
   * Run `fn(module)` with the cwd pinned to `dir`, `process.env` holding exactly
   * `env` and the module loaded fresh.
   * @param {string} dir - The project's folder.
   * @param {Function} fn - Handed the module, sync or async.
   * @param {string} [taskPath] - The module, absolute or from `src`.
   * @param {object} [options]
   * @param {object} [options.env] - The environment of the run (default: the one in force).
   * @returns {Promise<*>} What `fn` answers.
   */
  return async function inProject(dir, fn, taskPath = task, { env = process.env } = {}) {
    const oldCwd = process.cwd();
    // Only the process can hold this env: gulp calls a task with a callback alone,
    // and build.js names the environment as it loads, so no option reaches either.
    const oldEnv = { ...process.env };
    const flush = () => {
      for (const key of Object.keys(require.cache)) {
        if (isInside(src, key)) delete require.cache[key];
      }
    };

    flush();
    try {
      process.chdir(dir);
      replaceEnv(env);
      return await fn(require(path.resolve(src, taskPath)));
    } finally {
      process.chdir(oldCwd);
      replaceEnv(oldEnv);
      flush();
    }
  };
}

module.exports = { createInProject };
