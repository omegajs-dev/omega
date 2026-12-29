/**
 * The one door to a website's files, `files`: the brand's repo on GitHub on a deployed
 * backend (github.js), the website's folder on this computer on every other (local.js).
 * Both answer the same calls, and every path is one from the root of the repo.
 */
const githubFiles = require('./github.js');
const localFiles = require('./local.js');

/**
 * What both makers answer. `pick` is given `{ name, list, texts }`, a branch of the repo (each once) or this
 * computer, and answers the paths to take away, `[]` for none. All are asked before the first one is changed.
 * @typedef {object} SiteFiles
 * @property {true} [local] - Set when the files are this computer's.
 * @property {function} list - (folder, { nested }) => { files: [{ path, sha }], truncated }. `nested: false` leaves subfolders out.
 * @property {function} texts - (files, { topOnly }) => a Map of each text by its sha, '' for no text. `topOnly`: the front matter alone is read.
 * @property {function} read - (path) => { sha, size, bytes }, or null. No `size` is no file, no `bytes` one too big to read.
 * @property {function} write - ([{ path, bytes, sha }], message, { pick }) => what the route's answer carries of it. The main file is last, `sha` the one the caller read: another one there now is a 409. With no `bytes` the website has the file already, and a branch that lacks it gets that very one. `null` from `pick` leaves its place as it is.
 * @property {function} remove - ({ pick, message }) => whether something went. Here `pick` answers the file the request names first.
 * @property {function} publish - (data) => { deploy, deployDispatched }, the website's build started, or {} where a write needs none.
 */

/**
 * Open a website's files.
 *
 * @param {object} ctx - The request's context.
 * @param {{ target: { name: string, path: string }, data: object }} request - The web target, and the request's data.
 * @returns {SiteFiles} The door.
 * @throws {Error} A `code: 500` error when the place it opens is not set up.
 */
function siteFiles(ctx, request) {
  // Stricter than a testing check: a backend started by hand on a laptop holds the real token too
  return ctx.isProduction() ? githubFiles(ctx, request) : localFiles(ctx, request);
}

/**
 * `files.list()`, for a caller that a part of the list would mislead.
 *
 * @param {{ list: function }} files - `files`, or what `files.remove()` hands its `pick`.
 * @param {string} folder - The folder.
 * @param {object} [options] - As `files.list()` takes them.
 * @returns {Promise<Array<{ path: string, sha: string }>>} The files.
 * @throws {Error} When the list came cut short, or as `files.list()` throws.
 */
async function wholeFolder(files, folder, options) {
  const { files: found, truncated } = await files.list(folder, options);

  if (truncated) {
    throw new Error(`GitHub cut the list of ${folder} short`);
  }

  return found;
}

/**
 * The code a route answers a failure of `files` with. GitHub's own status is never the
 * answer's: a 404 there would read as something that is not there. A path the door refused
 * is the caller's fault and stays one, and so does a post somebody else changed or has.
 *
 * @param {Error} error - What a call of `files` threw.
 * @returns {number} 400, 409 or 500.
 */
function failureCode(error) {
  return [400, 409].includes(error.code) ? error.code : 500;
}

module.exports = { siteFiles, wholeFolder, failureCode };
