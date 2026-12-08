/**
 * captureConsole(t, methods): keep what a case's code prints for the rest of
 * the case. Each named console method is mocked on `t.mock`, so it prints
 * nothing and is put back when the case ends.
 */

const { consoleListeners } = require('./console-mock.js');

/**
 * Capture the named console methods for the case <t> runs.
 * @param {import('node:test').TestContext} t - The case's context
 * @param {string[]} [methods] - The console methods to capture
 * @returns {string[]} One line per call, its arguments as strings joined by a space, in call order
 */
function captureConsole(t, methods = ['log']) {
  const lines = [];
  for (const method of methods) {
    consoleListeners(t, method).push((args) => lines.push(args.map(String).join(' ')));
  }
  return lines;
}

module.exports = { captureConsole };
