/**
 * silentWatch(t): for one case, a system that tells its watches nothing by itself, as a busy
 * machine does with some saves and none does on demand. `fs.watch` answers watches that stay
 * silent until the case names a file, so a word can be late, doubled or never come. The files
 * are real. `silentSystem()` is the stand-in alone, which `silent-watch-preload.js` gives a
 * child program.
 */

const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { isInside, realPath } = require('../typed-path.js');

/**
 * A system of its own: the `fs.watch` to put in place of Node's, and what its watches hear.
 * @returns {{watch: function, tell: function(string, string=): void, breakOff: function(): void}}
 */
function silentSystem() {
  // Each open watch: the folder or file it was opened on, and whether it hears the folders below
  const open = new Map();

  /** Called as `fs.watch(target, [options], [listener])` is. A target that is not there throws, as Node's does. */
  function watch(target, ...rest) {
    const [options, listener] = typeof rest[0] === 'function' ? [{}, rest[0]] : rest;
    const watcher = new EventEmitter();
    if (listener) watcher.on('change', listener);
    watcher.ref = () => watcher;
    watcher.unref = () => watcher;
    watcher.close = () => {
      if (open.delete(watcher)) process.nextTick(() => watcher.emit('close'));
    };
    open.set(watcher, { root: fs.realpathSync.native(target), recursive: Boolean(options?.recursive) });
    return watcher;
  }

  /** Tell each watch that covers `file` of it, once, as the system would now. The file itself may be gone. */
  function tell(file, event = 'change') {
    const at = path.join(realPath(path.dirname(file)), path.basename(file));
    for (const [watcher, { root, recursive }] of [...open]) {
      const name = path.relative(root, at) || path.basename(at);
      if (isInside(root, at) && (recursive || !name.includes(path.sep))) watcher.emit('change', event, name);
    }
  }

  /** Every open watch ends with an error, as one the system takes away does. */
  function breakOff() {
    for (const watcher of [...open.keys()]) {
      open.delete(watcher);
      watcher.emit('error', new Error('the system ended this watch'));
    }
  }

  return { watch, tell, breakOff };
}

// Node restores a method mocked twice in one case to its first mock, so a case has one system.
const systems = new WeakMap();

/**
 * Put a silent system in place for the rest of the case <t> runs. Every call of one case answers the same one.
 * @param {import('node:test').TestContext} t - The case's context
 * @returns {{tell: function(string, string=): void, breakOff: function(): void}} `tell(file, event)` hands
 *   the watches one word about a file (`change` unless given), `breakOff()` ends them all with an error
 */
function silentWatch(t) {
  if (!systems.has(t)) {
    const { watch, tell, breakOff } = silentSystem();
    t.mock.method(fs, 'watch', watch);
    systems.set(t, { tell, breakOff });
  }
  return systems.get(t);
}

module.exports = { silentWatch, silentSystem };
