/**
 * The collections half of the render gate: `eleventyExcludeFromCollections`
 * keeps a SHUT default page out of every collection, so no listing, sitemap or
 * feed sees a page that writes no file. Eleventy reads the key off RAW
 * frontmatter when it expands pagination, so a PAGINATED template must carry it
 * literally.
 *
 * ONE family is exempt: a canonical LISTING (`/blog`, `/docs`), whose page 1
 * belongs in sitemap.xml. Eleventy adds only page 0 of a paginated template to
 * collections, so the exemption never exposes `/blog/page/N`.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/web/test');

const { configureOmega } = require('../../dist/index.js');
const { WEB } = require('../lib/web-target.js');

const DEFAULTS = path.join(WEB, 'defaults');
const BARE = path.join(__dirname, '..', 'fixtures', 'bare-site');
const SITE_DATA = JSON.parse(fs.readFileSync(path.join(BARE, 'site-data.json'), 'utf8'));

// The leading frontmatter block of a template, or null.
function frontmatterOf(source) {
  const match = source.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/);
  return match ? match[1] : null;
}

// Every template under a dir, recursively.
function templateFiles(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(md|html|liquid)$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

// Enough Eleventy config surface for one configureOmega pass, keeping the
// registered virtual templates — the gate data is the product under test.
function stubConfig() {
  const templates = [];
  const noop = () => {};
  const config = {
    templates,
    addTemplate: (virtual, raw, data) => templates.push({ virtual, raw, data }),
    setLiquidOptions: noop,
    setIncludesDirectory: noop,
    amendLibrary: noop,
    addGlobalData: noop,
    addPreprocessor: noop,
    addFilter: noop,
    addUrlTransform: noop,
    addTransform: noop,
    addCollection: noop,
    addWatchTarget: noop,
    // Eleventy hands a function plugin the config itself.
    addPlugin: (plugin, ...args) => plugin(config, ...args),
    on: noop,
    ignores: new Set(),
  };
  return config;
}

// The real packaged defaults over a consumer that claims `/` — so the index
// default's gate is SHUT and every other default's gate is open.
function templates(siteData) {
  const out = mkTmp('omega-gate-');

  const config = stubConfig();
  configureOmega(config, {
    consumerDir: BARE,
    siteData: siteData || SITE_DATA,
    environment: 'development',
    farmDir: path.join(out, 'farm'),
    assetManifest: { js: { pages: {} }, css: { pages: {}, layouts: {} } },
  });
  return config.templates;
}

function gates() {
  return new Map(templates().map((entry) => [entry.virtual, entry.data]));
}

const excludeGate = (data) => data.eleventyComputed.eleventyExcludeFromCollections;

// The canonical listings: page 1 of each IS a real URL of the site, so
// it stays in the collections the machine files walk. Every other paginated
// default excludes itself.
const LISTING_DEFAULTS = ['pages/blog.md'];

const EXCLUDES = /^eleventyExcludeFromCollections:\s*true\s*$/m;
const PAGINATES = /^pagination:/m;
const ALIAS = /^\s+alias:/m;

describe('collections-gate', () => {
  test('every paginated default spells eleventyExcludeFromCollections in its own frontmatter', () => {
    // defaults/ is the WHOLE set of templates the render gate covers (the engine
    // registers default pages and the showcase; themes ship layouts and
    // sections, never page templates).
    const paginated = templateFiles(DEFAULTS)
      .map((file) => ({ rel: path.relative(DEFAULTS, file).split(path.sep).join('/'), frontmatter: frontmatterOf(fs.readFileSync(file, 'utf8')) }))
      .filter((entry) => entry.frontmatter && PAGINATES.test(entry.frontmatter));

    const offenders = paginated.filter((entry) => !LISTING_DEFAULTS.includes(entry.rel) && !EXCLUDES.test(entry.frontmatter));
    assert.deepStrictEqual(offenders.map((entry) => entry.rel), [], 'Eleventy reads eleventyExcludeFromCollections off RAW frontmatter when it expands pagination, '
      + 'so the render gate\'s computed value never reaches a paginated template: every one of them must '
      + 'carry the literal `eleventyExcludeFromCollections: true`, or its generated pages land in the '
      + 'collections a suppressed page must stay out of');
  });

  test('the canonical listing is the ONE exemption, and it is not an alias generator', () => {
    const listings = LISTING_DEFAULTS.map((rel) => ({ rel, frontmatter: frontmatterOf(fs.readFileSync(path.join(DEFAULTS, rel), 'utf8')) }));

    for (const entry of listings) {
      assert.ok(PAGINATES.test(entry.frontmatter), `${entry.rel} paginates`);
      assert.ok(!ALIAS.test(entry.frontmatter), `${entry.rel} must paginate a LISTING, not one page per term: an alias generator's page 0 is one arbitrary term, `
        + 'and the sitemap would list that one term while its siblings stay out');
      assert.ok(!EXCLUDES.test(entry.frontmatter), `${entry.rel} must NOT exclude itself from collections: its page 1 is the canonical listing URL, and a page `
        + 'cannot be in sitemap.xml if it is not in the walk sitemap.xml reads');
    }
  });

  test('every synthesized collection page spells it too', () => {
    // The dynamic pages are built as source strings, so the same invariant is a
    // property of the GENERATOR: a listing or category page that lost the key
    // would paginate its way into the sitemap and the page index.
    const synthesized = templates({
      ...SITE_DATA,
      collections: { docs: { field: 'doc.category' }, recipes: { field: 'recipe.cuisine', size: 3 } },
    }).filter((entry) => entry.virtual.startsWith('omega-dynamic/'));

    assert.deepStrictEqual(synthesized.map((entry) => entry.virtual), [
      'omega-dynamic/docs/index.html',
      'omega-dynamic/docs/categories.html',
      'omega-dynamic/recipes/index.html',
      'omega-dynamic/recipes/categories.html',
    ], 'every declared collection generates its listing and its category pages');

    for (const entry of synthesized) {
      const frontmatter = frontmatterOf(entry.raw);
      assert.ok(PAGINATES.test(frontmatter), `${entry.virtual} paginates`);

      // The listing carries the blog listing's own exemption; the
      // category generator is an alias generator and keeps the key.
      if (entry.virtual.endsWith('/index.html')) {
        assert.ok(!EXCLUDES.test(frontmatter), `${entry.virtual} is the collection's canonical listing: excluding it from collections is what kept `
          + '/blog and /docs out of sitemap.xml');
        continue;
      }

      assert.ok(EXCLUDES.test(frontmatter), `${entry.virtual} must carry the literal \`eleventyExcludeFromCollections: true\`: Eleventy reads it off `
        + 'RAW frontmatter when it expands pagination, so a computed value never reaches a paginated template');
    }
  });

  test('an open gate passes the template\'s own eleventyExcludeFromCollections through verbatim', () => {
    const gate = gates().get('omega-defaults/about.md');
    assert.ok(gate, 'the about default page is registered');

    assert.strictEqual(excludeGate(gate)({ eleventyExcludeFromCollections: undefined }), undefined, 'a page that never sets the key must not come out of the gate holding a value');
    assert.deepStrictEqual(excludeGate(gate)({ eleventyExcludeFromCollections: ['posts'] }), ['posts'], 'Eleventy also takes a list of collections to skip: narrowing the answer to a boolean rewrites it');
  });

  test('a shut gate keeps the page out of every collection', () => {
    // The bare fixture's own pages/index.html claims `/`: the framework index
    // default steps aside.
    const gate = gates().get('omega-defaults/index.md');
    assert.ok(gate, 'a suppressed default is still REGISTERED: the gate is a render-time answer');

    assert.strictEqual(excludeGate(gate)({ eleventyExcludeFromCollections: ['posts'] }), true, 'a page that writes no file belongs in no collection, whatever its frontmatter asked for');
    assert.strictEqual(gate.eleventyComputed.permalink({ eleventyExcludeFromCollections: undefined }), false, 'and it writes no file');
  });
});
