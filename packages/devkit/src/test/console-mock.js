/**
 * The one mock per console method per case that `silenceConsole` and
 * `captureConsole` share: each method is mocked on `t.mock` once, and every
 * caller after that adds a listener to the same mock.
 */

// Node restores a method mocked twice in one case to its first mock, so a
// method already mocked for a case gets a listener, never a second mock.
const mocked = new WeakMap();

/**
 * The listeners of console.<method> for the case <t>, mocking it on first use.
 * @param {import('node:test').TestContext} t - The case's context
 * @param {string} method - A console method name, such as `log`
 * @returns {Array<function(Array): void>} Called with each call's arguments
 */
function consoleListeners(t, method) {
  if (!mocked.has(t)) mocked.set(t, new Map());
  const methods = mocked.get(t);
  if (!methods.has(method)) {
    const listeners = [];
    t.mock.method(console, method, (...args) => {
      for (const listen of listeners) listen(args);
    });
    methods.set(method, listeners);
  }
  return methods.get(method);
}

module.exports = { consoleListeners };
