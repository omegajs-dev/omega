/**
 * WHICH web target a CMS request writes into: one backend serves EVERY website the
 * brand runs, so the request's `target` names one, and this turns it into the folder
 * through @omega.js/config's `targetPath`. No route composes `targets/` by hand.
 *
 * With exactly ONE web target the name is optional and defaults to it; with several
 * it is REQUIRED, and a missing or unknown name fails with the declared list. The two
 * doors every CMS route opens the brand's repo through live here too.
 */
const { Octokit } = require('@octokit/rest');
const { targetsOfType, targetPath, sourceRepo, repoMissing } = require('@omega.js/config');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const env = require('../libraries/env.js');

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
 * @throws {Error} A `code: 400` error for an empty path, one holding `..` or `//`, or one that starts with `/`.
 */
function sitePath(target, path) {
  if (!path || path.startsWith('/') || path.includes('..') || path.includes('//')) {
    throw errorWithCode(`Invalid path: it must stay inside ${target.path}`, 400);
  }

  return `${target.path}/${path}`;
}

/**
 * The public read's door to the brand's repo: the SOURCE repo, the web target inside it
 * the request addresses, and the client. A refusal is thrown with the `code` the pipeline
 * answers, before `data` is touched.
 *
 * @param {object} config - The composed omega config (omega.config).
 * @param {object} data - The request's data. Its `target`, `githubUser` and `githubRepo` are set here.
 * @returns {{ octokit: object, source: { owner: string, name: string, slug: string }, target: { name: string, path: string } }}
 * @throws {Error} A `code: 500` error with no token or no repo, or a `code: 400` error from `resolveWebTarget`.
 */
function cmsContext(config, data) {
  if (!env.has('GH_TOKEN')) {
    throw errorWithCode('GitHub API key not configured.', 500);
  }

  const source = sourceRepo(config);

  if (!source) {
    throw errorWithCode(`GitHub repo not configured. ${repoMissing('source')}`, 500);
  }

  const target = resolveWebTarget(config, data.target);

  // Always the brand's own repo: a caller's value would let a blogger-role user
  // point the shared GH_TOKEN at any repo it can write
  data.target = target.name;
  data.githubUser = source.owner;
  data.githubRepo = source.name;

  return { octokit: new Octokit({ auth: env.get('GH_TOKEN') }), source, target };
}

/**
 * The door of every CMS route but the public read, whether it writes or lists: the caller
 * first, then `cmsContext`.
 *
 * @param {object} config - The composed omega config (omega.config).
 * @param {object} request - `{ user, data }`, as the route received them.
 * @returns {{ octokit: object, source: object, target: object }} What `cmsContext` answers.
 * @throws {Error} A `code: 401` error for a signed-out caller, a `code: 403` one for a caller who is neither admin nor blogger, or what `cmsContext` throws.
 */
function cmsWriteContext(config, { user, data }) {
  if (!user.authenticated) {
    throw errorWithCode('Authentication required', 401);
  }

  if (!user.roles.admin && !user.roles.blogger) {
    throw errorWithCode('Admin required.', 403);
  }

  return cmsContext(config, data);
}

module.exports = { resolveWebTarget, sitePath, cmsContext, cmsWriteContext };
