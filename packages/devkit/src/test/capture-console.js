/**
 * captureConsole(t, methods, options): keep what a case's code prints for the
 * rest of the case. Each named console method is mocked on `t.mock`, so it
 * prints nothing and is put back when the case ends.
 */

const { consoleListeners } = require('./console-mock.js');

/**
 * Capture the named console methods for the case <t> runs.
 * @param {import('node:test').TestContext} t - The case's context
 * @param {string[]} [methods] - The console methods to capture
 * @param {{raw?: boolean}} [options] - `raw` keeps each call's own arguments, by method
 * @returns {string[]|Object<string, Array<Array>>} One line per call, its arguments as strings
 *   joined by a space, in call order; with `raw`, each method's calls in order, each its arguments as passed
 */
function captureConsole(t, methods = ['log'], { raw = false } = {}) {
  if (raw) {
    const calls = Object.fromEntries(methods.map((method) => [method, []]));
    for (const method of methods) {
      consoleListeners(t, method).push((args) => calls[method].push(args));
    }
    return calls;
  }

  const lines = [];
  for (const method of methods) {
    consoleListeners(t, method).push((args) => lines.push(args.map(String).join(' ')));
  }
  return lines;
}

module.exports = { captureConsole };
