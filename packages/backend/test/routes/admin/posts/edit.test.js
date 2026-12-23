/**
 * Test: PUT /admin/post
 * Tests the admin edit post endpoint
 * Edits blog post content in a GitHub repository
 * Requires admin/blogger role, GitHub API key, and a resolvable source repo (repo.owner + brand.id -> <brand.id>-omega)
 *
 * The GitHub cases are one group because we need to:
 * 1. Create a test post file via Octokit, in the website's posts folder
 * 2. Edit it via the API
 * 3. Clean up the test file
 */
const { Octokit } = require('@octokit/rest');
const assert = require('node:assert/strict');
const { describe, test, after, emulator, assertSuccess, assertError, steps } = require('@omega.js/backend/test');
const { removeLivePost } = require('../../../lib/_live-post.js');

// Test post configuration. The slug is the run's own, so no other run's leftover answers for it
const TEST_POST_ID = Date.now();
const TEST_POST_SLUG = `backend-test-post-${TEST_POST_ID}`;

// Generate frontmatter for the test post
function generatePostContent(body) {
  const frontmatter = `layout: blueprint/blog/post

meta:
  title: "@omega.js/backend Test Post"
  description: This is a test post created by @omega.js/backend test suite.
  og:image: ''

post:
  title: "@omega.js/backend Test Post"
  id: ${TEST_POST_ID}
  description: This is a test post created by @omega.js/backend test suite.
  author: guest
  tags: []
  categories: []`;

  return `---\n${frontmatter}\n---\n\n${body}`;
}

describe('Admin edit post on GitHub', { skip: !process.env.TEST_EXTENDED_MODE ? 'TEST_EXTENDED_MODE env var not set (skipping GitHub edit tests)' : false }, () => {
  const state = {};
  const step = steps();

  // Test 1: Missing URL returns 400 error
  test('missing-url-rejected', step(async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.put('omega/admin/post', {
      body: 'Test content',
    });

    assertError(response, 400, 'Missing URL should return 400');
  }));

  // Test 2: Missing body returns 400 error
  test('missing-body-rejected', step(async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.put('omega/admin/post', {
      url: 'https://example.com/blog/test-post',
    });

    assertError(response, 400, 'Missing body should return 400');
  }));

  // Test 3: Non-existent post returns 404
  test('nonexistent-post-returns-404', step(async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.put('omega/admin/post', {
      url: `https://${config.domain}/blog/nonexistent-test-post-12345`,
      body: 'This is test content from @omega.js/backend test suite.',
    });

    assertError(response, 404, 'Non-existent post should return 404');
  }));

  // Test 4: Editing a never-published URL returns 404
  // PUT first calls content/post to fetch the existing post; with a unique URL that was never
  // created, that fetch 404s before any push. The repo itself is not caller-controllable:
  // it always comes from brand config.
  test('never-published-url-returns-404', step(async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.put('omega/admin/post', {
      url: `https://example.com/blog/never-created-${Date.now()}`,
      body: 'Test content',
    });

    assertError(response, 404, 'Non-existent repo or post should return 404');
  }));

  // Test 5: Create a test post via Octokit
  test('create-test-post', { skip: !process.env.GH_TOKEN ? 'GH_TOKEN env var not set' : false }, step(async () => {
    const { config } = await emulator();
    const { sourceRepo, targetsOfType, targetPath } = require('../../../lib/_shared-config.js');
    const source = sourceRepo(config);
    if (!source) {
      assert.fail('source repo not resolvable (set repo.owner + brand.id)');
      return;
    }

    const [website] = targetsOfType(config, 'web');
    assert.ok(website, 'the brand declares a web target');
    state.target = website.name;

    const octokit = new Octokit({ auth: process.env.GH_TOKEN });

    // Owner/repo from the shared brand-repo derivation
    const repoMatch = [null, source.owner, source.name];

    state.owner = repoMatch[1];
    state.repo = repoMatch[2];

    // Build the post path, inside the website's posts folder: the one folder the edit reads
    const date = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
    const year = date.split('-')[0];
    state.postPath = `${targetPath(config, state.target)}/src/_posts/${year}/guest/${date}-${TEST_POST_SLUG}.md`;
    state.postSlug = TEST_POST_SLUG;

    // Create the post content
    const originalBody = 'This is the original content of the test post.\n\nIt will be edited by the @omega.js/backend test suite.';
    state.originalBody = originalBody;
    const content = generatePostContent(originalBody);

    // Create the file via Octokit
    const createResult = await octokit.rest.repos.createOrUpdateFileContents({
      owner: state.owner,
      repo: state.repo,
      path: state.postPath,
      message: `🧪 @omega.js/backend test: create test post for edit-post test`,
      content: Buffer.from(content).toString('base64'),
    }).catch(e => e);

    if (createResult instanceof Error) {
      assert.fail(`Failed to create test post: ${createResult.message}`);
      return;
    }

    assert.ok(createResult.data.content.sha, 'Post should be created with a SHA');
    state.postSha = createResult.data.content.sha;
  }));

  // Test 6: Verify the file exists via GitHub API
  test('verify-file-exists', { skip: !process.env.GH_TOKEN ? 'GH_TOKEN env var not set' : false }, step(async () => {
    const { config } = await emulator();
    if (!state.postPath) {
      return; // Previous test didn't run
    }

    state.postUrl = `https://${config.domain}/blog/${state.postSlug}`;

    const octokit = new Octokit({ auth: process.env.GH_TOKEN });

    const { data: fileData } = await octokit.rest.repos.getContent({
      owner: state.owner,
      repo: state.repo,
      path: state.postPath,
    });

    assert.ok(fileData.sha, 'File should exist in GitHub repo');
    state.currentSha = fileData.sha;
  }));

  // Test 7: Edit the test post via PUT /admin/post
  test('edit-test-post', { skip: !process.env.GH_TOKEN ? 'GH_TOKEN env var not set' : false }, step(async () => {
    const http = (await emulator()).http.as('admin');
    if (!state.postUrl) {
      return; // Previous tests didn't run
    }

    const newBody = 'This content was EDITED by the @omega.js/backend test suite.\n\nThe edit was successful!';
    state.editedBody = newBody;

    // deploy: false, since the test post must never build onto the live site
    const response = await http.put('omega/admin/post', {
      url: state.postUrl,
      target: state.target,
      body: newBody,
      deploy: false,
    });

    assertSuccess(response, 'Edit post should succeed');
    assert.strictEqual(response.data.url, state.postUrl, 'Response should carry the address it was sent');
  }));

  // Test 8: Verify the edit was applied (using Octokit directly)
  // waitFor polls up to 60s for GitHub content propagation
  test('verify-edit', { skip: !process.env.GH_TOKEN ? 'GH_TOKEN env var not set' : false }, step(async (t) => {
    if (!state.postPath) {
      return; // Previous tests didn't run
    }

    const octokit = new Octokit({ auth: process.env.GH_TOKEN });

    // GitHub's contents API is eventually consistent after createOrUpdateFileContents:
    // an immediate read-back can serve the pre-edit blob. Poll until the edit lands.
    const content = await t.waitFor(async () => {
      const { data: fileData } = await octokit.rest.repos.getContent({
        owner: state.owner,
        repo: state.repo,
        path: state.postPath,
      });

      const decoded = Buffer.from(fileData.content, 'base64').toString();

      assert.ok(decoded.includes('EDITED by the @omega.js/backend test suite'), 'the edit lands on GitHub');
      return decoded;
    }, { timeout: 60000, interval: 3000 });

    assert.ok(content.includes('EDITED by the @omega.js/backend test suite'), 'Post content should contain the edited text');
  }));

  // Cleanup - delete test post and cancel workflows. A hook, since a step after a failed one never runs
  after(async () => {
    if (!process.env.GH_TOKEN || !state.postPath) {
      return;
    }

    await removeLivePost({ owner: state.owner, repo: state.repo, paths: [state.postPath] });
  });
});

// Refused before anything reaches GitHub, so these run in every mode
describe('Admin edit post: who may call it', () => {
  test('unauthenticated-rejected', async () => {
    const { http } = await emulator();
    const response = await http.put('omega/admin/post', {
      url: 'https://example.com/blog/test-post',
      body: 'Test content',
    });

    assertError(response, 401, 'Edit post should fail without authentication');
  });

  test('non-admin-rejected', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.put('omega/admin/post', {
      url: 'https://example.com/blog/test-post',
      body: 'Test content',
    });

    assertError(response, 403, 'Edit post should fail for non-admin user');
  });
});
