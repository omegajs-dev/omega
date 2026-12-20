/**
 * Consumer-project resolution for CLI commands: the standard directory
 * layout of an @omega.js/web consumer, the brand and company folders above
 * it, and the omega.json5 → site-data pipeline (loadConfig + toSiteGlobal).
 *
 * Consumer layout (scaffolded by every verb's ensureTarget):
 *   src/            - content (pages, _posts, _layouts, ...) — the Eleventy input
 *   src/assets/     - the consumer's asset layer (js/pages, css/pages, images)
 *   dist/           - build output (gitignored)
 *   .omega/         - build machinery (asset manifest, caches; gitignored)
 *   config/omega.json5
 */
const path = require('node:path');
const { loadConfig, findBrandRoot, resolveCompanyRoot, toSiteGlobal, formatErrors } = require('@omega.js/config');

/**
 * The standard consumer directories, rooted at `cwd`.
 * @param {string} [cwd] - consumer project root (default process.cwd())
 * @returns {object}
 */
function consumerPaths(cwd) {
  const root = cwd || process.cwd();
  return {
    root,
    src: path.join(root, 'src'),
    assets: path.join(root, 'src', 'assets'),
    out: path.join(root, 'dist'),
    omega: path.join(root, '.omega'),
    manifest: path.join(root, '.omega', 'asset-manifest.json'),
  };
}

/**
 * Load and validate the consumer's omega.json5 for the `web` target and
 * shape it as the Jekyll-style site.* global.
 * @param {string} root - consumer project root
 * @param {object} [options]
 * @param {string} [options.environment] - which `omega.<environment>.json5`
 *   overlay composes. A PRODUCTION lane must name it: the machine itself answers
 *   `development`, and that override must never reach a published site.
 * @param {object} [options.env] - the environment the config loads under (default: process.env)
 * @returns {object} the site data object, carrying `target` = `{ name, type }` for THIS target
 */
function loadSiteData(root, { environment, env } = {}) {
  const { config, errors, name } = loadConfig(root, 'web', { environment, env });

  if (errors && errors.length) {
    throw new Error(`config/omega.json5 is invalid:\n${formatErrors(errors)}`);
  }

  const site = toSiteGlobal(config);

  // WHICH target this build IS, by its folder name: a brand can run several
  // websites, so a page cannot assume `web`. Not `site.targets`, the MAP of every
  // target the brand declares.
  site.target = { name: name, type: 'web' };

  return site;
}

/**
 * The shared levels above a target: the brand root, and its company's tree. Each verb
 * works them out once and hands them down, since finding the company loads its config.
 * @param {string} root - consumer project root
 * @param {object} [options]
 * @param {object} [options.env] - the env object that names the machine home (default: process.env)
 * @returns {{ brandRoot: string|null, companyRoot: string|null }} both null for a framework used alone
 */
function brandLevels(root, { env } = {}) {
  const brandRoot = findBrandRoot(root);
  return { brandRoot, companyRoot: resolveCompanyRoot(brandRoot, { env }) };
}

module.exports = { consumerPaths, loadSiteData, brandLevels };
