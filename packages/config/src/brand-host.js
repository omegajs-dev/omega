/**
 * The host a resolved config's BRAND lives on: one Firebase project, one
 * backend and one persona domain shared by every target the brand runs.
 *
 * Browser-safe and stdlib-only (the global `URL`), so a browser surface can
 * answer the same question from the same function the Node side runs.
 */

/**
 * The brand's address. `brand.url` answers first; the top-level `url` (the
 * target's own public url) is only the fallback for a config that carries no
 * brand.url at all, because reading them the other way round puts a non-main
 * target on a different host than the backend its brand shares.
 * @param {object} config - The resolved config object.
 * @returns {URL|null} Null when no URL is known.
 */
function resolvedBrandUrl(config) {
  const url = config?.brand?.url || config?.url;

  if (typeof url !== 'string' || !url) {
    return null;
  }

  try {
    const address = new URL(url.includes('://') ? url : `https://${url}`);
    // Chrome escapes a host it cannot read where Node throws, and no real host holds a `%`
    return address.hostname.includes('%') ? null : address;
  } catch (e) {
    return null;
  }
}

/**
 * The brand's host.
 * @param {object} config - The resolved config object.
 * @returns {string} The lowercase hostname, or '' when no URL is known.
 */
function resolvedBrandHost(config) {
  return resolvedBrandUrl(config)?.hostname.toLowerCase() || '';
}

/**
 * The path the brand's site stands under: `/acme-web` for a site on its GitHub Pages
 * address, `https://acme.github.io/acme-web`.
 * @param {object} config - The resolved config object.
 * @returns {string} The path with no slash at its end, '' at the root of the host or when no URL is known.
 */
function resolvedBrandPath(config) {
  return resolvedBrandUrl(config)?.pathname.replace(/\/+$/, '') || '';
}

module.exports = { resolvedBrandHost, resolvedBrandPath };
