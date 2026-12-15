/**
 * Blog search without a third-party widget: the build emits /blog/index.json
 * (title, description, date, taxonomy — no post bodies) and the blog index
 * page carries a plain labeled input plus the region the page module renders
 * results into. No theme submits to a Google CSE form.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, before, casePage, SPAWN_TIMEOUT } = require('@omega.js/web/test');

const { buildWith: sharedBuildWith, miniData } = require('../../lib/build.js');
const { CORE_DIR } = require('../../lib/web-target.js');

const SEARCH_MODULE = path.join(CORE_DIR, 'js', 'pages', 'blog', '_search.mjs');

const buildWith = (siteData, overrides) => sharedBuildWith(siteData, overrides, 'blog-search-test');
const buildNf = (siteData, overrides) => sharedBuildWith(siteData, overrides, 'blog-search-nf-test');

let pages;

describe('blog-search', () => {
  before(async () => {
    pages = await buildWith(miniData);
  });

  test('/blog/index.json: every post, newest first, index fields only', () => {
    const index = JSON.parse(pages.get('/blog/index.json'));

    assert.strictEqual(index.length, 17, 'every fixture post is indexed');
    assert.deepStrictEqual(Object.keys(index[0]).sort(), ['categories', 'date', 'desc', 'tags', 'title', 'url'], 'index fields');

    const first = index.find((entry) => entry.title === 'First post');
    assert.ok(first, 'the fixture post is in the index');
    assert.strictEqual(first.url, '/blog/first-post', 'site-relative url');
    assert.strictEqual(first.desc, 'The first mini post', 'description carried');
    assert.strictEqual(first.date, '2024-01-15', 'machine date');
    assert.deepStrictEqual(first.categories, ['Growth'], 'categories carried');
    assert.deepStrictEqual(first.tags, ['automation', 'growth-hacks', 'A&R'], 'tags carried');

    // Newest first (the posts collection order), so a query's ties read newest first
    assert.strictEqual(index[0].title, 'Second post', 'newest post leads');

    // No bodies: the index stays small on any blog
    const body = pages.get('/blog/first-post');
    assert.ok(body.includes('Alpha bravo charlie'), 'the post body exists on the post page');
    assert.ok(!pages.get('/blog/index.json').includes('Alpha bravo charlie'), 'post bodies never enter the index');
    assert.ok(index.every((entry) => entry.desc.length <= 184), 'descriptions capped');
  });

  test('/blog/index.json: machine file, out of the sitemap and the page index', () => {
    assert.ok(!pages.get('/sitemap.xml').includes('/blog/index.json'), 'not a sitemap url');
    assert.ok(!pages.get('/pages.json').includes('/blog/index.json'), 'not a search hit');
  });

  test('classy blog index: labeled search input + results region, no CSE form', () => {
    const blog = pages.get('/blog');

    assert.ok(blog.includes('id="blog-search"'), 'the search input the module binds');
    assert.ok(blog.includes('<label for="blog-search" class="visually-hidden">Search posts</label>'), 'the input carries a real label');
    assert.ok(blog.includes('id="blog-search-results"'), 'results region');
    assert.ok(blog.includes('aria-live="polite"'), 'results announce themselves');
    assert.ok(blog.includes('data-blog-listing'), 'the listing the results replace');

    assert.ok(!blog.includes('search/cse'), 'the Google CSE endpoint is gone');
    assert.ok(!blog.includes('cse.google'), 'no CSE widget');
    assert.ok(!/<form[^>]*q[^>]*>[\s\S]{0,400}id="blog-search"/.test(blog), 'the input no longer submits anywhere');
  });

  test('classy blog pagination pages carry the same search surface', () => {
    const page2 = pages.get('/blog/page/2');

    assert.ok(page2.includes('id="blog-search"'), 'search input on page 2');
    assert.ok(page2.includes('id="blog-search-results"'), 'results region on page 2');
    assert.ok(!page2.includes('search/cse'), 'no CSE endpoint on page 2');
  });

  test('the site search endpoints point at the blog, not at Google', () => {
    const blog = pages.get('/blog');
    const opensearch = pages.get('/opensearch.xml');

    assert.ok(blog.includes('"target": "https://mini.example.com/blog?q={search_term_string}"'), 'SearchAction targets the blog');
    assert.ok(opensearch.includes('template="https://mini.example.com/blog?q={searchTerms}"'), 'OpenSearch targets the blog');
  });

  test('ranking: every token must match, title hits first, newest breaks ties', async () => {
    const { search, formatDate } = await import(SEARCH_MODULE);
    const index = [
      { title: 'Naming things', desc: 'A survival guide', date: '2026-03-02', categories: ['Craft'], tags: ['writing'] },
      { title: 'Release notes people read', desc: 'How to write a changelog', date: '2026-02-01', categories: ['Company'], tags: ['writing', 'docs'] },
      { title: 'Deploys on Friday', desc: 'Naming your release branches', date: '2026-01-01', categories: ['Ops'], tags: [] },
    ];

    // Title hit outranks a description hit for the same word
    assert.deepStrictEqual(search(index, 'naming').map((e) => e.title), ['Naming things', 'Deploys on Friday']);

    // Case-insensitive, and taxonomy is searchable
    assert.deepStrictEqual(search(index, 'WRITING').map((e) => e.title), ['Naming things', 'Release notes people read']);

    // Multi-token is AND across the whole entry, not one field
    assert.deepStrictEqual(search(index, 'release notes').map((e) => e.title), ['Release notes people read']);
    assert.deepStrictEqual(search(index, 'naming changelog'), [], 'a token nothing matches drops the entry');

    // Equal scores keep index order, which is newest first
    assert.deepStrictEqual(search(index, 'writing').map((e) => e.title), ['Naming things', 'Release notes people read']);

    assert.deepStrictEqual(search(index, '   '), [], 'a whitespace query matches nothing');
    assert.strictEqual(formatDate('2026-03-02'), 'Mar 2, 2026', 'dates read as authored (UTC)');
    assert.strictEqual(formatDate(''), '', 'a dateless entry renders no meta');
  });

  test('the blog module renders an unavailable state instead of a false "no results"', () => {
    const source = fs.readFileSync(path.join(CORE_DIR, 'js', 'pages', 'blog', 'index.js'), 'utf8');

    assert.ok(source.includes('Search is unavailable right now.'), 'the honest failure copy');
    assert.ok(source.includes('renderUnavailable($results, $listing)'), 'the run loop renders it when the index is missing');
  });

  test('newsflash blog index mirrors the search surface', async () => {
    const nf = await buildNf({ ...miniData, theme: { id: 'newsflash' } });
    const blog = nf.get('/blog');

    assert.ok(blog.includes('id="blog-search"'), 'the search input');
    assert.ok(blog.includes('<label for="blog-search" class="visually-hidden">Search posts</label>'), 'labeled');
    assert.ok(blog.includes('id="blog-search-results"'), 'results region');
    assert.ok(blog.includes('data-blog-listing'), 'the listing the results replace');
    assert.ok(!blog.includes('search/cse'), 'the Google CSE endpoint is gone');

    assert.strictEqual(JSON.parse(nf.get('/blog/index.json')).length, 17, 'the index is theme-independent');
  });

  // The page case, last: once no Chrome is found, every case after it skips too.
  test('index loading: one fetch on success, no cached failure on a dead index', async (t) => {
    const answers = [
      { status: 404 }, // resolves null (never an unhandled rejection) and is NOT cached
      { body: '<!doctype html>' }, // not JSON, so the parse rejects: same treatment
      { json: [{ title: 'First post' }] },
    ];
    const { load, call, requests, page } = await casePage({
      url: 'https://brand.test/blog',
      routes: { '/blog/index.json': () => answers.shift() },
    });
    const errors = [];
    page.on('console', (message) => {
      if (message.text().startsWith('[@omega.js/web:blog-search]') && message.type() === 'error') errors.push(message.text());
    });
    await load({ blog: SEARCH_MODULE, logs: path.join(CORE_DIR, 'js', 'libs', 'logger.js') });

    const { loads, kept } = await call(async ({ blog, logs }) => {
      const loadIndex = blog.createIndexLoader('/blog/index.json', logs.createLogger('blog-search'));
      return { loads: [await loadIndex(), await loadIndex(), await loadIndex()], kept: await loadIndex() };
    });

    assert.strictEqual(loads[0], null, 'a 404 resolves null');
    assert.strictEqual(loads[1], null, 'a parse failure resolves null');
    assert.deepStrictEqual(loads[2], [{ title: 'First post' }], 'the retry after a failure gets the real index');
    assert.deepStrictEqual(kept, [{ title: 'First post' }], 'a successful load is reused');
    assert.strictEqual(requests('/blog/index.json').length, 3, 'each failure re-fetched, and success IS cached: one fetch per visitor');

    await t.waitFor(() => assert.strictEqual(errors.length, 2, 'both failures logged through the page logger'), { timeout: SPAWN_TIMEOUT });
    assert.ok(errors[0].includes('/blog/index.json'), 'the log names the index it could not load');
  });
});
