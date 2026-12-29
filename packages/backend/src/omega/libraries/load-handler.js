/**
 * The one consumer file loader: every route, schema, event, cron job, background job,
 * auth hook, payment transition, payment provider, settings `defaults.js` and
 * consumer connection provider is loaded through it.
 *
 * Each is an ES module with one default export, a function (a class is one) or,
 * for a connection provider, an object. Node's require() loads one natively, and
 * devkit's one read of a default export answers it; a CommonJS file is refused
 * by name, never read a second way. A route and a background job may say more of
 * themselves beside it.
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

/**
 * Load a route file: its handler, and what it says of itself beside it.
 *
 * `export const privateBody = true` says that its body is somebody else's words about a
 * person (a service's event, a mail), so the pipeline's lines print its field names alone.
 *
 * @param {string} filePath - Absolute path of the file
 * @returns {{ handler: Function, privateBody: boolean }}
 * @throws {Error} As loadHandler()
 */
function loadRoute(filePath) {
  return { handler: loadHandler(filePath), privateBody: Boolean(require(filePath).privateBody) };
}

/**
 * Load a background job's file: its work, and what may stand beside it.
 *
 * `export const failed` writes on a record of the brand's own that the job has failed, and
 * `export const fromPage = { feature, amount, visitors }` lets a page start it.
 *
 * @param {string} filePath - Absolute path of the file
 * @returns {{ handler: Function, failed?: Function, fromPage?: object }}
 * @throws {Error} As loadHandler(), and when visitors may start it and nothing is counted
 */
function loadJob(filePath) {
  const handler = loadHandler(filePath);
  const { failed, fromPage } = require(filePath);

  if (fromPage?.visitors && !fromPage.feature) {
    throw new Error(`${filePath}: fromPage with visitors needs a feature, since nothing else limits them`);
  }

  return { handler, failed, fromPage };
}

module.exports = { loadHandler, loadRoute, loadJob };
