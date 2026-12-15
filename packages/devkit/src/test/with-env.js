/**
 * The env a case runs on. `ownEnv` answers a copy of its own to hand the code as
 * `env`. `applyEnv` and `withEnv` change `process.env` itself: `applyEnv` once at the top of a
 * file, for a value every case shares, and either one, put back, for a value that
 * differs by case and only the process can hold. `changedEnvNames` checks that the
 * code left `process.env` alone.
 */

const { afterSettle } = require('./after-settle.js');

/**
 * The name and value pairs `vars` stands for: a list of names clears each one.
 * @param {Object<string, string|undefined>|string[]} vars
 * @returns {Array<[string, string|undefined]>}
 */
function envPairs(vars) {
  return Array.isArray(vars) ? vars.map((name) => [name, undefined]) : Object.entries(vars);
}

/**
 * A copy of `process.env` with `vars` applied, for the `env` option of the code
 * under test. `undefined` removes the name, so the copy does not hold it at all.
 *
 * @param {Object<string, string|undefined>|string[]} [vars] - The vars to set or
 *   remove, or a list of names to remove
 * @returns {Object<string, string>}
 */
function ownEnv(vars = {}) {
  const env = { ...process.env };
  for (const [name, value] of envPairs(vars)) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  return env;
}

/**
 * The names `process.env` holds at another value than in `before`, a copy taken
 * earlier. Names alone, so a failure never prints a value of the machine's env.
 *
 * @param {Object<string, string>} before - The copy, `{ ...process.env }`
 * @returns {string[]}
 */
function changedEnvNames(before) {
  return Object.keys({ ...before, ...process.env }).filter((name) => process.env[name] !== before[name]);
}

// Per name in force: its value before the first layer, and each layer's value
// oldest first, so a restore drops only its own layer in any order.
const stacks = new Map();

/**
 * Put `name` at the newest layer still in force, else its original value (an
 * absent one is deleted).
 * @param {string} name
 */
function show(name) {
  const { original, layers } = stacks.get(name);
  const value = layers.length ? layers[layers.length - 1].value : original;
  if (layers.length === 0) stacks.delete(name);
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

/**
 * Apply `vars` to `process.env` in place (`undefined` deletes the name, any
 * other value is assigned) as one layer per name, and answer the function that
 * removes those layers: each name then shows the newest layer still in force,
 * else its value from before the first one (an absent one is deleted again).
 *
 * @param {Object<string, string|undefined>|string[]} vars - The vars to set or
 *   clear, or a list of names to clear
 * @returns {function(): void} restore
 */
function applyEnv(vars) {
  const added = envPairs(vars).map(([name, value]) => {
    if (!stacks.has(name)) stacks.set(name, { original: process.env[name], layers: [] });
    const layer = { value };
    stacks.get(name).layers.push(layer);
    show(name);
    return [name, layer];
  });
  return () => {
    for (const [name, layer] of added) {
      const layers = stacks.get(name)?.layers;
      const at = layers ? layers.indexOf(layer) : -1;
      if (at === -1) continue;
      layers.splice(at, 1);
      show(name);
    }
  };
}

/**
 * Apply `vars` as `applyEnv` does, run `fn`, then restore them after a
 * returned promise settles, or a throw.
 *
 * @param {Object<string, string|undefined>|string[]} vars - The vars to set or
 *   clear, or a list of names to clear
 * @param {function} fn - The case body, sync or async
 * @returns {*} What `fn` returns; a promise when it returns one
 */
function withEnv(vars, fn) {
  return afterSettle(fn, applyEnv(vars));
}

module.exports = { ownEnv, applyEnv, withEnv, changedEnvNames };
