/**
 * Test: POST /admin/posts
 * What the endpoint refuses, over the run's own backend, and on the extended lane one post
 * created on the real GitHub, in the live repo alone (_live-repo.js).
 */
const sharp = require('sharp');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertError, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { ONE_WEBSITE, createAgainst } = require('../../../lib/_cms-target-harness.js');
const { LIVE_BRANCHES, seedLiveRepo } = require('../../../lib/_live-repo.js');

// Refused before anything reaches GitHub, so these run in every mode
describe('Admin create post: what it refuses', () => {
  test('missing-title-rejected', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/posts', {
      url: 'test-post',
      description: 'Test description',
      headerImageURL: 'https://example.com/image.jpg',
      body: 'Test content',
    });

    assertError(response, 400, 'Missing title should return 400');
  });

  test('missing-url-rejected', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/posts', {
      title: 'Test Post',
      description: 'Test description',
      headerImageURL: 'https://example.com/image.jpg',
      body: 'Test content',
    });

    assertError(response, 400, 'Missing URL should return 400');
  });

  test('missing-description-rejected', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/posts', {
      title: 'Test Post',
      url: 'test-post',
      headerImageURL: 'https://example.com/image.jpg',
      body: 'Test content',
    });

    assertError(response, 400, 'Missing description should return 400');
  });

  test('missing-header-image-rejected', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/posts', {
      title: 'Test Post',
      url: 'test-post',
      description: 'Test description',
      body: 'Test content',
    });

    assertError(response, 400, 'Missing headerImageURL should return 400');
  });

  test('missing-body-rejected', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/posts', {
      title: 'Test Post',
      url: 'test-post',
      description: 'Test description',
      headerImageURL: 'https://example.com/image.jpg',
    });

    assertError(response, 400, 'Missing body should return 400');
  });

  test('unauthenticated-rejected', async () => {
    const { http } = await emulator();
    const response = await http.post('omega/admin/posts', {
      title: 'Test Post',
      url: 'test-post',
      description: 'Test description',
      headerImageURL: 'https://example.com/image.jpg',
      body: 'Test content',
    });

    assertError(response, 401, 'Create post should fail without authentication');
  });

  test('non-admin-rejected', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.post('omega/admin/posts', {
      title: 'Test Post',
      url: 'test-post',
      description: 'Test description',
      headerImageURL: 'https://example.com/image.jpg',
      body: 'Test content',
    });

    assertError(response, 403, 'Create post should fail for non-admin user');
  });
});

describe('Admin create post on GitHub', { skip: !process.env.TEST_EXTENDED_MODE ? 'TEST_EXTENDED_MODE env var not set' : false }, () => {
  const POST = 'targets/web/src/_posts/2026/guest/2026-01-14-a-post.md';
  const IMAGES = 'targets/web/src/assets/images/blog/post-1234';
  const INLINE_IMAGE = 'https://picsum.photos/id/10/200/200.jpg';

  test('the post and both its pictures are on both branches, the 5000 pixel one made 2048 wide', async (t) => {
    const { brand, github, read } = await seedLiveRepo();
    const { sent } = await createAgainst(ONE_WEBSITE, {
      headerImageURL: 'https://picsum.photos/id/1/5000/3000.jpg',
      body: `Some intro text.\n\n![Test inline image](${INLINE_IMAGE})\n\nMore text after the image.`,
      // The live repo has no workflow to dispatch
      deploy: false,
    }, { brand, github });

    assert.strictEqual(sent.code, 200, `the create should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);

    for (const branch of LIVE_BRANCHES) {
      // GitHub may answer a read right after the commit from before it
      const [post, header] = await t.waitFor(async () => {
        const files = await Promise.all([POST, `${IMAGES}/a-post.jpg`, `${IMAGES}/test-inline-image.jpg`].map((file) => read(file, branch)));
        assert.deepStrictEqual(files.map((file) => file !== null), [true, true, true], `the post and its two pictures are on ${branch || 'the default branch'}`);

        return files;
      }, { timeout: SPAWN_TIMEOUT, interval: 1000 });
      const text = post.toString();

      assert.ok(text.includes('](@post/test-inline-image.jpg)'), `the text names the post's own copy, got ${text}`);
      assert.ok(!text.includes(INLINE_IMAGE), 'and the outside address no longer');
      assert.strictEqual((await sharp(header).metadata()).width, 2048);
    }
  });
});
