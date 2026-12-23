/**
 * Test: GET /content/post
 * Tests the content fetch post endpoint
 * Fetches blog post content from GitHub
 * Requires GitHub API key and a resolvable source repo (repo.owner + brand.id -> <brand.id>-omega)
 */

const { describe, test, emulator, assertError } = require('@omega.js/backend/test');
describe('General fetch post from GitHub', () => {
  // Test 1: Missing URL returns 400 error
  test('missing-url-rejected', async () => {
    const { http } = await emulator();
    const response = await http.get('omega/content/post', {});

    assertError(response, 400, 'Missing URL should return 400');
  });

  // Test 2: Non-existent post returns 404
  // The route lists the website's posts folder on live GitHub (route 500s "not configured"
  // without a token), so this only runs when GH_TOKEN is set, matching the mailbox-key skip pattern.
  test('nonexistent-post-returns-404', { skip: !process.env.GH_TOKEN ? 'GH_TOKEN not set (content/post lists the posts folder on live GitHub)' : false }, async () => {
    const { http } = await emulator();
    const response = await http.get('omega/content/post', {
      url: 'https://example.com/blog/this-post-definitely-does-not-exist-12345',
    });

    assertError(response, 404, 'Non-existent post should return 404');
  });

  // Test 3: Authenticated user fetching non-existent post returns 404
  test('authenticated-nonexistent-returns-404', { skip: !process.env.GH_TOKEN ? 'GH_TOKEN not set (content/post lists the posts folder on live GitHub)' : false }, async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.get('omega/content/post', {
      url: 'https://example.com/blog/nonexistent-test-post-12345',
    });

    assertError(response, 404, 'Non-existent post should return 404');
  });
});
