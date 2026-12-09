/**
 * Set or clear a few env vars and put each back after: `applyEnv` for a span
 * that is not one body (a before and its after), `withEnv` for one body. The
 * one way a test changes part of `process.env`.
 */

const { afterSettle } = require('./after-settle.js');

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
  const pairs = Array.isArray(vars) ? vars.map((name) => [name, undefined]) : Object.entries(vars);
  const added = pairs.map(([name, value]) => {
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

module.exports = { applyEnv, withEnv };
