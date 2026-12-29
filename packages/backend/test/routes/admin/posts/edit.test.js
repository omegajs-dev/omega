/**
 * Test: PUT /admin/posts
 * What the endpoint refuses, over the run's own backend, and on the extended lane an edit on
 * the real GitHub, in the live repo alone (_live-repo.js).
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertError, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { EXISTING_POST, editAgainst, postsAt } = require('../../../lib/_cms-target-harness.js');
const { LIVE_BRANCHES, seedLiveRepo } = require('../../../lib/_live-repo.js');

describe('Admin edit post on GitHub', { skip: !process.env.TEST_EXTENDED_MODE ? 'TEST_EXTENDED_MODE env var not set (skipping GitHub edit tests)' : false }, () => {
  test('an edit puts the new text on both branches and keeps the front matter', async (t) => {
    const seeded = postsAt(EXISTING_POST);
    const { brand, github, read } = await seedLiveRepo(seeded);
    // The live repo has no workflow to dispatch
    const { sent } = await editAgainst(EXISTING_POST, { body: 'The new text.', deploy: false }, { brand, github });

    assert.strictEqual(sent.code, 200, `the edit should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);

    const edited = seeded[EXISTING_POST].replace('The body of the post.', 'The new text.');

    for (const branch of LIVE_BRANCHES) {
      // GitHub may answer a read right after the write with the text from before it
      await t.waitFor(async () => assert.strictEqual(String(await read(EXISTING_POST, branch)), edited, `on ${branch || 'the default branch'}`), { timeout: SPAWN_TIMEOUT, interval: 1000 });
    }
  });

  test('an address no post has is a 404, and both branches stay as they were', async (t) => {
    const seeded = postsAt(EXISTING_POST);
    const { brand, github, read } = await seedLiveRepo(seeded);
    const { sent } = await editAgainst(EXISTING_POST, { url: 'https://acme.com/blog/no-such-post', deploy: false }, { brand, github });

    assert.strictEqual(sent.code, 404, `got ${sent.code}: ${JSON.stringify(sent.body)}`);
    // A read alone could answer from before a write, so the calls say it too
    assert.deepStrictEqual(github.calls.filter((call) => call.method !== 'GET'), [], 'nothing is written');

    for (const branch of LIVE_BRANCHES) {
      // The seed itself may show late in a read
      await t.waitFor(async () => assert.strictEqual(String(await read(EXISTING_POST, branch)), seeded[EXISTING_POST], `on ${branch || 'the default branch'}`), { timeout: SPAWN_TIMEOUT, interval: 1000 });
    }
  });
});

// Refused before anything reaches GitHub, so these run in every mode
describe('Admin edit post: what it refuses', () => {
  test('missing-url-rejected', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.put('omega/admin/posts', {
      body: 'Test content',
    });

    assertError(response, 400, 'Missing URL should return 400');
  });

  test('missing-body-rejected', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.put('omega/admin/posts', {
      url: 'https://example.com/blog/test-post',
    });

    assertError(response, 400, 'Missing body should return 400');
  });

  test('unauthenticated-rejected', async () => {
    const { http } = await emulator();
    const response = await http.put('omega/admin/posts', {
      url: 'https://example.com/blog/test-post',
      body: 'Test content',
    });

    assertError(response, 401, 'Edit post should fail without authentication');
  });

  test('non-admin-rejected', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.put('omega/admin/posts', {
      url: 'https://example.com/blog/test-post',
      body: 'Test content',
    });

    assertError(response, 403, 'Edit post should fail for non-admin user');
  });
});
