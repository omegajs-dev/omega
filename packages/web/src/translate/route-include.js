/**
 * Which page routes the translation pass sends to a provider: `translation.include`,
 * `true`, `false` or a list read like a .gitignore. The LAST pattern matching a route
 * decides it, `!` negates, and a route no pattern matches is not translated. A
 * brand value REPLACES the default outright.
 *
 * A page overrides it with the same key in the same shapes, answered for the page's
 * own URL and stamped on `<html>`: the pass runs over dist/, with no frontmatter in
 * reach. The framework's OWN default pages are excluded by ./default-routes.js, and
 * no value or stamp can put one back in front of a provider.
 */
const { minimatch } = require('minimatch');
const { TRANSLATION_INCLUDE_DEFAULT } = require('@omega.js/config/schema');
const { isPlainObject } = require('@omega.js/config/merge');
const { readHtmlStamp } = require('../html-stamp.js');

// The ONE key a page may write under a bare `translation:`.
const PAGE_TRANSLATION_KEYS = new Set(['include']);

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
 * Is a value one of the shapes `translation.include` takes: true, false or a list of globs?
 * @param {*} include
 * @returns {boolean}
 */
function isInclude(include) {
  return typeof include === 'boolean' || (Array.isArray(include) && include.every((entry) => typeof entry === 'string'));
}

/**
 * Is this route translated, given `translation.include`? `true` is the list
 * `['**']` and `false` is `[]`. The LAST pattern that matches decides; no match
 * at all means no.
 * @param {string} route - a built page's route ('' is the home page)
 * @param {boolean|string[]} include - the `translation.include` value
 * @returns {boolean}
 */
function routeIncluded(route, include) {
  if (!isInclude(include)) {
    throw new Error(`[@omega.js/web:translate] translation.include is ${JSON.stringify(include)}: it takes true, false or a list of route globs`);
  }

  const normalized = normalizeRoute(route);
  const patterns = include === true ? ['**'] : (include === false ? [] : include);
  let included = false;

  for (const entry of patterns) {
    const negated = String(entry).startsWith('!');
    const pattern = normalizeRoute(negated ? String(entry).slice(1) : entry);

    if (matches(normalized, pattern)) included = !negated;
  }

  return included;
}

/**
 * The `translation.include` a resolved config carries. A load through @omega.js/config
 * always resolves the schema default into it; a caller that hand-built a config (a
 * test, a fixture) gets the same framework answer here rather than a silently
 * empty list, which would translate nothing. A null is no value, as at every level.
 * @param {object} config - resolved config
 * @returns {boolean|string[]}
 */
function configInclude(config) {
  const include = config && config.translation && config.translation.include;

  return include == null ? TRANSLATION_INCLUDE_DEFAULT : include;
}

/**
 * What is wrong with a page's bare `translation:` block, or null when nothing is. It
 * is a config SECTION name opened to page frontmatter for `include` alone, in the
 * config key's own shapes; anything else looks like the page's answer and reaches nothing.
 * @param {*} block - the page's own `translation` frontmatter (undefined when absent)
 * @returns {string|null}
 */
function pageTranslationError(block) {
  const rest = 'the rest of the section is omega.json5 config, overridden under a `config:` parent (docs/web/frontmatter.md).';
  const stray = isPlainObject(block) ? Object.keys(block).filter((key) => !PAGE_TRANSLATION_KEYS.has(key)) : [];

  if (stray.length) {
    return `bare \`translation:\` in page frontmatter carries ${stray.map((key) => `\`${key}\``).join(', ')}. `
      + `The only page-level translation key is \`include\`; ${rest}`;
  }

  if (block === undefined || (isPlainObject(block) && (block.include == null || isInclude(block.include)))) return null;

  return `bare \`translation:\` in page frontmatter is ${JSON.stringify(block)}, and the page-level shape is `
    + "`translation: { include: true | false | [route globs] }`, the same three shapes the site's `translation.include` "
    + `takes; ${rest}`;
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

module.exports = { routeIncluded, configInclude, pageTranslationError, readTranslateStamp, normalizeRoute };
