/**
 * Test: POST /admin/repo/content
 * What the endpoint refuses, over the run's own backend, and on the extended lane its writes
 * on the real GitHub, in the live repo alone (_live-repo.js).
 */
const { Octokit } = require('@octokit/rest');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertError, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { ONE_WEBSITE, cmsOmega, writeAgainst } = require('../../../lib/_cms-target-harness.js');
const { LIVE_BRANCHES, seedLiveRepo } = require('../../../lib/_live-repo.js');

/**
 * Write each file through the content route, then wait until both branches hold it.
 * @param {object} t - The case
 * @param {object} live - What seedLiveRepo() answered
 * @param {Object<string, string>} files - `{ path: text }`, each path from the website's folder
 */
async function writeToBoth(t, { brand, github, read }, files) {
  const omega = await cmsOmega(ONE_WEBSITE, brand);

  for (const [path, content] of Object.entries(files)) {
    const { sent } = await writeAgainst(omega, { path, content }, { github });

    assert.strictEqual(sent.code, 200, `the write should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
  }

  for (const branch of LIVE_BRANCHES) {
    for (const [path, content] of Object.entries(files)) {
      await t.waitFor(async () => assert.strictEqual(String(await read(`targets/web/${path}`, branch)), content, `${path} on ${branch || 'the default branch'}`), { timeout: SPAWN_TIMEOUT, interval: 1000 });
    }
  }
}

describe('Admin write content to GitHub repo', { skip: !process.env.TEST_EXTENDED_MODE ? 'TEST_EXTENDED_MODE env var not set (skipping GitHub write tests)' : false }, () => {
  test('a file an earlier run left on both branches is gone once the repo is seeded', async (t) => {
    await writeToBoth(t, await seedLiveRepo(), { '_test/left-behind.txt': 'What a cut-off run left.' });

    const { brand, repo } = await seedLiveRepo({ 'targets/web/_test/own.txt': 'The case\'s own file.' });
    const octokit = new Octokit({ auth: process.env.GH_TOKEN });

    for (const branch of LIVE_BRANCHES) {
      await t.waitFor(async () => {
        const { data } = await octokit.rest.git.getTree({ owner: brand.owner, repo, tree_sha: branch || 'HEAD', recursive: '1' });

        assert.deepStrictEqual(data.tree.filter(({ type }) => type === 'blob').map((file) => file.path), ['README.md', 'targets/web/_test/own.txt'], `on ${branch || 'the default branch'}`);
      }, { timeout: SPAWN_TIMEOUT, interval: 1000 });
    }
  });

  test('a third branch an earlier run left is gone once the repo is seeded', async (t) => {
    const { brand, repo } = await seedLiveRepo();
    const octokit = new Octokit({ auth: process.env.GH_TOKEN });
    const at = { owner: brand.owner, repo };
    const branches = async () => (await octokit.rest.repos.listBranches(at)).data.map(({ name }) => name).sort();
    const { default_branch: main } = (await octokit.rest.repos.get(at)).data;
    const two = LIVE_BRANCHES.map((branch) => branch || main).sort();
    const { data: head } = await octokit.rest.repos.getBranch({ ...at, branch: main });

    await octokit.rest.git.createRef({ ...at, ref: 'refs/heads/left-behind', sha: head.commit.sha });
    await t.waitFor(async () => assert.deepStrictEqual(await branches(), [...two, 'left-behind'].sort()), { timeout: SPAWN_TIMEOUT, interval: 1000 });

    await seedLiveRepo();

    await t.waitFor(async () => assert.deepStrictEqual(await branches(), two), { timeout: SPAWN_TIMEOUT, interval: 1000 });
  });

  test('two files written one after the other are both on both branches', async (t) => {
    await writeToBoth(t, await seedLiveRepo(), { '_test/first.txt': 'The first file.', '_test/second.txt': 'The second file.' });
  });
});

// Refused before anything reaches GitHub, so these run in every mode
describe('Admin write repo content: what it refuses', () => {
  test('missing-path-rejected', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/repo/content', {
      content: 'Test content',
    });

    assertError(response, 400, 'Missing path should return 400');
  });

  test('missing-content-rejected', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/repo/content', {
      path: '_test/backend-test-file.txt',
    });

    assertError(response, 400, 'Missing content should return 400');
  });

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
