/**
 * Test: admin post/repo routes never take the target repo from the caller
 *
 * The GitHub owner/repo is always the brand's own: a blogger-role account must not be
 * able to redirect a commit at another repo the shared token can write. Two guards
 * hold it, each proved alone: the schemas do not accept `githubUser`/`githubRepo`, and
 * a handler that is handed them all the same still writes to the brand's repo.
 */
const fs = require('node:fs');
const path = require('node:path');
const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');

const ROUTES_DIR = path.join(__dirname, '..', '..', 'dist', 'omega', 'routes');
const ROUTES_URL = pathToFileURL(`${ROUTES_DIR}${path.sep}`).href;

// Every module a route file asks for as it loads. It is here, before the first route
// loads below, since a file loaded once never asks again.
const routeLoads = [];
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(ROUTES_URL)) routeLoads.push({ route: context.parentURL.slice(ROUTES_URL.length), specifier });

    return nextResolve(specifier, context);
  },
});

const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');

// Pure functions with no I/O, so they are asserted directly: a declaration's keys are the fields it accepts
const SCHEMAS = {
  'admin/posts (create)': 'admin/posts/post.js',
  'admin/posts (edit)': 'admin/posts/put.js',
  'admin/posts (delete)': 'admin/posts/delete.js',
  'admin/posts (list and read)': 'admin/posts/get.js',
  'admin/repo/content': 'admin/repo/content/post.js',
  'admin/repo/content (read)': 'admin/repo/content/get.js',
  'admin/repo/content (delete)': 'admin/repo/content/delete.js',
};
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');
const {
  BLOGGER_USER,
  DEPLOYED,
  ONE_WEBSITE,
  EXISTING_POST,
  answerOf,
  cmsOmega,
  postFile,
  createAgainst,
  editAgainst,
  writeAgainst,
  runAgainst,
  deleteAgainst,
} = require('../lib/_cms-target-harness.js');
const { githubRepo, isTexts, repoOf } = require('../lib/_github-repo.js');
const { SNAPSHOT_REF } = require('../../dist/vendor/devkit/deploy.js');

describe('Admin repo targets come from brand config, never the caller', () => {
  test('repo-keys-absent-from-schemas', async () => {
    for (const [name, file] of Object.entries(SCHEMAS)) {
      const keys = Object.keys(loadHandler(require.resolve(`../../dist/omega/schemas/${file}`))());

      if (keys.includes('githubUser') || keys.includes('githubRepo')) {
        assert.fail(`${name} still accepts a caller-supplied repo target (keys: ${keys.join(',')})`);
      }
    }
  });

  test('caller-supplied-repo-is-ignored-not-honored', async () => {
    const http = (await emulator()).http.as('admin');
    // Sending a repo of the caller's own must not change the outcome: the request is
    // resolved against brand config exactly as if they were never sent. A
    // unique URL is never-created, so both calls fetch-404 before any push.
    const url = `https://example.com/blog/never-created-${Date.now()}`;

    const withKeys = await http.put('omega/admin/posts', {
      url,
      body: 'Test content',
      githubUser: 'nonexistent-user-12345',
      githubRepo: 'nonexistent-repo-12345',
    });
    const withoutKeys = await http.put('omega/admin/posts', {
      url,
      body: 'Test content',
    });

    // The invariant is equality, not a particular code: whether the fetch
    // 404s or the environment cannot reach GitHub at all, the caller's keys
    // must make no difference. Asserting a fixed status would couple this
    // to GH_TOKEN and the network.
    if (withKeys.status !== withoutKeys.status) {
      assert.fail(`Caller-supplied repo changed the outcome: with=${withKeys.status} (${withKeys.error}) vs without=${withoutKeys.status} (${withoutKeys.error})`);
    }

    if (withKeys.success) {
      assert.fail('Expected the never-created post to fail resolution, not succeed');
    }
  });
});

describe('A route handed another repo still asks the brand\'s own', () => {
  const OTHER_REPO = { githubUser: 'attacker-org', githubRepo: 'attacker-repo' };
  const BLOGGER = { user: BLOGGER_USER };

  /** The repo each GitHub call was made on, each once. */
  const reposOf = (calls) => [...new Set(calls.map(repoOf))];

  test('the create route, its workflow dispatch included', async () => {
    const { sent, calls } = await createAgainst(ONE_WEBSITE, OTHER_REPO, BLOGGER);

    assert.strictEqual(sent.code, 200, `the create should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.ok(calls.some((call) => call.url.includes('/actions/workflows/')), 'the publish was dispatched');
    assert.deepStrictEqual(reposOf(calls), ['Acme-Org/acme-omega']);
  });

  test('the edit route, its workflow dispatch included', async () => {
    const { sent, calls } = await editAgainst(EXISTING_POST, OTHER_REPO, BLOGGER);

    assert.strictEqual(sent.code, 200, `the edit should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.ok(calls.some((call) => call.url.includes('/actions/workflows/')), 'the publish was dispatched');
    assert.deepStrictEqual(reposOf(calls), ['Acme-Org/acme-omega']);
  });

  test('the repo content route', async () => {
    const omega = await cmsOmega(ONE_WEBSITE);
    const { sent, calls } = await writeAgainst(omega, { path: 'src/assets/data/authors.json', content: '{}', ...OTHER_REPO }, BLOGGER);

    assert.strictEqual(sent.code, 200, `the write should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.deepStrictEqual(reposOf(calls), ['Acme-Org/acme-omega']);
  });

  test('the delete route, its read of the posts\' texts and its workflow dispatch included', async () => {
    const files = { [EXISTING_POST]: postFile(), 'targets/web/src/assets/images/blog/post-1234/a-post.jpg': 'The picture of the post' };
    const github = githubRepo({ main: files, [SNAPSHOT_REF]: files });
    const run = await deleteAgainst(ONE_WEBSITE, { path: EXISTING_POST, ...OTHER_REPO }, { ...BLOGGER, github });

    assert.deepStrictEqual(answerOf(run), { code: 200, body: { path: EXISTING_POST, target: 'web', deleted: true, deployDispatched: true } }, 'the answer names neither repo');
    assert.ok(run.calls.some(isTexts), 'the texts were read');
    assert.deepStrictEqual(reposOf(run.calls), ['Acme-Org/acme-omega']);
  });

  const DATA_FILE = 'src/assets/data/authors.json';

  for (const [named, file, data] of [
    ['the list of the posts, their texts included', 'admin/posts/get.js', {}],
    ['the read of one post', 'admin/posts/get.js', { path: EXISTING_POST }],
    ['the read of a file', 'admin/repo/content/get.js', { path: DATA_FILE }],
    ['the delete of a file', 'admin/repo/content/delete.js', { path: DATA_FILE }],
  ]) {
    test(named, async () => {
      const files = { [EXISTING_POST]: postFile(), [`targets/web/${DATA_FILE}`]: '{}', 'targets/web/package.json': '{}' };
      const github = githubRepo({ main: files, [SNAPSHOT_REF]: files });
      const { sent, calls } = await runAgainst(file, ONE_WEBSITE, { ...data, ...OTHER_REPO }, { ...BLOGGER, github, env: DEPLOYED });

      assert.strictEqual(sent.code, 200, `it should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
      assert.deepStrictEqual(reposOf(calls), ['Acme-Org/acme-omega']);
    });
  }
});

test('no route file loads a GitHub client of its own: the pinned one comes from helpers/site-files', () => {
  for (const file of fs.readdirSync(ROUTES_DIR, { recursive: true })) {
    if (file.endsWith('.js')) require(path.join(ROUTES_DIR, file));
  }

  assert.notStrictEqual(routeLoads.length, 0, 'the loads were seen');
  assert.deepStrictEqual(routeLoads.filter(({ specifier }) => specifier === '@octokit/rest'), []);
});
