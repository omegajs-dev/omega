/**
 * Which page routes the translation pass sends to a provider: the config list
 * `translation.include`, read like a .gitignore. The LAST pattern matching a route
 * decides it, `!` negates, and a route no pattern matches is not translated. A
 * brand list REPLACES the default outright.
 *
 * A page overrides the list with `translation.include: true`/`false`, which the
 * build stamps on `<html>`: the pass runs over dist/, with no frontmatter in reach.
 * The framework's OWN default pages are excluded by ./default-routes.js, and no
 * list or stamp can put one back in front of a provider.
 */
const { minimatch } = require('minimatch');
const { TRANSLATION_INCLUDE_DEFAULT } = require('@omega.js/config/schema');
const { readHtmlStamp } = require('../html-stamp.js');

// The stamp the root layout writes when a page declares `translation.include`.
// Quoting is optional: production HTML goes through the minifier on its way to
// dist, and a stamp read is not the place to find out it dropped the quotes,
// so the read goes through the ONE tolerant reader (src/html-stamp.js).
const TRANSLATE_STAMP = 'data-omega-translate';

/**
 * A route as the list matches it: no leading or trailing slash, so `/docs/`,
 * `docs` and `/docs` are one route. Same normalization the exclusion sets have
 * always used.
 * @param {string} value
 * @returns {string}
 */
function normalizeRoute(value) {
  return String(value == null ? '' : value).replace(/^\/+|\/+$/g, '');
}

/**
 * Does one pattern match this route? A folder pattern covers the folder
 * ITSELF as well as its contents (`blog/**` matches `blog`, `blog/post-1` and
 * `blog/page/2`), which is the subtree semantics every exclusion set in the
 * pass already has: minimatch alone would leave the listing page translated
 * while skipping every post under it.
 * @param {string} route - normalized route
 * @param {string} pattern - normalized pattern, `!` already stripped
 * @returns {boolean}
 */
function matches(route, pattern) {
  if (minimatch(route, pattern)) return true;

  return pattern.endsWith('/**') && minimatch(route, pattern.slice(0, -3));
}

/**
 * Is this route translated, given an include list? The LAST pattern that
 * matches decides; no match at all means no.
 * @param {string} route - a built page's route ('' is the home page)
 * @param {string[]} patterns - the `translation.include` list
 * @returns {boolean}
 */
function routeIncluded(route, patterns) {
  const normalized = normalizeRoute(route);
  let included = false;

  for (const entry of patterns || []) {
    const negated = String(entry).startsWith('!');
    const pattern = normalizeRoute(negated ? String(entry).slice(1) : entry);

    if (matches(normalized, pattern)) included = !negated;
  }

  return included;
}

/**
 * The include list a resolved config carries. A load through @omega.js/config
 * always resolves the schema default into it; a caller that hand-built a
 * config (a test, a fixture) gets the same framework answer here rather than a
 * silently empty list, which would translate nothing.
 * @param {object} config - resolved config
 * @returns {string[]}
 */
function includePatterns(config) {
  const include = config && config.translation && config.translation.include;

  return Array.isArray(include) ? include : TRANSLATION_INCLUDE_DEFAULT;
}

/**
 * A page's own answer, off the `<html>` stamp: true (translate me), false
 * (do not), or null when the page said nothing and the list decides.
 * @param {string} html - a built page
 * @returns {boolean|null}
 */
function readTranslateStamp(html) {
  const value = readHtmlStamp(html, TRANSLATE_STAMP);
  if (value === null) return null;

  return value === 'true' ? true : (value === 'false' ? false : null);
}

module.exports = { routeIncluded, includePatterns, readTranslateStamp, normalizeRoute };
