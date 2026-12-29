/**
 * WHICH web target a CMS request writes into: one backend serves EVERY website the
 * brand runs, so the request's `target` names one, and this turns it into the folder
 * through @omega.js/config's `targetPath`. No route composes `targets/` by hand.
 *
 * With exactly ONE web target the name is optional and defaults to it; with several
 * it is REQUIRED, and a missing or unknown name fails with the declared list. The two
 * doors every CMS route opens a website through live here too.
 */
const { targetsOfType, targetPath } = require('@omega.js/config');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { siteFiles } = require('./site-files/index.js');

/**
 * The web target a CMS request addresses, as a name and its folder.
 *
 * @param {object} config - The composed omega config (omega.config).
 * @param {string} [requested] - The request's `target` parameter.
 * @returns {{ name: string, path: string }} The target name and its brand-relative folder (`targets/<name>`).
 * @throws {Error} A `code: 400` error when the brand declares no web target, when several are declared and none was named, or when the named target is not one of them.
 */
function resolveWebTarget(config, requested) {
  const names = targetsOfType(config, 'web').map((entry) => entry.name);

  if (!names.length) {
    throw errorWithCode('This brand declares no web target: content has nowhere to land (declare one under `targets` in config/omega.json5).', 400);
  }

  const name = typeof requested === 'string' ? requested.trim() : '';

  if (!name) {
    if (names.length > 1) {
      throw errorWithCode(`Missing required parameter: target (this brand runs ${names.length} web targets: [${names.join(', ')}])`, 400);
    }

    return { name: names[0], path: targetPath(config, names[0]) };
  }

  if (!names.includes(name)) {
    throw errorWithCode(`Unknown target "${name}": this brand's web targets are [${names.join(', ')}]`, 400);
  }

  return { name, path: targetPath(config, name) };
}

/**
 * A file of a website, from the root of the repo. The one check that a request stays
 * inside the website it names: its other targets lie beside it.
 *
 * @param {{ path: string }} target - The web target, as resolveWebTarget() answers it.
 * @param {string} path - The file's path from the website's folder, e.g. `src/_data/authors.json`.
 * @returns {string} e.g. `targets/web/src/_data/authors.json`.
 * @throws {Error} A `code: 400` error for an empty path, one holding `..`, `//` or a part that is `.`, or one that starts with `/`.
 */
function sitePath(target, path) {
  if (!path || path.startsWith('/') || path.includes('..') || path.includes('//') || path.split('/').includes('.')) {
    throw errorWithCode(`Invalid path: it must stay inside ${target.path}`, 400);
  }

  return `${target.path}/${path}`;
}

/**
 * The public read's door to a website: the web target the request addresses, and its files,
 * the brand's repo on a deployed backend and this computer's on every other. A refusal is
 * thrown with the `code` the pipeline answers, before `data` is touched.
 *
 * @param {object} ctx - The request's context.
 * @param {object} data - The request's data. Its `target` is set here, and on a deployed backend its `githubUser` and `githubRepo`.
 * @returns {{ files: object, target: { name: string, path: string } }} `files` as helpers/site-files/index.js describes it.
 * @throws {Error} A `code: 400` error from `resolveWebTarget`, or a `code: 500` one when the files' place is not set up.
 */
function cmsContext(ctx, data) {
  const target = resolveWebTarget(ctx.omega.config, data.target);
  const files = siteFiles(ctx, { target, data });

  data.target = target.name;

  return { files, target };
}

/**
 * The door of every CMS route but the public read, whether it writes or lists: the caller
 * first, then `cmsContext`.
 *
 * @param {object} ctx - The request's context.
 * @param {object} request - `{ user, data }`, as the route received them.
 * @returns {{ files: object, target: object }} What `cmsContext` answers.
 * @throws {Error} A `code: 401` error for a signed-out caller, a `code: 403` one for a caller who is neither admin nor blogger, or what `cmsContext` throws.
 */
function cmsWriteContext(ctx, { user, data }) {
  if (!user.authenticated) {
    throw errorWithCode('Authentication required', 401);
  }

  if (!user.roles.admin && !user.roles.blogger) {
    throw errorWithCode('Admin required.', 403);
  }

  return cmsContext(ctx, data);
}

module.exports = { resolveWebTarget, sitePath, cmsContext, cmsWriteContext };
