/**
 * The address of a template. `pageUrlFromPath` is a page's whose frontmatter names no
 * permalink: the file path under `pages/` IS the URL, the ONE derivation the engine and the
 * consumer scan (consumer-scan.js `permalinkOf`) share, so a permalink-less page suppresses
 * a default page and collides exactly like one that spells its permalink.
 * `jekyllPermalink` is every template's, pages and collection documents alike.
 */

/**
 * Derive a page's URL from its input path: the path under `pages/` without its
 * extension, an `index` file collapsing to its folder, with a leading slash
 * and no trailing slash (`pages/guides/intro.md` → `/guides/intro`,
 * `pages/index.md` → `/`).
 * @param {string} inputPath - the page's path; the first `pages/` segment anchors it
 * @returns {string|null} the URL, or null for a file not under `pages/`
 */
function pageUrlFromPath(inputPath) {
  const match = inputPath.replace(/\\/g, '/').match(/(?:^|\/)pages\/(.+)$/);
  if (!match) return null;

  const rel = match[1].replace(/\.[^./]+$/, '').replace(/(?:^|\/)index$/, '');
  return `/${rel}`;
}

/**
 * The permalink every template computes: the ONE Jekyll-convention rule, so a gated
 * virtual template (engine.js `renderGate`) resolves its URL exactly like an ungated one,
 * and the local posts (local-content.js) ask it who else has an address.
 * @param {object} data - the template's data cascade, of which `page`, `permalink` and `pagination` are read
 * @param {object[]} collections - the declared collections: `{ dir: '_<name>', base }`, where a document under `dir` publishes at `<base>/<slug>`
 * @returns {string|object|undefined} the permalink Eleventy writes to
 */
function jekyllPermalink(data, collections) {
  const inputPath = data.page.inputPath;
  let permalink = data.permalink;
  // Collection URLs mirror Jekyll's defaults (fileSlug strips the dated-filename part),
  // but an EXPLICIT permalink in the doc's frontmatter wins. '' counts as absent:
  // Eleventy's computed dependency pass probes with an empty-string proxy, and that
  // probe value persists into the data.
  if (permalink === undefined || permalink === '') {
    const collection = collections.find((entry) => inputPath.includes(`/${entry.dir}/`));
    // Any other page under pages/ serves at its file path; a paginated one's
    // later pages follow it as `<path>/<number>` (page 2 onward).
    const pageUrl = pageUrlFromPath(inputPath);
    const pageNumber = data.pagination ? data.pagination.pageNumber : 0;
    if (collection) permalink = `${collection.base}/${data.page.fileSlug}`;
    else if (pageUrl) permalink = pageNumber > 0 ? `${pageUrl.replace(/\/$/, '')}/${pageNumber + 1}` : pageUrl;
  }
  // Jekyll flat URLs: `/about` writes `about.html`, NOT `about/index.html`. A whitelist of
  // real output extensions, NOT path.extname: dotted slugs (`/updates/v1.0.0`) must still
  // get their .html. Liquid-carrying permalinks (pagination/taxonomy) can't be shape-tested
  // as raw strings, so they spell their full shape and pass through untouched.
  const KNOWN_EXT = /\.(html|xml|txt|json|js|css|webmanifest|svg|ics|pdf)$/i;
  if (typeof permalink === 'string' && !/[{}]/.test(permalink)
      && !KNOWN_EXT.test(permalink) && !permalink.endsWith('/')) {
    return `${permalink}.html`;
  }
  return permalink;
}

module.exports = { pageUrlFromPath, jekyllPermalink };
