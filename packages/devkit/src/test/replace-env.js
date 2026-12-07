/**
 * Set `process.env` to exactly one set of variables, in place: the one way a
 * test swaps the whole environment and puts it back.
 */

/**
 * Make `process.env` hold exactly `env`: delete each name `env` lacks, then assign the rest.
 * It edits the object in place and never reassigns it: on Node 24.23 a
 * reassigned `process.env` does not reach the children a later spawn starts.
 *
 * @param {Object<string, string>} env - The variables `process.env` holds afterwards
 */
function replaceEnv(env) {
  for (const name of Object.keys(process.env)) {
    if (!Object.hasOwn(env, name)) delete process.env[name];
  }
  Object.assign(process.env, env);
}

module.exports = { replaceEnv };
