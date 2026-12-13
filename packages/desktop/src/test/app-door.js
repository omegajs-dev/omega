/**
 * The door a `main` suite file loads inside the harness app, where the whole
 * file runs: `harness/main-entry.js` sets `IN_APP_GLOBAL` to `{ call, start(fn), scratchRoot }`
 * and answers `appDoorSource` for the Node door before it loads the file, and this
 * door's `inApp` hands call number `call` its `fn`, the real one, so code outside
 * `fn` is reachable inside it. `describe` runs its body exactly where Node does,
 * and `fixtureOnly()` reads the same run facts, so the calls number alike in both;
 * `scratchDir()` answers a folder of the call's own; every other word of the Node
 * door is a no-op here, its forms (`test.skip`) too. It loads nothing of the kit,
 * whose cases only Node registers.
 */

const fs = require('fs');
const path = require('path');
const { fixtureOnly } = require('./fixture-only.js');

// The global main-entry.js sets for the file it loads.
const IN_APP_GLOBAL = '__omegaTestInApp';

// What every Node-only word of the door is in the app, and each of its forms (`test.only`, `it.skip`).
// No `then` and no symbol: a word is never mistaken for a promise.
const noop = new Proxy(() => {}, {
  get: (own, name) => (typeof name === 'string' && name !== 'then' ? noop : undefined),
});

/**
 * Node's `describe` in the app: its body runs unless its `skip` option is truthy,
 * as Node runs it; `only` and `todo` run it too.
 * @param {...*} args - `[name][, options][, fn]`, as Node takes them.
 * @returns {void}
 */
function describe(...args) {
  const options = args.find((arg) => arg !== null && typeof arg === 'object') || {};
  const body = args.findLast((arg) => typeof arg === 'function');
  if (body && !options.skip) body();
}
describe.only = describe;
describe.todo = describe;
describe.skip = () => {};

/**
 * The app door over the global main-entry.js set.
 * @returns {object} The door's exports.
 */
function appDoor() {
  const target = global[IN_APP_GLOBAL];
  let calls = 0;

  function inApp(layer, ...rest) {
    const call = calls;
    calls += 1;
    if (call !== target.call) return;
    if (layer !== 'main') {
      throw new Error(`inApp call ${call} of this file is for the ${layer} layer, and the harness app runs main`);
    }
    target.start(rest.length === 1 ? rest[0] : rest[1]);
  }

  /**
   * A new empty folder of this call's own, inside the folder its runner removes when the call ends.
   * @returns {string} The folder's path.
   */
  function scratchDir() {
    return fs.mkdtempSync(path.join(target.scratchRoot, 'scratch-'));
  }

  const door = {
    inApp, describe, fixtureOnly, scratchDir, steps: () => (run) => run,
  };
  // No `then` and no symbol: the door is never mistaken for a promise or a module namespace.
  const word = (name) => typeof name === 'string' && name !== 'then';
  return new Proxy(door, { get: (own, name) => (name in own ? own[name] : word(name) ? noop : undefined) });
}

/**
 * The ES source that stands in for the Node door (index.mjs, beside this file)
 * inside the harness app: the app door's words under the same names, so a suite
 * takes them by `import` or `require()` as it does in Node, and `scratchDir`,
 * which only the app has.
 * @param {Array<string>} words - Every name the Node door exports.
 * @returns {string} The module's source.
 */
function appDoorSource(words) {
  return `import { appDoor } from './app-door.js';\nexport const { scratchDir, ${words.join(', ')} } = appDoor();\n`;
}

module.exports = { IN_APP_GLOBAL, appDoor, appDoorSource };
