/**
 * The browser half of base-path support: a same-site URL the runtime builds goes
 * under the path the site is mounted at. The value is a BUILD fact, stamped on
 * `<html data-omega-path-prefix>` by the pass that mounts every href and src. A
 * site at the domain root ships no stamp, hence the `/` fallback.
 *
 * Page IDENTITY stays unprefixed: route comparisons (/signin, /pricing) are
 * written against `data-page-path`, the site-relative route.
 */

/**
 * The base path this page is mounted under.
 * @returns {string} '/workkit'-shaped (no trailing slash), or '/' at the domain root
 */
export function pathPrefix() {
  // Every absence means the same thing — a site at the domain root: no stamp,
  // no document (a worker scope), or a surface whose DOM has no <html> yet.
  const stamped = typeof document === 'undefined'
    ? ''
    : document.documentElement?.dataset?.omegaPathPrefix;

  return stamped || '/';
}

/**
 * Mount a root-relative site path under the base path. Anything else — an
 * absolute or protocol-relative URL, a bare-relative path, an anchor — already
 * resolves correctly and passes through.
 * @param {string} path - e.g. '/assets/icons/solid/star.svg'
 * @returns {string}
 */
export function siteUrl(path) {
  const prefix = pathPrefix();
  if (prefix === '/' || typeof path !== 'string') return path;
  if (!path.startsWith('/') || path.startsWith('//')) return path;

  return `${prefix}${path}`;
}
