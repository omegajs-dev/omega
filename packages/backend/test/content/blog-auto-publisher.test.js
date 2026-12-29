/**
 * Test: content/blog-auto-publisher
 * Tests for the shared source-resolver (used by both blog + newsletter crons):
 * source type detection, Firestore tracking, hash determinism, and the
 * unified pick/fallback resolution.
 *
 * Pure-function tests for exported utilities (contentSourceHash, isURL). Feed
 * processing and Firestore tracking tests run against the real emulator. The last group
 * runs the daily job itself.
 */
const path = require('path');
const resolverPath = path.resolve(__dirname, '../../dist/omega/libraries/content/source-resolver.js');
const { contentSourceHash, isURL } = require(resolverPath);
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');
const Context = require('../../dist/omega/context.js');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const blogJob = loadHandler(require.resolve('../../dist/omega/events/cron/daily/blog-auto-publisher.js'));
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');
const { assertNoneHolds } = require('../lib/_request-lines.js');

describe('content/blog-auto-publisher', () => {
  // ============================
  // SOURCE TYPE DETECTION (isURL)
  // ============================
  test('isURL-detects-http-url', async () => {
    assert.strictEqual(isURL('https://example.com/page'), true);
    assert.strictEqual(isURL('http://example.com'), true);
  });

  test('isURL-rejects-non-urls', async () => {
    assert.strictEqual(isURL('$brand'), false);
    assert.strictEqual(isURL('Write about AI'), false);
    assert.strictEqual(isURL('$feed:https://example.com/feed'), false);
  });

  test('isURL-rejects-colon-prefixed-text-and-non-http-schemes', async () => {
    // "AI:" parses as a URL scheme via new URL(), but these are text seeds,
    // not URLs, and must NOT be fetched (the fetch fails and the seed is
    // silently lost)
    assert.strictEqual(isURL('AI: the future of work'), false);
    assert.strictEqual(isURL('Growth: 10 tactics for creators'), false);
    assert.strictEqual(isURL('mailto:someone@example.com'), false);
    assert.strictEqual(isURL('ftp://example.com/file'), false);
  });

  test('isURL-rejects-empty-and-null', async () => {
    assert.strictEqual(isURL(''), false);
    assert.strictEqual(isURL(null), false);
    assert.strictEqual(isURL(undefined), false);
  });

  // ============================
  // $feed: PREFIX DETECTION
  // ============================
  test('feed-prefix-detected-correctly', async () => {
    const source = '$feed:https://techcrunch.com/feed/';
    assert.strictEqual(source.startsWith('$feed:'), true, '$feed: prefix detected');

    const feedUrl = source.slice('$feed:'.length);
    assert.strictEqual(feedUrl, 'https://techcrunch.com/feed/', 'URL extracted after prefix');
  });

  test('feed-prefix-not-confused-with-brand', async () => {
    assert.strictEqual('$brand'.startsWith('$feed:'), false);
  });

  test('feed-prefix-not-confused-with-parent', async () => {
    assert.strictEqual('$parent'.startsWith('$feed:'), false);
  });

  test('feed-prefix-not-confused-with-plain-url', async () => {
    assert.strictEqual('https://example.com'.startsWith('$feed:'), false);
  });

  test('feed-prefix-not-confused-with-text', async () => {
    assert.strictEqual('Write about technology'.startsWith('$feed:'), false);
  });

  // ============================
  // CONTENT SOURCE HASH
  // ============================
  test('contentSourceHash-is-deterministic', async () => {
    const hash1 = contentSourceHash('$feed:https://example.com/feed', 'item-123');
    const hash2 = contentSourceHash('$feed:https://example.com/feed', 'item-123');
    assert.strictEqual(hash1, hash2, 'same input produces same hash');
  });

  test('contentSourceHash-different-for-different-items', async () => {
    const hash1 = contentSourceHash('$feed:https://example.com/feed', 'item-1');
    const hash2 = contentSourceHash('$feed:https://example.com/feed', 'item-2');
    assert.notStrictEqual(hash1, hash2, 'different items produce different hashes');
  });

  test('contentSourceHash-different-for-different-origins', async () => {
    const hash1 = contentSourceHash('$feed:https://example.com/feed-a', 'item-1');
    const hash2 = contentSourceHash('$feed:https://example.com/feed-b', 'item-1');
    assert.notStrictEqual(hash1, hash2, 'same item ID with different origins produces different hash');
  });

  test('contentSourceHash-different-for-different-source-types', async () => {
    const hash1 = contentSourceHash('$parent', 'source-1');
    const hash2 = contentSourceHash('$feed:https://example.com/feed', 'source-1');
    assert.notStrictEqual(hash1, hash2, '$parent and $feed with same URL produce different hash');
  });

  test('contentSourceHash-is-20-chars', async () => {
    const hash = contentSourceHash('$feed:https://example.com/feed', 'item-123');
    assert.strictEqual(hash.length, 20, 'hash is 20 hex chars');
  });

  test('contentSourceHash-is-hex-only', async () => {
    const hash = contentSourceHash('$feed:https://example.com/feed', 'item-123');
    assert.ok(/^[0-9a-f]+$/.test(hash), 'hash contains only hex characters');
  });

  // ============================
  // FIRESTORE TRACKING (emulator)
  // ============================
  test('trackContentSource-writes-correct-schema', async () => {
    const { admin } = await emulator();
    if (!admin) {
      return assert.ok(true, 'skipped: no emulator');
    }

    const { trackContentSource } = require(resolverPath);
    const origin = '$feed:https://test-feed.com/rss';
    const url = 'https://test-feed.com/article-1';
    const docId = contentSourceHash(origin, url);

    await trackContentSource(admin, {
      url,
      origin,
      feedUrl: 'https://test-feed.com/rss',
      itemId: 'test-item-1',
      itemTitle: 'Test Article',
      usedBy: 'blog',
      brandId: 'test-brand',
      postUrl: 'https://test-brand.com/blog/test-article',
      postSlug: 'test-article',
    });

    const doc = await admin.firestore().doc(`content-sources/${docId}`).get();
    assert.ok(doc.exists, 'tracking doc created');

    const data = doc.data();
    assert.strictEqual(data.url, url);
    assert.strictEqual(data.origin, origin);
    assert.strictEqual(data.feedUrl, 'https://test-feed.com/rss');
    assert.strictEqual(data.itemId, 'test-item-1');
    assert.strictEqual(data.itemTitle, 'Test Article');
    assert.strictEqual(data.usedBy, 'blog');
    assert.strictEqual(data.brandId, 'test-brand');
    assert.strictEqual(data.postUrl, 'https://test-brand.com/blog/test-article');
    assert.strictEqual(data.postSlug, 'test-article');
    assert.ok(data.metadata, 'has metadata object');
    assert.ok(data.metadata.created, 'has metadata.created');
    assert.ok(data.metadata.updated, 'has metadata.updated');
    assert.strictEqual(typeof data.metadata.created.timestamp, 'string', 'created.timestamp is ISO string');
    assert.strictEqual(typeof data.metadata.created.timestampUNIX, 'number', 'created.timestampUNIX is number');
    assert.strictEqual(typeof data.metadata.updated.timestamp, 'string', 'updated.timestamp is ISO string');
    assert.strictEqual(typeof data.metadata.updated.timestampUNIX, 'number', 'updated.timestampUNIX is number');
  });

  test('trackContentSource-tracks-newsletter-usage', async () => {
    const { admin } = await emulator();
    if (!admin) {
      return assert.ok(true, 'skipped: no emulator');
    }

    const { trackContentSource } = require(resolverPath);
    const origin = '$parent';
    const url = 'https://parent-server.com/source-42';
    const docId = contentSourceHash(origin, url);

    await trackContentSource(admin, {
      url,
      origin,
      itemId: 'source-42',
      itemTitle: 'Newsletter Source',
      usedBy: 'newsletter',
      brandId: 'test-brand',
    });

    const doc = await admin.firestore().doc(`content-sources/${docId}`).get();
    assert.ok(doc.exists, 'tracking doc created for newsletter');

    const data = doc.data();
    assert.strictEqual(data.usedBy, 'newsletter', 'usedBy is newsletter');
    assert.strictEqual(data.origin, '$parent', 'origin is $parent');
  });

  test('getProcessedItemIds-returns-tracked-ids', async () => {
    const { admin } = await emulator();
    if (!admin) {
      return assert.ok(true, 'skipped: no emulator');
    }

    const { getProcessedItemIds, trackContentSource } = require(resolverPath);
    const feedUrl = 'https://processed-test.com/rss';
    const origin = `$feed:${feedUrl}`;

    // Track two items
    await trackContentSource(admin, {
      url: 'https://processed-test.com/a1',
      origin,
      feedUrl,
      itemId: 'proc-1',
      itemTitle: 'Article 1',
      usedBy: 'blog',
      brandId: 'test-brand',
    });
    await trackContentSource(admin, {
      url: 'https://processed-test.com/a2',
      origin,
      feedUrl,
      itemId: 'proc-2',
      itemTitle: 'Article 2',
      usedBy: 'blog',
      brandId: 'test-brand',
    });

    const ids = await getProcessedItemIds(admin, feedUrl);
    assert.ok(ids.has('proc-1'), 'first item tracked');
    assert.ok(ids.has('proc-2'), 'second item tracked');
    assert.ok(!ids.has('proc-3'), 'untracked item not present');
  });

  test('getProcessedItemIds-scoped-to-feed-url', async () => {
    const { admin } = await emulator();
    if (!admin) {
      return assert.ok(true, 'skipped: no emulator');
    }

    const { getProcessedItemIds, trackContentSource } = require(resolverPath);

    // Track item in feed A
    await trackContentSource(admin, {
      url: 'https://feed-a.com/article',
      origin: '$feed:https://feed-a.com/rss',
      feedUrl: 'https://feed-a.com/rss',
      itemId: 'scoped-1',
      itemTitle: 'Feed A Article',
      usedBy: 'blog',
      brandId: 'test-brand',
    });

    // Query feed B: it should NOT see feed A's items
    const ids = await getProcessedItemIds(admin, 'https://feed-b.com/rss');
    assert.ok(!ids.has('scoped-1'), 'feed A item not visible in feed B query');
  });

  test('getProcessedItemIds-returns-empty-set-without-admin', async () => {
    const { getProcessedItemIds } = require(resolverPath);
    const ids = await getProcessedItemIds(null, 'https://example.com/feed');
    assert.strictEqual(ids.size, 0, 'returns empty Set when admin is null');
  });

  // ============================
  // UNIFIED SOURCE RESOLUTION (resolveSources / resolvePick)
  // ============================
  test('resolveSources-brand-pick-resolves-seed', async () => {
    const { omega } = await emulator();
    const { resolveSources } = require(resolverPath);
    const ctx = new Context(omega);

    const resolved = await resolveSources({
      sources: ['$brand'],
      count: 1,
      ctx,
    });

    assert.strictEqual(resolved.length, 1, 'one source resolved');
    assert.strictEqual(resolved[0].type, 'brand', 'type is brand');
    assert.strictEqual(resolved[0].trackingData, null, 'no trackingData for $brand');
  });

  test('resolveSources-text-pick-resolves-content', async () => {
    const { omega } = await emulator();
    const { resolveSources } = require(resolverPath);
    const ctx = new Context(omega);

    const resolved = await resolveSources({
      sources: ['Write about blockchain technology'],
      count: 1,
      ctx,
    });

    assert.strictEqual(resolved.length, 1, 'one source resolved');
    assert.strictEqual(resolved[0].type, 'text', 'type is text');
    assert.strictEqual(resolved[0].content, 'Write about blockchain technology', 'content is the text seed');
    assert.strictEqual(resolved[0].trackingData, null, 'no trackingData for text');
  });

  test('resolvePick-feed-failure-never-falls-back-to-brand', async () => {
    const { omega } = await emulator();
    const { createResolverState, resolvePick } = require(resolverPath);
    const ctx = new Context(omega);

    // $brand IS listed in the pool, yet the fallback chain must STILL never
    // land on it. Feed fails (nonexistent domain), no $parent listed → null.
    const state = createResolverState({
      sources: ['$feed:https://nonexistent-feed.invalid/feed.xml', '$brand'],
      ctx,
    });

    const result = await resolvePick(state, '$feed:https://nonexistent-feed.invalid/feed.xml');
    assert.strictEqual(result, null, 'feed failure returns null, never falls back to $brand');
  });

  test('resolvePick-feed-falls-back-to-other-feeds-then-parent', async () => {
    const { omega } = await emulator();
    const { createResolverState, resolvePick } = require(resolverPath);
    const ctx = new Context(omega);

    // Both feeds dead, $parent listed but no omega → parent unreachable → null.
    // Exercises the full chain (same feed → other feeds → parent) without throwing.
    const state = createResolverState({
      sources: [
        '$feed:https://nonexistent-a.invalid/feed.xml',
        '$feed:https://nonexistent-b.invalid/feed.xml',
        '$parent',
      ],
      ctx,
    });

    const result = await resolvePick(state, '$feed:https://nonexistent-a.invalid/feed.xml');
    assert.strictEqual(result, null, 'chain exhausts feeds then parent, returns null');
    assert.ok(state.feedCache.has('https://nonexistent-a.invalid/feed.xml'), 'first feed was tried');
    assert.ok(state.feedCache.has('https://nonexistent-b.invalid/feed.xml'), 'second feed was tried as fallback');
    assert.ok(Array.isArray(state.parentPool), 'parent pool was attempted after feeds');
  });

  test('resolvePick-parent-only-falls-back-to-parent', async () => {
    const { omega } = await emulator();
    const { createResolverState, resolvePick } = require(resolverPath);
    const ctx = new Context(omega);

    // Parent unreachable (no omega). Feeds ARE listed, but $parent must
    // NOT fall back to them.
    const state = createResolverState({
      sources: ['$parent', '$feed:https://nonexistent.invalid/feed.xml', '$brand'],
      ctx,
    });

    const result = await resolvePick(state, '$parent');
    assert.strictEqual(result, null, 'parent failure returns null, never falls to feeds or $brand');
    assert.strictEqual(state.feedCache.size, 0, 'no feed was touched by the parent chain');
  });

  test('resolveSources-empty-pool-returns-empty', async () => {
    const { omega } = await emulator();
    const { resolveSources } = require(resolverPath);
    const ctx = new Context(omega);

    const resolved = await resolveSources({ sources: [], count: 3, ctx });
    assert.strictEqual(resolved.length, 0, 'empty pool resolves nothing');
  });

  test('resolveSources-dead-feed-only-pool-returns-empty', async () => {
    const { omega } = await emulator();
    const { resolveSources } = require(resolverPath);
    const ctx = new Context(omega);

    const resolved = await resolveSources({
      sources: ['$feed:https://nonexistent.invalid/feed.xml'],
      count: 2,
      ctx,
    });

    assert.strictEqual(resolved.length, 0, 'dead-feed-only pool resolves nothing (no $brand invented)');
  });

  // ============================
  // MIXED SOURCE DETECTION
  // ============================
  test('source-type-detection-covers-all-types', async () => {
    const sources = [
      '$brand',
      '$parent',
      '$feed:https://example.com/feed',
      'https://example.com/page',
      'Write about technology trends',
    ];

    // $brand
    assert.strictEqual(sources[0], '$brand');
    assert.strictEqual(sources[0].startsWith('$feed:'), false);

    // $parent
    assert.strictEqual(sources[1], '$parent');
    assert.strictEqual(sources[1].startsWith('$feed:'), false);

    // $feed:
    assert.strictEqual(sources[2].startsWith('$feed:'), true);

    // URL
    try { new URL(sources[3]); assert.ok(true, 'URL is valid'); } catch (e) { assert.fail('URL should be valid'); }

    // text (not $brand, not $parent, not $feed:, not URL)
    assert.ok(!sources[4].startsWith('$feed:'), 'text is not feed');
    assert.notStrictEqual(sources[4], '$brand', 'text is not $brand');
    assert.notStrictEqual(sources[4], '$parent', 'text is not $parent');
    try { new URL(sources[4]); assert.fail('text should not be URL'); } catch (e) { assert.ok(true, 'text is not URL'); }
  });
});

// Two stories of one feed
const HARBOUR = { id: 'harbour', title: 'Harbour reopens', text: 'Ships came in again.' };
const RAINFALL = { id: 'rainfall', title: 'Record rainfall', text: 'Streets were flooded.' };

// An address a server that refuses a call names in its answer
const QUOTED = 'editor@news.test';

/**
 * Run the daily job once, on a database of its own, as an extended testing run does unless `env` says otherwise.
 * @param {object} t - The case's own context, with which the stand-ins end
 * @param {object} options
 * @param {object[]} options.stories - What the one feed holds
 * @param {number} [options.quantity] - How many articles each entry asks for
 * @param {object[]} [options.entries] - What each `blog.content` entry has of its own, all on that feed
 * @param {object} [options.blog] - The rest of the brand's `blog` section
 * @param {string} [options.refused] - The path whose server refuses each call, quoting QUOTED; `options.taken` the words of a 409 to the first post
 * @param {object} [options.env] - The run's own environment
 * @returns {Promise<object>} `written`, the ids of the stories used, `posts`, how many were sent, `marked` and `logs`
 */
async function extendedRun(t, { stories, quantity = 1, entries = [{}], blog = { providers: { ghostii: {} } }, refused, taken, env }) {
  const own = await ownFirestore();
  const omega = ownOmega({
    admin: own.admin,
    config: {
      repo: { provider: 'github', owner: 'Acme-Org' },
      blog: { enabled: true, ...blog, content: entries.map((own) => ({ quantity, chance: 1, sources: ['$feed:https://news.test/feed'], ...own })) },
    },
    env: { OMEGA_ENVIRONMENT: 'testing', TEST_EXTENDED_MODE: 'true', ...env },
  });
  const { ctx, logs } = ownContext(omega);
  const written = [];
  let posts = 0;

  // The feed, its stories, the paid writer and the brand's own website: each somebody's real server
  t.mock.method(globalThis, 'fetch', async (url, { body } = {}) => {
    const { pathname } = new URL(url);
    const story = stories.find(({ id }) => pathname === `/${id}`);

    if (pathname === refused) return new Response(`Ask ${QUOTED} for a way in.`, { status: 403 });
    if (story) return new Response(`<article>${story.text}</article>`);

    switch (pathname) {
      case '/feed':
        return Response.json({ items: stories.map(({ id, title, text }) => ({ id, title, url: `https://news.test/${id}`, content_text: text })) });
      case '/writeGlobal/write/article': {
        const { sourceContent } = JSON.parse(body);
        written.push(stories.find(({ text }) => sourceContent.includes(text)).id);

        return Response.json({
          title: 'A title',
          description: 'A description',
          headerImageUrl: 'https://example.com/header.jpg',
          categories: [],
          keywords: [],
          json: [{ name: 'heading-1', content: '# A title' }, { name: 'paragraph', content: 'The body.' }],
        });
      }
      // The other brand an entry writes for
      case '/omega/brand':
        return Response.json({ brand: { id: 'other', name: 'Other', url: 'https://other.test' } });
      // As the route answers a published post, so a post that did go out marks its source
      case '/omega/admin/posts':
        posts += 1;
        if (taken && posts === 1) return new Response(taken, { status: 409 });
        return Response.json({ url: 'a-title', path: 'targets/web/src/_posts/2026/blog/2026-01-14-a-title.md' });
      default:
        throw new Error(`Nothing stands in for ${url}`);
    }
  });

  await blogJob({ omega, ctx, context: {} });

  return { written, posts, marked: await own.changed(), logs };
}

describe('The daily blog job on an extended testing run', () => {
  test('writes its article, sends it to no website and marks no source as used', async (t) => {
    const { written, posts, marked } = await extendedRun(t, { stories: [HARBOUR] });

    assert.deepStrictEqual(written, ['harbour']);
    assert.strictEqual(posts, 0, 'no post is sent');
    assert.deepStrictEqual(marked, [], 'the source is still there to write from');
  });

  test('writes two articles from two stories, and marks neither as used', async (t) => {
    const { written, marked } = await extendedRun(t, { stories: [HARBOUR, RAINFALL], quantity: 2 });

    assert.deepStrictEqual(written.sort(), ['harbour', 'rainfall']);
    assert.deepStrictEqual(marked, []);
  });

  test('writes a story once, though an entry for another brand reads its feed too', async (t) => {
    const { written } = await extendedRun(t, { stories: [HARBOUR, RAINFALL], entries: [{}, { brand: true, brandUrl: 'https://other.test' }] });

    assert.deepStrictEqual(written.sort(), ['harbour', 'rainfall']);
  });

  test('writes one article from a feed of one story, though the brand asks for two', async (t) => {
    const { written } = await extendedRun(t, { stories: [HARBOUR], quantity: 2 });

    assert.deepStrictEqual(written, ['harbour']);
  });

  for (const [what, blog] of [['names no writer', {}], ['turns another writer off', { providers: { other: false } }]]) {
    test(`writes with ghostii for a brand that ${what}`, async (t) => {
      const { written } = await extendedRun(t, { stories: [HARBOUR], blog });

      assert.deepStrictEqual(written, ['harbour']);
    });
  }

  test('asks for no article once the brand turns ghostii off', async (t) => {
    const { written } = await extendedRun(t, { stories: [HARBOUR], blog: { providers: { ghostii: false } } });

    assert.deepStrictEqual(written, []);
  });
});

describe('The daily blog job on a live backend', () => {
  test('goes on with the next article after one whose address is taken, tells of it, and marks the source of the published one alone', async (t) => {
    const taken = 'A post has the address /blog/a-title already: targets/web/src/_posts/2025/blog/2025-06-01-a-title.md. Choose another address, or change that post.';
    const { posts, marked, logs } = await extendedRun(t, {
      stories: [HARBOUR, RAINFALL],
      quantity: 2,
      taken,
      env: { OMEGA_ENVIRONMENT: 'production', TEST_EXTENDED_MODE: undefined },
    });

    assert.strictEqual(posts, 2, logs.join('\n'));
    assert.strictEqual(marked.length, 1, marked.join(', '));
    assert.ok(logs.some((line) => line.includes('A post has the address /blog/a-title already')), logs.join('\n'));
  });
});

describe('The daily blog job, refused by a server whose words quote an address', () => {
  const PAGE = 'https://news.test/page';

  for (const [what, refused, line, options] of [
    ['the feed', '/feed', 'loadFeed(): Failed to fetch feed'],
    ['a story of the feed', '/harbour', 'resolveFeedItem(): Failed to extract content'],
    ['a page the brand names', '/page', 'resolvePick(): Error fetching URL', { entries: [{ sources: [PAGE] }] }],
    ['the writer', '/writeGlobal/write/article', 'harvest(): Error requesting article'],
    // A testing run sends no post
    ['the website', '/omega/admin/posts', 'harvest(): Error uploading post', { env: { OMEGA_ENVIRONMENT: 'production', TEST_EXTENDED_MODE: undefined } }],
  ]) {
    test(`${what}: the refusal has its line, and no line holds the address`, async (t) => {
      const { logs } = await extendedRun(t, { stories: [HARBOUR], refused, ...options });

      assert.ok(logs.some((entry) => entry.includes(line) && entry.includes('***')), logs.join('\n'));
      assertNoneHolds(logs, [QUOTED]);
    });
  }
});
