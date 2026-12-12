/**
 * Seat a stand-in in Node's require cache as one module, so the next require of
 * it from any file gets the stand-in, and answer the undo. For a suite that runs
 * a verb whole and must stop it at one boundary (a network step, a scaffold).
 */
const path = require('node:path');
const Module = require('node:module');

/**
 * @param {string} file - The module's absolute path; a relative one would resolve from this file, so it is refused.
 * @param {*} exports - What a require of it answers until the undo.
 * @returns {Function} The undo: the module cached before comes back, else the entry goes.
 */
function stubModule(file, exports) {
  if (!path.isAbsolute(file)) {
    throw new Error(`stubModule takes an absolute path, not "${file}": require.resolve it from the calling file`);
  }
  const resolved = require.resolve(file);
  const previous = require.cache[resolved];
  const stub = new Module(resolved);

  stub.filename = resolved;
  stub.loaded = true;
  stub.exports = exports;
  require.cache[resolved] = stub;

  return () => {
    if (previous) require.cache[resolved] = previous;
    else delete require.cache[resolved];
  };
}

module.exports = { stubModule };
