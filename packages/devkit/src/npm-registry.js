/**
 * npm-registry: where a package's document is, on the registry npm itself is set to,
 * and the setting of an npm that has none to reach.
 */

const DEFAULT_REGISTRY = 'https://registry.npmjs.org';

/** What an env holds where npm has no registry to reach: a port `fetch` itself refuses, so nothing is ever asked. */
const NO_REGISTRY = Object.freeze({ npm_config_registry: 'http://127.0.0.1:1/' });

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

module.exports = { packageUrl, NO_REGISTRY };
