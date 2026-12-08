/**
 * Set or clear a few env vars and put each back after: `applyEnv` for a span
 * that is not one body (a before and its after), `withEnv` for one body. The
 * one way a test changes part of `process.env`.
 */

const { afterSettle } = require('./after-settle.js');

/**
 * Apply `vars` to `process.env` in place (`undefined` deletes the name, any
 * other value is assigned) and answer the function that puts each named var
 * back as it was (an absent one is deleted again).
 *
 * @param {Object<string, string|undefined>} vars - The vars to set or clear
 * @returns {function(): void} restore
 */
function applyEnv(vars) {
  const assign = (pairs) => {
    for (const [name, value] of pairs) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  const saved = Object.keys(vars).map((name) => [name, process.env[name]]);
  assign(Object.entries(vars));
  return () => assign(saved);
}

/**
 * Apply `vars` as `applyEnv` does, run `fn`, then restore them after a
 * returned promise settles, or a throw.
 *
 * @param {Object<string, string|undefined>} vars - The vars to set or clear
 * @param {function} fn - The case body, sync or async
 * @returns {*} What `fn` returns; a promise when it returns one
 */
function withEnv(vars, fn) {
  return afterSettle(fn, applyEnv(vars));
}

module.exports = { applyEnv, withEnv };
