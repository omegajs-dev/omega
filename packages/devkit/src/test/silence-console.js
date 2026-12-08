/**
 * silenceConsole(t): drop what a case's code prints for the rest of the case.
 * `log`, `info`, `warn` and `error` each become a no-op on `t.mock`, so each is
 * put back when the case ends and its calls stay readable as `console.log.mock`.
 */

const { consoleListeners } = require('./console-mock.js');

const METHODS = ['log', 'info', 'warn', 'error'];

/**
 * Silence the console for the case <t> runs; a second call for it does nothing.
 * @param {import('node:test').TestContext} t - The case's context
 */
function silenceConsole(t) {
  for (const method of METHODS) consoleListeners(t, method);
}

module.exports = { silenceConsole };
