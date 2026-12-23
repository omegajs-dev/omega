/**
 * Test: POST /admin/post
 * Tests the admin create post endpoint
 * Creates blog posts via GitHub with image extraction and @post/ body rewriting
 * Requires admin/blogger role, GitHub API key, and a resolvable source repo (repo.owner + brand.id -> <brand.id>-omega)
 */
const { Octokit } = require('@octokit/rest');
const sharp = require('sharp');

const { IMAGE_MAX_DIMENSION } = require('../../../../dist/omega/routes/admin/post/images.js');
const assert = require('node:assert/strict');
const { describe, test, after, emulator, assertSuccess, assertError, steps } = require('@omega.js/backend/test');
const { removeLivePost } = require('../../../lib/_live-post.js');

describe('Admin create post on GitHub', () => {
  const state = {};
  const step = steps();

  // --- Validation tests (no GitHub needed) ---
  test('missing-title-rejected', step(async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/post', {
      url: 'test-post',
      description: 'Test description',
      headerImageURL: 'https://example.com/image.jpg',
      body: 'Test content',
    });

    assertError(response, 400, 'Missing title should return 400');
  }));

  test('missing-url-rejected', step(async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/post', {
      title: 'Test Post',
      description: 'Test description',
      headerImageURL: 'https://example.com/image.jpg',
      body: 'Test content',
    });

    assertError(response, 400, 'Missing URL should return 400');
  }));

  test('missing-description-rejected', step(async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/post', {
      title: 'Test Post',
      url: 'test-post',
      headerImageURL: 'https://example.com/image.jpg',
      body: 'Test content',
    });

    assertError(response, 400, 'Missing description should return 400');
  }));

  test('missing-header-image-rejected', step(async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/post', {
      title: 'Test Post',
      url: 'test-post',
      description: 'Test description',
      body: 'Test content',
    });

    assertError(response, 400, 'Missing headerImageURL should return 400');
  }));

  test('missing-body-rejected', step(async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/post', {
      title: 'Test Post',
      url: 'test-post',
      description: 'Test description',
      headerImageURL: 'https://example.com/image.jpg',
    });

    assertError(response, 400, 'Missing body should return 400');
  }));

  // --- Integration: create post with inline image, verify @post/ rewriting ---
  test('create-post-rewrites-body-images', { skip: !process.env.TEST_EXTENDED_MODE ? 'TEST_EXTENDED_MODE env var not set' : false }, step(async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    if (!process.env.GH_TOKEN) {
      assert.fail('GH_TOKEN env var not set');
      return;
    }

    const { sourceRepo, targetsOfType, targetPath } = require('../../../lib/_shared-config.js');
    const source = sourceRepo(config);
    if (!source) {
      assert.fail('source repo not resolvable (set repo.owner + brand.id)');
      return;
    }

    const [website] = targetsOfType(config, 'web');
    assert.ok(website, 'the brand declares a web target');

    // Parse owner/repo for cleanup later
    const repoMatch = [null, source.owner, source.name];

    state.owner = repoMatch[1];
    state.repo = repoMatch[2];

    // Use a real public .jpg for the inline image
    const inlineImageURL = 'https://picsum.photos/id/10/200/200.jpg';
    // Oversized header image (its 5000px long edge is over IMAGE_MAX_DIMENSION) to
    // verify the resize step runs end-to-end and the committed file is clamped.
    const headerImageURL = 'https://picsum.photos/id/1/5000/3000.jpg';

    // deploy: false, since the test post must never build onto the live site
    const response = await http.post('omega/admin/post', {
      title: '@omega.js/backend Test Create Post',
      url: 'backend-test-create-post',
      description: 'Test post created by @omega.js/backend test suite to verify @post/ body rewriting.',
      headerImageURL: headerImageURL,
      body: `# @omega.js/backend Test Create Post\n\nSome intro text.\n\n![Test inline image](${inlineImageURL})\n\nMore text after the image.`,
      postPath: 'guest',
      target: website.name,
      deploy: false,
    });

    assertSuccess(response, 'Create post should succeed');
    assert.notStrictEqual(response.data.id, undefined, 'Response should have post id');
    assert.notStrictEqual(response.data.path, undefined, 'Response should have post file path');

    // Store for the checks below and the cleanup. The images land under the website's own folder, beside its posts
    state.postPath = response.data.path;
    state.imageDir = `${targetPath(config, website.name)}/src/assets/images/blog/post-${response.data.id}`;
  }));

  test('verify-body-has-at-post-prefix', { skip: !process.env.TEST_EXTENDED_MODE ? 'TEST_EXTENDED_MODE env var not set' : false }, step(async () => {
    if (!state.postPath) {
      return; // Previous test didn't run
    }

    const octokit = new Octokit({ auth: process.env.GH_TOKEN });

    // Fetch the committed post from GitHub
    const { data: fileData } = await octokit.rest.repos.getContent({
      owner: state.owner,
      repo: state.repo,
      path: state.postPath,
    });

    const content = Buffer.from(fileData.content, 'base64').toString();
    state.currentSha = fileData.sha;

    // The body should contain @post/ prefix instead of the original external URL
    assert.ok(content.includes('@post/'), 'Post body should contain @post/ prefix for downloaded images');

    assert.ok(!content.includes('picsum.photos/id/10'), 'Post body should NOT contain the original external inline image URL');
  }));

  test('verify-oversized-header-image-was-resized', { skip: !process.env.TEST_EXTENDED_MODE ? 'TEST_EXTENDED_MODE env var not set' : false }, step(async () => {
    if (!state.imageDir) {
      return; // Previous test didn't run
    }

    const octokit = new Octokit({ auth: process.env.GH_TOKEN });

    // List committed images and pick the header (matches the slugified URL "backend-test-create-post")
    const { data: dirData } = await octokit.rest.repos.getContent({
      owner: state.owner,
      repo: state.repo,
      path: state.imageDir,
    });

    const headerFile = dirData.find((f) => f.name === 'backend-test-create-post.jpg');
    assert.ok(headerFile, 'Header image should be committed at expected slug');

    // Fetch the raw bytes and read dimensions
    const { data: blob } = await octokit.rest.git.getBlob({
      owner: state.owner,
      repo: state.repo,
      file_sha: headerFile.sha,
    });

    const buffer = Buffer.from(blob.content, 'base64');
    const meta = await sharp(buffer).metadata();

    // The source we requested was 5000x3000.
    // After resize, the long edge should be clamped to IMAGE_MAX_DIMENSION.
    const longEdge = Math.max(meta.width, meta.height);
    assert.ok(longEdge <= IMAGE_MAX_DIMENSION, `Committed header image long edge (${meta.width}x${meta.height}) should be <= IMAGE_MAX_DIMENSION (${IMAGE_MAX_DIMENSION})`);

    // And the resize should actually have happened (source was 5000x3000 → expect width=IMAGE_MAX_DIMENSION)
    assert.strictEqual(meta.width, IMAGE_MAX_DIMENSION, 'Resized width should equal IMAGE_MAX_DIMENSION');
  }));

  // --- Auth rejection tests ---
  test('unauthenticated-rejected', step(async () => {
    const { http } = await emulator();
    const response = await http.post('omega/admin/post', {
      title: 'Test Post',
      url: 'test-post',
      description: 'Test description',
      headerImageURL: 'https://example.com/image.jpg',
      body: 'Test content',
    });

    assertError(response, 401, 'Create post should fail without authentication');
  }));

  test('non-admin-rejected', step(async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.post('omega/admin/post', {
      title: 'Test Post',
      url: 'test-post',
      description: 'Test description',
      headerImageURL: 'https://example.com/image.jpg',
      body: 'Test content',
    });

    assertError(response, 403, 'Create post should fail for non-admin user');
  }));

  // Cleanup - delete the test post and its images, and cancel workflows. A hook, since a step after a failed one never runs
  after(async () => {
    if (!process.env.GH_TOKEN || !state.postPath) {
      return;
    }

    await removeLivePost({ owner: state.owner, repo: state.repo, paths: [state.postPath, state.imageDir] });
  });
});
