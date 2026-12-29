/**
 * Test: content/ghostii.publishArticle(), the one door an AI-written article is published
 * through.
 *
 * In production it sends what POST /admin/posts's own schema takes: the route refuses a sent
 * null, and Ghostii is an outside service that may answer one, so a value the article lacks
 * has to be left out of the post. On a testing run it sends nothing. The network is the one
 * stand-in, and the route's real schema judges the body the wire carries.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const { publishArticle } = require('../../dist/omega/libraries/content/ghostii.js');
const { validate } = require('../../dist/omega/helpers/schema.js');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');
const createPost = loadHandler(require.resolve('../../dist/omega/schemas/admin/posts/post.js'));

const PRODUCTION = { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined };

/**
 * Publish an article on an instance of the case's own.
 * @param {object} t - The case
 * @param {object} options
 * @param {object} options.env - What the instance's env says of the run
 * @param {object} [options.article] - Ghostii's answer, over a complete one
 * @param {object} [options.args] - publishArticle's other arguments
 * @returns {Promise<{ answer: object, sent: Array<object> }>} Its answer, and the body of each request that left
 */
async function publish(t, { env, article, args }) {
  const { ctx } = ownContext(ownOmega({ env }));
  const sent = [];

  // A real post would be published on the brand's website
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent.push(JSON.parse(init.body));

    return Response.json({ url: 'a-title', path: 'a-path' });
  });

  const answer = await publishArticle(ctx, {
    brand: { brand: { url: 'https://example.com' } },
    article: {
      description: 'A description',
      headerImageUrl: 'https://example.com/header.jpg',
      categories: ['platforms'],
      keywords: ['identity'],
      json: [{ name: 'heading-1', content: '# A title' }, { name: 'paragraph', content: 'The body.' }],
      ...article,
    },
    id: 1767225600,
    ...args,
  });

  return { answer, sent };
}

/** Publish in production, and judge the one post sent as the route does: `{ data, error }`. */
async function publishedPost(t, article, args) {
  const { sent } = await publish(t, { env: PRODUCTION, article, args });

  assert.strictEqual(sent.length, 1, 'one post is sent');

  return validate(createPost(), sent[0]);
}

describe('content/ghostii.publishArticle() sends what POST /admin/posts takes', () => {
  test('an article with no tracking url, null categories and null keywords is accepted, and none of the three is set', async (t) => {
    const { data, error } = await publishedPost(t, { categories: null, keywords: null }, { source: null });

    assert.strictEqual(error, undefined);
    assert.strictEqual(data.title, 'A title');
    assert.deepStrictEqual([data.source, data.categories, data.tags], ['', [], []], 'each is the schema\'s empty value');
  });

  test('what the article has is sent: its source, its categories and its keywords as tags', async (t) => {
    const { data, error } = await publishedPost(t, {}, { source: 'https://news.test/story' });

    assert.strictEqual(error, undefined);
    assert.deepStrictEqual([data.source, data.categories, data.tags], ['https://news.test/story', ['platforms'], ['identity']]);
  });

  test('an article with no header image is refused as missing it, not for its type', async (t) => {
    const { error } = await publishedPost(t, { headerImageUrl: null });

    assert.strictEqual(error, 'Required key {headerImageURL} is missing in settings');
  });
});

describe('content/ghostii.publishArticle() publishes nothing on a testing run', () => {
  for (const [named, TEST_EXTENDED_MODE] of [['a normal one', undefined], ['an extended one', 'true']]) {
    test(`${named}: no request leaves, and the answer has no post`, async (t) => {
      const { answer, sent } = await publish(t, { env: { OMEGA_ENVIRONMENT: 'testing', TEST_EXTENDED_MODE } });

      assert.deepStrictEqual(sent, []);
      assert.deepStrictEqual(answer, { post: null, url: null, slug: '', path: null });
    });
  }
});
