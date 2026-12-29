/**
 * Test: GET and DELETE /admin/repo/content, and the path all three file routes take
 *
 * One file of a website is read as it stands, or leaves the repo on each branch that holds it.
 * Nothing in a request reaches a file outside the website's own folder. The real routes run
 * against a repo in memory (_github-repo.js).
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertError } = require('@omega.js/backend/test');
const { BLOGGER_USER, DEPLOYED, ONE_WEBSITE, TWO_WEBSITES, answerOf, runAgainst } = require('../../../lib/_cms-target-harness.js');
const { isBuild, isWrite, refuse, cutShort, githubRepo } = require('../../../lib/_github-repo.js');
const { SNAPSHOT_REF } = require('../../../../dist/vendor/devkit/deploy.js');

const BRANCHES = ['main', SNAPSHOT_REF];

/** The file of a case, from the website's folder and from the root of the repo. */
const FILE = 'src/assets/data/authors.json';
const REPO_FILE = `targets/web/${FILE}`;

/** Its text: accents, letters of three bytes, and both kinds of line end. */
const TEXT = '{\n  "name": "Zoë Ångström",\r\n\t"city": "東京"\n}';

/** What the brand's repo holds beside it. */
const REST = {
  'README.md': 'The brand.',
  'targets/web/package.json': '{}',
  'targets/web/src/assets/data/authors.json.bak': 'An older one.',
  'targets/web/src/assets/data/teams.json': '[]',
  'targets/backend/package.json': '{ "name": "backend" }',
};
const FILES = { ...REST, [REPO_FILE]: TEXT };

/** A repo that holds these files on both branches. */
const onBoth = (files) => githubRepo({ main: files, [SNAPSHOT_REF]: files });

/** Each of the three routes on one file of the brand's one website, as an admin and on a deployed backend unless a case says otherwise. */
const route = (file, data) => (repo, path, options) => runAgainst(`admin/repo/content/${file}`, ONE_WEBSITE, { path, ...data }, { github: repo, env: DEPLOYED, ...options });
const readFile = route('get.js');
const writeFile = route('post.js', { content: 'Written' });
const deleteFile = route('delete.js');

/** Assert that each of these branches holds exactly these files. */
function assertHolds(repo, files, branches = BRANCHES) {
  for (const branch of branches) assert.deepStrictEqual(repo.files(branch), files, `on ${branch}`);
}

describe('GET /admin/repo/content: one file of a website', () => {
  test('its content is what stands in the repo, letter for letter', async () => {
    const repo = githubRepo({ main: FILES, [SNAPSHOT_REF]: { ...FILES, [REPO_FILE]: 'What an older deploy sent' } });

    assert.deepStrictEqual(answerOf(await readFile(repo, FILE)), {
      code: 200,
      body: { success: true, file: { path: FILE, repoPath: REPO_FILE, target: 'web', sha: repo.shaOf('main', REPO_FILE), size: Buffer.byteLength(TEXT), content: TEXT } },
    });
  });

  test('a file that is not there is a 404', async () => {
    for (const path of ['src/assets/data/nobody.json', 'src/assets/data/authors']) {
      assert.deepStrictEqual(answerOf(await readFile(onBoth(FILES), path)), { code: 404, body: 'File not found' }, path);
    }
  });

  test('a folder, a file over 1 MB and one that is no text are each a 400 that says which', async () => {
    const repo = githubRepo({ main: {
      ...FILES,
      'targets/web/src/large.txt': 'x'.repeat(1_500_000),
      // The first bytes of a PNG
      'targets/web/src/picture.png': Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
      // An é as Latin-1 writes it, which is no letter in UTF-8
      'targets/web/src/old.txt': Buffer.from('caf\xe9', 'latin1'),
    } });

    for (const [path, says] of [
      ['src/assets/data', 'Not a file'],
      ['src/large.txt', 'Over 1 MB'],
      ['src/picture.png', 'Not a text file'],
      ['src/old.txt', 'Not a text file'],
    ]) {
      assert.deepStrictEqual(answerOf(await readFile(repo, path)), { code: 400, body: `${says}: ${path}` });
    }
  });
});

describe('DELETE /admin/repo/content: one file leaves the repo', () => {
  const DELETED = { code: 200, body: { success: true, deleted: FILE, repoPath: REPO_FILE, target: 'web' } };

  test('one commit on each branch takes it and nothing else, and no build is started', async () => {
    const repo = onBoth(FILES);
    const heads = BRANCHES.map(repo.head);
    const run = await deleteFile(repo, FILE);

    assert.deepStrictEqual(answerOf(run), DELETED);
    assertHolds(repo, REST);
    assert.deepStrictEqual(
      BRANCHES.map(repo.tip).map(({ message, parents }) => ({ message, parents })),
      heads.map((head) => ({ message: `📦 admin/repo/content:delete ${REPO_FILE}`, parents: [head] })),
      'each on top of what the branch held',
    );
    assert.deepStrictEqual(run.calls.filter(isBuild), []);
    assert.deepStrictEqual(run.events, [['admin/repo/content', { action: 'delete' }]]);
  });

  test('a file on one branch alone goes from there, and the other branch gets no commit', async () => {
    for (const [holding, other] of [BRANCHES, [...BRANCHES].reverse()]) {
      const repo = githubRepo({ [holding]: FILES, [other]: REST });
      const head = repo.head(other);

      assert.deepStrictEqual(answerOf(await deleteFile(repo, FILE)), DELETED, `on ${holding} alone`);
      assertHolds(repo, REST);
      assert.strictEqual(repo.head(other), head);
    }
  });

  test('a file on neither branch is a 404, and nothing is written or counted', async () => {
    const repo = onBoth(REST);
    const run = await deleteFile(repo, FILE);

    assert.deepStrictEqual(answerOf(run), { code: 404, body: 'File not found' });
    assert.deepStrictEqual([run.calls.filter(isWrite), run.events], [[], []]);
  });

  test('a folder is no file, so what is in it stays, and so does a file whose name only starts the same', async () => {
    const repo = onBoth(FILES);

    for (const path of ['src/assets/data', 'src/assets/data/', 'src/assets/data/authors']) {
      const run = await deleteFile(repo, path);

      assert.ok([400, 404].includes(run.sent.code), `${path}: ${run.sent.code} ${JSON.stringify(run.sent.body)}`);
      assert.deepStrictEqual(run.calls.filter(isWrite), [], path);
    }
  });

  test('of two websites, the file goes from the named one alone', async () => {
    const files = { ...FILES, [`targets/community/${FILE}`]: TEXT };
    const repo = onBoth(files);
    const run = await runAgainst('admin/repo/content/delete.js', TWO_WEBSITES, { path: FILE, target: 'community' }, { github: repo, env: DEPLOYED });

    assert.deepStrictEqual(answerOf(run), { code: 200, body: { ...DELETED.body, repoPath: `targets/community/${FILE}`, target: 'community' } });
    assertHolds(repo, FILES);
  });

  for (const [named, env] of Object.entries({
    'a testing run': { OMEGA_ENVIRONMENT: 'testing', TEST_EXTENDED_MODE: undefined },
    'a development one': { OMEGA_ENVIRONMENT: 'development' },
  })) {
    // What it deletes in a brand's folder is local.test.js's: this backend has none above it
    test(`${named} deletes nothing: a 500, and GitHub is never asked`, async () => {
      const run = await deleteFile(onBoth(FILES), FILE, { env: { ...env, GCLOUD_PROJECT: undefined } });

      assert.deepStrictEqual(answerOf(run), { code: 500, body: 'No brand folder above this backend: a local run keeps a website\'s files in it' });
      assert.deepStrictEqual(run.calls, []);
    });
  }
});

describe('The path of the three file routes', () => {
  const INVALID = 'Invalid path: it must stay inside targets/web';

  for (const [method, run] of Object.entries({ GET: readFile, POST: writeFile, DELETE: deleteFile })) {
    test(`${method}: one that leaves the website's folder, or has an empty part, is a 400, and GitHub is never asked`, async () => {
      for (const path of ['../backend/package.json', 'src/../../backend/package.json', '/src/x.json', 'src//x.json']) {
        const { sent, calls } = await run(onBoth(FILES), path);

        assert.deepStrictEqual([answerOf({ sent }), calls], [{ code: 400, body: INVALID }, []], path);
      }

      const { sent, calls } = await run(onBoth(FILES), '');

      assert.deepStrictEqual([sent.code, calls], [400, []], 'an empty path');
    });
  }
});

describe('/admin/repo/content: who may ask, and what a failure says', () => {
  const BOTH = { GET: readFile, DELETE: deleteFile };

  for (const [method, run] of Object.entries(BOTH)) {
    test(`${method}: a blogger may, as an admin may`, async () => {
      const { sent } = await run(onBoth(FILES), FILE, { user: BLOGGER_USER });

      assert.strictEqual(sent.code, 200, JSON.stringify(sent.body));
    });

    // Refused before GitHub is asked, so this one goes through the run's own backend
    test(`${method}: nobody signed in is a 401, and a user with no role a 403`, async () => {
      const { http } = await emulator();
      const verb = method.toLowerCase();

      assertError(await http.as('none')[verb]('omega/admin/repo/content', { path: FILE }), 401, 'nobody');
      assertError(await http.as('basic')[verb]('omega/admin/repo/content', { path: FILE }), 403, 'a user');
    });
  }

  for (const [method, run] of Object.entries({ ...BOTH, POST: writeFile })) {
    test(`${method}: whatever GitHub refuses to read is a 500 with its reason, never a file that is not there`, async () => {
      for (const status of [401, 403, 500]) {
        const repo = onBoth(FILES);
        repo.on((call) => !isWrite(call), refuse(status, `GitHub said ${status}`));
        const answered = await run(repo, FILE);
        const { code, body } = answerOf(answered);

        assert.strictEqual(code, 500, `a ${status}: ${JSON.stringify(body)}`);
        assert.ok(body.includes(`GitHub said ${status}`), body);
        assert.deepStrictEqual(answered.calls.filter(isWrite), []);
      }
    });
  }

  test('DELETE: a list GitHub cut short is a 500 that says so, never a file that is not there, and nothing is deleted', async () => {
    const repo = onBoth(FILES);
    repo.on((call) => call.method === 'GET' && call.url.includes('/git/trees/'), cutShort);
    const run = await deleteFile(repo, FILE);
    const { code, body } = answerOf(run);

    assert.strictEqual(code, 500, JSON.stringify(body));
    assert.match(body, /^GitHub cut the list of \S+ short/);
    assert.deepStrictEqual(run.calls.filter(isWrite), []);
  });
});
