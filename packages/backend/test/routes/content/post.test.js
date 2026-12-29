/**
 * Test: GET /content/posts
 * Tests the content fetch post endpoint, over the run's own backend: a local one, which reads
 * a website's posts from the brand's folder on this computer and never asks GitHub
 */

const { describe, test, emulator, assertError } = require('@omega.js/backend/test');
const { findBrandRoot } = require('../../lib/_shared-config.js');

// The target of the run, whose brand's folder the route reads
const NO_BRAND = findBrandRoot(process.env.OMEGA_TEST_TARGET_ROOT) ? false : 'the run\'s backend has no brand folder above it to read a post from';

describe('General fetch post from the brand\'s folder', () => {
  // Test 1: Missing URL returns 400 error
  test('missing-url-rejected', async () => {
    const { http } = await emulator();
    const response = await http.get('omega/content/posts', {});

    assertError(response, 400, 'Missing URL should return 400');
  });

  // Test 2: Non-existent post returns 404
  test('nonexistent-post-returns-404', { skip: NO_BRAND }, async () => {
    const { http } = await emulator();
    const response = await http.get('omega/content/posts', {
      url: 'https://example.com/blog/this-post-definitely-does-not-exist-12345',
    });

    assertError(response, 404, 'Non-existent post should return 404');
  });

  // Test 3: Authenticated user fetching non-existent post returns 404
  test('authenticated-nonexistent-returns-404', { skip: NO_BRAND }, async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.get('omega/content/posts', {
      url: 'https://example.com/blog/nonexistent-test-post-12345',
    });

    assertError(response, 404, 'Non-existent post should return 404');
  });
});
