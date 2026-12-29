/**
 * Content collections for the OMEGA engine, the blog taxonomy, and the
 * URL-sorted `allByUrl` view the meta-files iterate. Every content collection
 * is mirrored into the template-kit holder, so omega_* tags can read it
 * mid-render. A brand's OWN collections (`targets.web.collections`) ride the
 * same registration, plus a `<name>Categories` taxonomy that the synthesized
 * pages paginate (src/dynamic-pages.js).
 */

// Taxonomy slugs must match what templates' `omega_slugify` filter produces,
// so both come from the same template-kit implementation.
const { omegaSlugify: slugify } = require('@omega.js/template-kit/filters');
const { humanize } = require('@omega.js/client/modules/text-case.js');

// Deterministic post order shared by the posts collection AND taxonomy
// aggregation: date desc, slug asc tie-break — same-date posts must order
// identically across builds (proven engine-identical in the bake-off).
const byDateThenSlug = (a, b) => (b.date - a.date) || a.page.fileSlug.localeCompare(b.page.fileSlug);

// The URL sorts of the dateless collections. A brand's own collection uses
// the ascending one: an arbitrary document carries no reliable date (Eleventy
// falls back to the file's mtime, which differs per machine and per clone),
// so URL order is the only order that reproduces across builds.
const byUrlAsc = (a, b) => a.url.localeCompare(b.url);
const byUrlDesc = (a, b) => b.url.localeCompare(a.url);

// The framework's own collections: documents dir, URL base, list order. The
// engine's directory tagging and permalinks read this list, and a brand
// collection may not take one of these names (src/dynamic-pages.js).
const BUILT_IN_COLLECTIONS = [
  { name: 'posts', dir: '_posts', base: '/blog', order: byDateThenSlug },
  { name: 'alternatives', dir: '_alternatives', base: '/alternatives', order: byUrlAsc },
  { name: 'team', dir: '_team', base: '/team', order: byUrlAsc },
  { name: 'updates', dir: '_updates', base: '/updates', order: byUrlDesc },
];

/**
 * Every collection of a website: the framework's own, then the brand's.
 * @param {Array<object>} [dynamicCollections] - the brand's own collections (readCollections' output)
 * @returns {Array<object>}
 */
function everyCollection(dynamicCollections = []) {
  return [...BUILT_IN_COLLECTIONS, ...dynamicCollections];
}

/**
 * Register the OMEGA collections on an Eleventy config.
 * @param {object} eleventyConfig
 * @param {Map<string, object[]>} collectionsHolder - template-kit's collection view
 * @param {Array<object>} [dynamicCollections] - the brand's own collections (readCollections' output)
 */
function registerCollections(eleventyConfig, collectionsHolder, dynamicCollections) {
  // The id is the Jekyll-style doc path ('/blog/slug') that omega_member and
  // omega_post match on. `templateContent` must stay LAZY and non-enumerable:
  // the holder fills while collections compute, and any read of it then, even by
  // a walk copying the doc, throws Eleventy's premature-use error.
  const toDoc = (item) => {
    const doc = {
      id: String(item.url || '').replace(/\/+$/, '') || item.inputPath,
      url: item.url,
      date: item.date,
      data: item.data,
    };
    Object.defineProperty(doc, 'templateContent', {
      get: () => item.templateContent,
      enumerable: false,
      configurable: true,
    });
    return doc;
  };

  // One registration shape for every collection: the documents the directory
  // tagging marked, in the collection's own order, mirrored into the holder.
  const addContentCollection = ({ name, order }) => {
    eleventyConfig.addCollection(name, (api) => {
      const docs = api.getFilteredByTag(name).sort(order);
      collectionsHolder.set(name, docs.map(toDoc));
      return docs;
    });
  };

  for (const collection of BUILT_IN_COLLECTIONS) addContentCollection(collection);

  // The meta files (sitemap.xml, pages.json) iterate this URL-sorted copy,
  // because Eleventy's collections.all order varies from run to run. Byte-order
  // compare, not localeCompare, so it never drifts across machines/ICU builds.
  eleventyConfig.addCollection('allByUrl', (api) => {
    return api.getAll().sort((a, b) => {
      const au = a.url || '';
      const bu = b.url || '';
      return au < bu ? -1 : au > bu ? 1 : 0;
    });
  });

  eleventyConfig.addCollection('postCategories', (api) => aggregateTaxonomy(api, { tag: 'posts', field: 'post.categories', order: byDateThenSlug }));
  eleventyConfig.addCollection('postTags', (api) => aggregateTaxonomy(api, { tag: 'posts', field: 'post.tags', order: byDateThenSlug }));

  // The brand's own collections: the documents, plus the taxonomy the
  // synthesized category pages paginate over.
  for (const collection of dynamicCollections || []) {
    addContentCollection({ name: collection.name, order: byUrlAsc });
    eleventyConfig.addCollection(collection.taxonomy, (api) => aggregateTaxonomy(api, {
      tag: collection.name,
      field: collection.field,
      order: byUrlAsc,
    }));
  }
}

/**
 * Aggregate a collection's taxonomy from a dotted frontmatter field. Terms are
 * keyed by SLUG: real corpora mix spellings ("Marketing", "marketing"), and two
 * pages at one permalink fail the Eleventy build. The most frequent spelling
 * becomes the display name; a document never lands in one term twice.
 * @param {object} api - Eleventy collection API
 * @param {object} options
 * @param {string} options.tag - the collection tag to aggregate
 * @param {string} options.field - dotted frontmatter path (a list, or one value)
 * @param {function} options.order - the collection's document order
 * @returns {Array<{ name: string, slug: string, posts: object[] }>}
 */
function aggregateTaxonomy(api, { tag, field, order }) {
  const groups = new Map();
  const posts = api.getFilteredByTag(tag).sort(order);

  for (const item of posts) {
    // A field holding ONE value (e.g. `recipe.cuisine`) is that
    // document's single term — the list form is the blog's.
    const value = field.split('.').reduce((node, key) => (node == null ? node : node[key]), item.data);
    const names = Array.isArray(value) ? value : (typeof value === 'string' ? [value] : []);
    const seen = new Set();
    for (const name of names) {
      const slug = slugify(name);
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);
      if (!groups.has(slug)) groups.set(slug, { name, slug, posts: [], spellings: new Map() });
      const group = groups.get(slug);
      group.spellings.set(name, (group.spellings.get(name) || 0) + 1);
      group.posts.push(item);
    }
  }

  return [...groups.values()]
    .map(({ spellings, ...group }) => ({
      ...group,
      // The display name: `time-tracking-tools` reads "Time Tracking Tools" in
      // its page's title, h1 and description. The SLUG is untouched, so no URL
      // moves. A frontmatter list may hold a number, so the winner is stringified.
      name: humanize(String([...spellings.entries()].sort((a, b) => b[1] - a[1])[0][0])),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

module.exports = { registerCollections, everyCollection, BUILT_IN_COLLECTIONS };
