/**
 * Run a case with a few env vars set or cleared, then put each back: the one
 * way a test changes part of `process.env` for one body.
 */

/**
 * Apply `vars` to `process.env` in place (`undefined` deletes the name, any
 * other value is assigned), run `fn`, then put each named var back as it was
 * (an absent one is deleted again), after a returned promise settles.
 *
 * @param {Object<string, string|undefined>} vars - The vars to set or clear
 * @param {function} fn - The case body, sync or async
 * @returns {*} What `fn` returns; a promise when it returns one
 */
function withEnv(vars, fn) {
  const saved = Object.keys(vars).map((name) => [name, process.env[name]]);
  const apply = (pairs) => {
    for (const [name, value] of pairs) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  const restore = () => apply(saved);

  apply(Object.entries(vars));
  let result;
  try {
    result = fn();
  } catch (error) {
    restore();
    throw error;
  }
  if (result && typeof result.then === 'function') {
    return Promise.resolve(result).finally(restore);
  }
  restore();
  return result;
}

module.exports = { withEnv };
