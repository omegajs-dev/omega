/**
 * npm-registry: minimal npm registry reads shared by every framework CLI, from
 * the registry npm itself is set to.
 *
 * Both readers treat network/registry failure as an expected external
 * condition and return null; callers decide their own fallback (skip the
 * check, assume up-to-date, warn). They never throw.
 */

const DEFAULT_REGISTRY = 'https://registry.npmjs.org';
const FETCH_TIMEOUT_MS = 30 * 1000;

/**
 * A package's document on the registry npm is set to. npm takes the setting from
 * either spelling of the variable, and hands one in an `.npmrc` down under the
 * lowercase name to everything it starts, `npx omega` included.
 *
 * @param {string} packageName - npm package name (scoped names supported)
 * @param {object} [options]
 * @param {object} [options.env] - the environment npm's setting is read from (default: process.env)
 * @returns {string} the document's URL, no trailing slash
 */
function packageUrl(packageName, { env = process.env } = {}) {
  const registry = (env.npm_config_registry || env.NPM_CONFIG_REGISTRY || DEFAULT_REGISTRY).replace(/\/$/, '');
  // Scoped names encode the slash but keep the leading @ (registry convention)
  return `${registry}/${encodeURIComponent(packageName).replace(/^%40/, '@')}`;
}

/**
 * Fetch a package's latest-version manifest (the `<registry>/<name>/latest`
 * document: version, dependencies, peerDependencies, …).
 *
 * @param {string} packageName - npm package name (scoped names supported)
 * @param {object} [options] - same options as packageUrl
 * @returns {Promise<object|null>} manifest object, or null on any failure
 */
async function getPackageManifest(packageName, options) {
  try {
    const response = await fetch(`${packageUrl(packageName, options)}/latest`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    return await response.json();
  } catch (e) {
    return null;
  }
}

/**
 * Fetch a package's latest published version.
 *
 * @param {string} packageName - npm package name
 * @param {object} [options] - same options as packageUrl
 * @returns {Promise<string|null>} version string, or null on any failure
 */
async function getLatestVersion(packageName, options) {
  const manifest = await getPackageManifest(packageName, options);
  return (manifest && manifest.version) || null;
}

module.exports = { packageUrl, getPackageManifest, getLatestVersion };
