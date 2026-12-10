/**
 * An app realm for the in-app suites: a fresh `vm` context holding only what a
 * page or a worker has beyond the language (timers, AbortController, console),
 * so the payload runs with no `require`, `module` or `process` in reach.
 */

const vm = require('node:vm');
const { appPayload } = require('../../src/test/in-app.js');

/**
 * Evaluate the payload for one `inApp` fn in a fresh realm and run it.
 * @param {{source: string, handed?: object, emit: (line: string) => void}} run
 * @returns {Promise<void>} Settles as the app's run does.
 */
async function runInRealm({ source, handed = {}, emit }) {
  const context = vm.createContext({
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, AbortController, AbortSignal, EventTarget, Event, performance, console,
  });
  const start = vm.runInContext(appPayload(source), context, { filename: 'in-app-payload.js' });
  await start(handed, emit);
}

module.exports = { runInRealm };
