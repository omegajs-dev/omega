/**
 * The one consumer file loader: every route, schema, event, cron job, auth hook,
 * payment transition, payment provider, settings `defaults.js` and consumer
 * connection provider is loaded through it.
 *
 * Each is an ES module with one default export, a function (a class is one) or,
 * for a connection provider, an object. Node's require() loads one natively, and
 * devkit's one read of a default export answers it; a CommonJS file is refused
 * by name, never read a second way.
 */
const { defaultExport } = require('@omega.js/devkit/run-consumer-hook');

/**
 * Load a consumer file and answer its default export.
 *
 * @param {string} filePath - Absolute path of the file
 * @param {'function'|'object'} [kind='function'] - What the default export must be
 * @returns {Function|object} The module's default export
 * @throws {Error} The require's own error when the file cannot load; the refusal
 *   naming the file when it is not an ES module whose default export is that kind
 */
function loadHandler(filePath, kind = 'function') {
  // A path known only at the call
  return defaultExport(filePath, require(filePath), kind);
}

module.exports = { loadHandler };
