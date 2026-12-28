/**
 * Bundle-identifier policy: reverse-DNS ids derived from a web url.
 *   deriveBundleIdPrefix('https://itwcreativeworks.com')   → 'com.itwcreativeworks'
 *   deriveBundleIdPrefix('https://playground.omegajs.dev') → 'dev.omegajs.playground'
 *   composeBundleId('com.itwcreativeworks', 'daily-build')
 *     → 'com.itwcreativeworks.daily.build'
 *
 * Sanitization keeps ids legal on BOTH stores: Apple allows hyphens but
 * Android package segments don't, so domain labels drop non-alphanumerics
 * and brand-id hyphens become dots (each id word is its own segment).
 */

const { isPlainObject } = require('./merge.js');
const { getAtPath } = require('./paths.js');

/**
 * Reverse-DNS prefix from a company/brand url, or null when the url does
 * not parse. `www.` is dropped; every other hostname label survives (a
 * subdomain brand derives a subdomain-scoped prefix).
 *
 * @param {string} url - http(s) url (brand.url shape)
 * @returns {string|null}
 */
function deriveBundleIdPrefix(url) {
  let hostname;
  try {
    hostname = new URL(url).hostname;
  } catch {
    return null;
  }

  const labels = hostname
    .replace(/^www\./, '')
    .split('.')
    .map((label) => label.toLowerCase().replace(/[^a-z0-9]/g, ''))
    .filter(Boolean);

  return labels.length > 0 ? labels.reverse().join('.') : null;
}

/**
 * Full bundle identifier: prefix + the brand id with hyphens as dots.
 *
 * @param {string} prefix - reverse-DNS prefix (config or derived)
 * @param {string} brandId - brand.id ('daily-build')
 * @returns {string}
 */
function composeBundleId(prefix, brandId) {
  return `${prefix}.${String(brandId).toLowerCase().replace(/-+/g, '.')}`;
}

/**
 * The identifier the brand is registered under at Apple: the one its first desktop target
 * declares (`app.appId`), whatever that target is named, else the one made from the prefix.
 *
 * @param {object} config - the brand's whole config, with its `targets`
 * @returns {string|null} null with neither a declared id nor a prefix
 */
function brandBundleId(config) {
  const targets = getAtPath(config, 'targets');
  const desktop = Object.values(isPlainObject(targets) ? targets : {}).find((entry) => entry?.type === 'desktop');
  const declared = getAtPath(desktop, 'app.appId');
  if (declared) return declared;

  const prefix = getAtPath(config, 'certificates.providers.apple.bundleIdPrefix');
  const brandId = getAtPath(config, 'brand.id');

  return prefix && brandId ? composeBundleId(prefix, brandId) : null;
}

module.exports = { deriveBundleIdPrefix, composeBundleId, brandBundleId };
