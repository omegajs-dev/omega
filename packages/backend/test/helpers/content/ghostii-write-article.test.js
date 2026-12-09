/**
 * Test: content/ghostii.writeArticle() pass-through
 * Verifies that writeArticle() correctly applies overrides and includes sourceContent.
 *
 * These tests intercept the outgoing HTTP request to verify the API body shape
 * without calling the real Ghostii API. The `wonderful-fetch` call is replaced
 * with a spy that captures and returns the request body.
 */
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const ghostiiPath = path.resolve(__dirname, '../../../dist/omega/libraries/content/ghostii.js');

// Capture the request body that writeArticle would send
let capturedBody = null;

function mockFetch(url, opts) {
  capturedBody = opts.body;
  return Promise.resolve(capturedBody);
}

function loadModuleWithMock() {
  // Clear require cache so we get a fresh module
  delete require.cache[ghostiiPath];

  // Temporarily replace wonderful-fetch in the require cache
  const fetchPath = require.resolve('wonderful-fetch');
  const originalFetch = require.cache[fetchPath];
  require.cache[fetchPath] = { id: fetchPath, exports: mockFetch, loaded: true };

  const mod = require(ghostiiPath);

  // Restore original
  if (originalFetch) {
    require.cache[fetchPath] = originalFetch;
  } else {
    delete require.cache[fetchPath];
  }

  return mod;
}

const MOCK_BRAND = {
  brand: { url: 'https://example.com', name: 'TestBrand', id: 'test' },
  repo: { provider: 'github', owner: 'test-user' },
};

describe('content/ghostii.writeArticle() pass-through', () => {
  test('defaults-when-no-overrides', async () => {
    const { writeArticle } = loadModuleWithMock();
    await writeArticle({ brand: MOCK_BRAND, description: 'Test prompt', links: ['https://link.com'] });

    assert.ok(capturedBody, 'request body captured');
    assert.deepStrictEqual(capturedBody.keywords, [], 'default keywords');
    assert.strictEqual(capturedBody.length, 'long', 'default length');
    assert.strictEqual(capturedBody.research, true, 'default research');
    assert.strictEqual(capturedBody.insertImages, true, 'default insertImages');
    assert.strictEqual(capturedBody.headerImageUrl, 'unsplash', 'default headerImageUrl');
    assert.strictEqual(capturedBody.maxLinks, 6, 'default maxLinks');
    assert.ok(capturedBody.sectionQuantity >= 3 && capturedBody.sectionQuantity <= 6, 'default sectionQuantity in range');
    assert.strictEqual(capturedBody.description, 'Test prompt', 'description passed through');
    assert.deepStrictEqual(capturedBody.links, ['https://link.com'], 'links passed through');
    assert.strictEqual(capturedBody.sourceContent, undefined, 'no sourceContent by default');
  });

  test('override-keywords', async () => {
    const { writeArticle } = loadModuleWithMock();
    await writeArticle({
      brand: MOCK_BRAND, description: 'Test', links: [],
      overrides: { keywords: ['AI', 'tech'] },
    });
    assert.deepStrictEqual(capturedBody.keywords, ['AI', 'tech']);
  });

  test('override-length', async () => {
    const { writeArticle } = loadModuleWithMock();
    await writeArticle({
      brand: MOCK_BRAND, description: 'Test', links: [],
      overrides: { length: 'comprehensive' },
    });
    assert.strictEqual(capturedBody.length, 'comprehensive');
  });

  test('override-research-false', async () => {
    const { writeArticle } = loadModuleWithMock();
    await writeArticle({
      brand: MOCK_BRAND, description: 'Test', links: [],
      overrides: { research: false },
    });
    assert.strictEqual(capturedBody.research, false);
  });

  test('override-insertImages-false', async () => {
    const { writeArticle } = loadModuleWithMock();
    await writeArticle({
      brand: MOCK_BRAND, description: 'Test', links: [],
      overrides: { insertImages: false },
    });
    assert.strictEqual(capturedBody.insertImages, false);
  });

  test('override-insertLinks-false', async () => {
    const { writeArticle } = loadModuleWithMock();
    await writeArticle({
      brand: MOCK_BRAND, description: 'Test', links: [],
      overrides: { insertLinks: false },
    });
    assert.strictEqual(capturedBody.insertLinks, false);
  });

  test('override-headerImageUrl', async () => {
    const { writeArticle } = loadModuleWithMock();
    await writeArticle({
      brand: MOCK_BRAND, description: 'Test', links: [],
      overrides: { headerImageUrl: 'generate' },
    });
    assert.strictEqual(capturedBody.headerImageUrl, 'generate');
  });

  test('override-maxLinks', async () => {
    const { writeArticle } = loadModuleWithMock();
    await writeArticle({
      brand: MOCK_BRAND, description: 'Test', links: [],
      overrides: { maxLinks: 12 },
    });
    assert.strictEqual(capturedBody.maxLinks, 12);
  });

  test('override-sectionQuantity', async () => {
    const { writeArticle } = loadModuleWithMock();
    await writeArticle({
      brand: MOCK_BRAND, description: 'Test', links: [],
      overrides: { sectionQuantity: 8 },
    });
    assert.strictEqual(capturedBody.sectionQuantity, 8);
  });

  test('override-feedUrl', async () => {
    const { writeArticle } = loadModuleWithMock();
    await writeArticle({
      brand: MOCK_BRAND, description: 'Test', links: [],
      overrides: { feedUrl: 'https://myblog.com/feed.json' },
    });
    assert.strictEqual(capturedBody.feedUrl, 'https://myblog.com/feed.json');
  });

  test('sourceContent-included-when-provided', async () => {
    const { writeArticle } = loadModuleWithMock();
    await writeArticle({
      brand: MOCK_BRAND, description: 'Test', links: [],
      sourceContent: 'This is the source article text for rewriting.',
    });
    assert.strictEqual(capturedBody.sourceContent, 'This is the source article text for rewriting.');
  });

  test('sourceContent-omitted-when-empty', async () => {
    const { writeArticle } = loadModuleWithMock();
    await writeArticle({
      brand: MOCK_BRAND, description: 'Test', links: [],
      sourceContent: '',
    });
    assert.strictEqual(capturedBody.sourceContent, undefined, 'empty sourceContent not sent');
  });

  test('sourceContent-omitted-when-absent', async () => {
    const { writeArticle } = loadModuleWithMock();
    await writeArticle({
      brand: MOCK_BRAND, description: 'Test', links: [],
    });
    assert.strictEqual(capturedBody.sourceContent, undefined, 'missing sourceContent not sent');
  });

  test('partial-overrides-only-replace-specified', async () => {
    const { writeArticle } = loadModuleWithMock();
    await writeArticle({
      brand: MOCK_BRAND, description: 'Test', links: [],
      overrides: { length: 'short' },
    });
    assert.strictEqual(capturedBody.length, 'short', 'length overridden');
    assert.strictEqual(capturedBody.maxLinks, 6, 'maxLinks keeps default');
    assert.strictEqual(capturedBody.research, true, 'research keeps default');
    assert.strictEqual(capturedBody.headerImageUrl, 'unsplash', 'headerImageUrl keeps default');
  });

  test('brand-url-used-in-body', async () => {
    const { writeArticle } = loadModuleWithMock();
    await writeArticle({
      brand: MOCK_BRAND, description: 'Test', links: [],
    });
    assert.strictEqual(capturedBody.url, 'https://example.com');
    assert.strictEqual(capturedBody.feedUrl, 'https://example.com/feeds/posts.json');
  });
});
