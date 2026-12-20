/**
 * Test: content/ghostii.publishArticle() against POST /admin/post's own schema.
 *
 * The route refuses a sent null, and Ghostii is an outside service that may answer
 * one, so a value the article lacks has to be left out of the post. The HTTP call is
 * the one stand-in: it hands back the body as the wire carries it, and the route's
 * real schema judges it.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, stubModule } = require('@omega.js/backend/test');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const { validate } = require('../../dist/omega/helpers/schema.js');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');
const createPost = loadHandler(require.resolve('../../dist/omega/schemas/admin/post/post.js'));

const ghostiiPath = path.resolve(__dirname, '../../dist/omega/libraries/content/ghostii.js');

/**
 * Publish an article and judge its post as the route does.
 * @param {object} article - Ghostii's answer, over a complete one
 * @param {object} [args] - publishArticle's other arguments
 * @returns {Promise<{ data?: object, error?: string }>} The route schema's answer
 */
async function publish(article, args = {}) {
  let sent;
  const unstub = stubModule(require.resolve('wonderful-fetch'), async (url, options) => {
    sent = JSON.parse(JSON.stringify(options.body));
    return { url: 'a-title', path: 'a-path' };
  });

  delete require.cache[ghostiiPath];
  const { publishArticle } = require(ghostiiPath);
  unstub();

  await publishArticle(ownContext(ownOmega()).ctx, {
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

  return validate(createPost(), sent);
}

describe('content/ghostii.publishArticle() sends what POST /admin/post takes', () => {
  test('an article with no tracking url, null categories and null keywords is accepted, and none of the three is set', async () => {
    const { data, error } = await publish({ categories: null, keywords: null }, { source: null });

    assert.strictEqual(error, undefined);
    assert.strictEqual(data.title, 'A title');
    assert.deepStrictEqual([data.source, data.categories, data.tags], ['', [], []], 'each is the schema\'s empty value');
  });

  test('what the article has is sent: its source, its categories and its keywords as tags', async () => {
    const { data, error } = await publish({}, { source: 'https://news.test/story' });

    assert.strictEqual(error, undefined);
    assert.deepStrictEqual([data.source, data.categories, data.tags], ['https://news.test/story', ['platforms'], ['identity']]);
  });

  test('an article with no header image is refused as missing it, not for its type', async () => {
    const { error } = await publish({ headerImageUrl: null });

    assert.strictEqual(error, 'Required key {headerImageURL} is missing in settings');
  });
});
