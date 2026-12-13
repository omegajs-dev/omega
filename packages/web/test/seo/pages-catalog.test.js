/**
 * The page's entry in `pages.json`, the catalog the site's own search box
 * reads.
 *
 * `catalog` is a page-only key: there is no site-wide catalog default, and
 * `search` in omega.json5 means the provider section (Search Console) and
 * nothing else.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/web/test');

const { buildSite, BARE } = require('../lib/build.js');

const bareData = JSON.parse(fs.readFileSync(path.join(BARE, 'site-data.json'), 'utf8'));

/** A consumer whose `pages/` carries the given extra pages (name → lines). */
function makeConsumer(extraPages) {
  const consumerDir = path.join(mkTmp('omega-catalog-'), 'src');
  fs.mkdirSync(path.join(consumerDir, 'pages'), { recursive: true });
  fs.cpSync(path.join(BARE, 'pages'), path.join(consumerDir, 'pages'), { recursive: true });

  for (const [name, lines] of Object.entries(extraPages)) {
    fs.writeFileSync(path.join(consumerDir, 'pages', name), `${lines.join('\n')}\n`);
  }

  return consumerDir;
}

const PAGE = (permalink, title, extra = []) => [
  '---',
  'layout: frontend/core/base',
  `permalink: ${permalink}`,
  'meta:',
  `  title: "${title}"`,
  ...extra,
  '---',
  '<section><h2>Body</h2></section>',
];

describe('pages-catalog', () => {
  test('`catalog.include: false` drops the page from pages.json, and only from there', async () => {
    const consumerDir = makeConsumer({
      'listed.html': PAGE('/listed', 'Listed'),
      'unlisted.html': PAGE('/unlisted', 'Unlisted', ['catalog:', '  include: false']),
    });

    const built = await buildSite(consumerDir, bareData, {}, 'catalog-include');
    const urls = JSON.parse(built.get('/pages.json')).map((entry) => entry.url);

    assert.ok(urls.includes(`${bareData.url}/listed`), 'an ordinary page is a catalog entry');
    assert.ok(!urls.includes(`${bareData.url}/unlisted`), 'catalog.include: false takes it out');

    // It is a SEARCH-BOX opt-out, never an index posture: the page still ships
    // indexable and still sits in the sitemap.
    assert.ok(built.get('/unlisted').includes('<meta name="robots" content="index'), 'still indexable');
    assert.ok(built.get('/sitemap.xml').includes(`<loc>${bareData.url}/unlisted</loc>`), 'still in the sitemap');
  });

  test('`catalog.category` sets the entry\'s category', async () => {
    const consumerDir = makeConsumer({
      'guide.html': PAGE('/guide', 'Guide', ['catalog:', '  category: "Docs"']),
    });

    const built = await buildSite(consumerDir, bareData, {}, 'catalog-category');
    const entry = JSON.parse(built.get('/pages.json')).find((item) => item.url === `${bareData.url}/guide`);

    assert.ok(entry, 'the page is a catalog entry');
    assert.strictEqual(entry.category, 'Docs');
  });

  // `search` is not on the frontmatter allow-list, and it IS a config section, so
  // a page writing it FAILS the build the way any bare config section does.
  test('a page writing `search:` keys fails the frontmatter guard', async () => {
    const consumerDir = makeConsumer({
      'legacy.html': PAGE('/legacy', 'Legacy', ['search:', '  include: false']),
    });

    await assert.rejects(buildSite(consumerDir, bareData, {}, 'catalog-legacy'), (error) => {
      // Eleventy wraps a preprocessor throw, so the engine's message is down
      // the originalError/cause chain.
      const parts = [];
      for (let node = error; node; node = node.originalError || node.cause) parts.push(node.message);
      const message = parts.join(' | ');
      assert.match(message, /legacy\.html/, 'the error names the file');
      assert.match(message, /`search`/, 'the error names the retired key');
      return true;
    });
  });
});
