/**
 * Test: POST /admin/repo/content
 * Tests the admin write repo content endpoint
 * Writes arbitrary content to a GitHub repository
 * Requires admin/blogger role, GitHub API key, and a resolvable source repo (repo.owner + brand.id -> <brand.id>-omega)
 *
 * IMPORTANT: The GitHub cases require GH_TOKEN and a resolvable github repo to be configured.
 * If GitHub is not configured, they will fail.
 *
 * They are one group because we need to clean up created files and cancel workflows after tests.
 */
const assert = require('node:assert/strict');
const { describe, test, after, emulator, assertSuccess, assertError, steps } = require('@omega.js/backend/test');
const { removeLivePost } = require('../../../lib/_live-post.js');

// Test file paths that will be created and need cleanup
const CONTENT_FILE = '_test/backend-write-test.txt';
const TYPE_FILE = '_test/type-test.txt';

describe('Admin write content to GitHub repo', { skip: !process.env.TEST_EXTENDED_MODE ? 'TEST_EXTENDED_MODE env var not set (skipping GitHub write tests)' : false }, () => {
  const state = {};
  const step = steps();

  // Test 1: Missing path returns 400 error
  test('missing-path-rejected', step(async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/repo/content', {
      content: 'Test content',
    });

    assertError(response, 400, 'Missing path should return 400');
  }));

  // Test 2: Missing content returns 400 error
  test('missing-content-rejected', step(async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/repo/content', {
      path: '_test/backend-test-file.txt',
    });

    assertError(response, 400, 'Missing content should return 400');
  }));

  // Test 3: Admin can write content
  test('admin-can-write-content', step(async () => {
    // The cleanup needs the token here, whatever the backend holds
    assert.ok(process.env.GH_TOKEN, 'GH_TOKEN env var not set');
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const { sourceRepo, targetsOfType, targetPath } = require('../../../lib/_shared-config.js');
    const source = sourceRepo(config);
    assert.ok(source, 'source repo not resolvable (set repo.owner + brand.id)');
    const [website] = targetsOfType(config, 'web');
    assert.ok(website, 'the brand declares a web target');

    // Stored before the first write, so a write that half landed is cleaned too. A path is
    // site-relative to the route, which writes it under the website's own folder
    state.target = website.name;
    state.owner = source.owner;
    state.repo = source.name;
    state.paths = [CONTENT_FILE, TYPE_FILE].map((file) => `${targetPath(config, website.name)}/${file}`);

    const uniqueContent = `@omega.js/backend Test - ${new Date().toISOString()}`;
    const response = await http.post('omega/admin/repo/content', {
      path: CONTENT_FILE,
      content: uniqueContent,
      target: state.target,
    });

    assertSuccess(response, 'Admin should be able to write content');
    assert.notStrictEqual(response.data.path, undefined, 'Response should contain path');
    assert.strictEqual(response.data.path, CONTENT_FILE, 'Path should match');
  }));

  // Test 4: Content type defaults to text
  test('content-type-default', step(async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/repo/content', {
      path: TYPE_FILE,
      content: 'Test content with default type',
      target: state.target,
    });

    assertSuccess(response, 'Write with default type should succeed');
    assert.notStrictEqual(response.data.type, undefined, 'Response should contain type');
    assert.strictEqual(response.data.type, 'text', 'Default type should be text');
  }));

  // Cleanup - delete the test files and cancel workflows. A hook, since a step after a failed one never runs
  after(async () => {
    if (!process.env.GH_TOKEN || !state.paths) {
      return;
    }

    await removeLivePost({ owner: state.owner, repo: state.repo, paths: state.paths });
  });
});

// Refused before anything reaches GitHub, so these run in every mode
describe('Admin write repo content: who may call it', () => {
  test('unauthenticated-rejected', async () => {
    const { http } = await emulator();
    const response = await http.post('omega/admin/repo/content', {
      path: '_test/backend-test-file.txt',
      content: 'Test content',
    });

    assertError(response, 401, 'Write repo content should fail without authentication');
  });

  test('non-admin-rejected', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.post('omega/admin/repo/content', {
      path: '_test/backend-test-file.txt',
      content: 'Test content',
    });

    assertError(response, 403, 'Write repo content should fail for non-admin user');
  });
});
