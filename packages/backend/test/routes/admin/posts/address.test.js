/**
 * Test: an address of a website belongs to one post
 *
 * Two files of one address stop every build of the website. So a create, and a file written by
 * its path, ask who has the address before anything is written, on each branch, and a read or an
 * edit of an address two files have already names both. The same post sent again by the same id
 * is no second one.
 *
 * The real routes run on a deployed instance, against a repo in memory (_github-repo.js). A
 * backend that is not deployed is local.test.js's.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const {
  ONE_WEBSITE,
  PICTURE_HOST,
  POST_SETTINGS,
  TWO_WEBSITES,
  answerOf,
  postFile,
  runAgainst,
  deleteAgainst,
} = require('../../../lib/_cms-target-harness.js');
const { cutShort, githubRepo, isBuild, isWrite, listOf, moveOf, pictureOf, refuse } = require('../../../lib/_github-repo.js');
const { SNAPSHOT_REF } = require('../../../../dist/vendor/devkit/deploy.js');

const BRANCHES = ['main', SNAPSHOT_REF];
const POSTS = 'targets/web/src/_posts';
const ADDRESS = 'https://acme.com/blog/a-post';

/** The post that has the address, where a create of the harness's own day would put it, with its id. */
const POST = `${POSTS}/2026/guest/2026-01-14-a-post.md`;

/** The folder of its pictures. */
const FOLDER = 'targets/web/src/assets/images/blog/post-1234';

/** A request six days on. */
const LATER = { now: '2026-01-21T12:00:00.000Z' };

/** What the website holds beside it. */
const REST = {
  'README.md': 'The brand.',
  [`${POSTS}/2026/guest/2026-01-10-b-post.md`]: postFile({ title: 'B Post', id: 9999 }),
};

/** A repo that holds the rest of the website and these files on both branches. */
const holding = (files = {}) => githubRepo({ main: { ...REST, ...files }, [SNAPSHOT_REF]: { ...REST, ...files } });

/** Make a post of that address, with the harness's settings and an author of its own. */
const createPost = (repo, data, options) => runAgainst('admin/posts/post.js', ONE_WEBSITE, { ...POST_SETTINGS, author: 'ada', ...data }, { github: repo, ...options });

/** The refusal that names the post at this path. */
const takenBy = (path) => ({ code: 409, body: `A post has the address /blog/a-post already: ${path}. Choose another address, or change that post.` });

/** What a run was answered, which must be a 200. */
function succeeded(run) {
  const { code, body } = answerOf(run);

  assert.strictEqual(code, 200, JSON.stringify(body));

  return body;
}

/** Assert that a run is refused in these words, and that no branch has a commit of it. */
async function assertRefused(repo, run, answer) {
  const heads = BRANCHES.map(repo.head);

  assert.deepStrictEqual(answerOf(await run()), answer);
  assert.deepStrictEqual(BRANCHES.map(repo.head), heads);
}

describe('POST /admin/posts: an address a post has is refused, and the answer names that post', () => {
  for (const [named, path] of [
    ['made on another day', POST],
    ['in another folder', `${POSTS}/2026/tech/2026-01-14-a-post.md`],
    ['in an older year', `${POSTS}/2025/guest/2025-12-30-a-post.md`],
    ['that is an .html file', POST.replace('.md', '.html')],
    ['with no date in its name', `${POSTS}/a-post.md`],
  ]) {
    test(`one ${named}, before a picture is downloaded`, async () => {
      const repo = holding({ [path]: postFile() });

      await assertRefused(repo, () => createPost(repo, { id: 5678 }, LATER), takenBy(path));
      assert.deepStrictEqual(repo.pictures, []);
    });
  }

  test('one on the deploy branch alone, and the default branch stays without it', async () => {
    const repo = githubRepo({ main: REST, [SNAPSHOT_REF]: { ...REST, [POST]: postFile() } });

    await assertRefused(repo, () => createPost(repo, { id: 5678 }, LATER), takenBy(POST));
  });

  test('one that lands while the pictures are downloaded', async () => {
    const theirs = `${POSTS}/2026/tech/2026-01-15-a-post.md`;
    const repo = holding();
    const deployed = repo.head(SNAPSHOT_REF);
    repo.on(pictureOf('photo-1'), (answer) => {
      repo.push('main', { [theirs]: postFile({ id: 5678 }) });

      return answer();
    });

    assert.deepStrictEqual(answerOf(await createPost(repo)), takenBy(theirs));
    assert.strictEqual(repo.tip('main').message, 'Somebody else, on main');
    assert.strictEqual(repo.head(SNAPSHOT_REF), deployed);
  });

  // On that same day the second one would stand at the very path of the first
  for (const [named, id] of [['no id', undefined], ['another id', 5678]]) {
    test(`one of the same day, for a call with ${named}`, async () => {
      const repo = holding({ [POST]: postFile() });

      await assertRefused(repo, () => createPost(repo, { id }), takenBy(POST));
    });
  }

  test('of two websites each has a post of the address', async () => {
    const community = POST.replace('/web/', '/community/');
    const repo = holding({ [POST]: postFile() });
    const { path } = succeeded(await runAgainst('admin/posts/post.js', TWO_WEBSITES, { ...POST_SETTINGS, target: 'community' }, { github: repo }));

    assert.strictEqual(path, community);
    for (const branch of BRANCHES) assert.deepStrictEqual([POST, community].map((file) => file in repo.files(branch)), [true, true], `on ${branch}`);
  });
});

describe('POST /admin/posts: the same post sent again by its id', () => {
  /** What a caller goes by in the answer of a create. */
  const toldOf = ({ path, url, id, deployDispatched }) => ({ path, url, id, deployDispatched });

  test('on another day it is answered as the first time and built, it is there once, and a text changed meanwhile stays', async () => {
    const repo = holding();
    const first = succeeded(await createPost(repo));
    for (const branch of BRANCHES) repo.push(branch, { [POST]: postFile().replace('The body of the post.', 'A text changed meanwhile.') });
    const [heads, files] = [repo.head, repo.files].map((read) => BRANCHES.map(read));

    const run = await createPost(repo, {}, LATER);

    assert.deepStrictEqual(toldOf(first), { path: POST, url: 'a-post', id: 1234, deployDispatched: true });
    assert.deepStrictEqual(toldOf(succeeded(run)), toldOf(first));
    assert.strictEqual(run.calls.filter(isBuild).length, 1);
    assert.deepStrictEqual([BRANCHES.map(repo.head), BRANCHES.map(repo.files)], [heads, files]);
  });

  test('with corrected words it says that the post was there and answers the text that is stored, and its header picture may be gone by then', async () => {
    const repo = holding();
    const first = succeeded(await createPost(repo, { body: 'The first words.' }));
    const files = BRANCHES.map(repo.files);
    repo.on(pictureOf('photo-1'), refuse(404, 'Not Found'));

    const again = succeeded(await createPost(repo, { body: 'The corrected words.' }));

    assert.deepStrictEqual([first, again].map(({ existed = false, body }) => ({ existed, body })), [
      { existed: false, body: 'The first words.' },
      { existed: true, body: 'The first words.' },
    ]);
    assert.deepStrictEqual(BRANCHES.map(repo.files), files);
  });

  for (const [named, body, gone] of [
    ['a picture without words', `![](${PICTURE_HOST}photo-2)`, []],
    ['a picture that is gone since, as the header is', `![A cat](${PICTURE_HOST}photo-2)`, ['photo-1', 'photo-2']],
  ]) {
    test(`after a first try that reached the default branch alone, the deploy branch gets its text and pictures with no download, for a text with ${named}`, async () => {
      const repo = holding();
      const leave = repo.on(moveOf(SNAPSHOT_REF), refuse(500, 'GitHub is down'));
      assert.strictEqual(answerOf(await createPost(repo, { body })).code, 500);
      leave();
      const [head, files, asked] = [repo.head('main'), repo.files('main'), repo.pictures.length];
      const [, picture] = /@post\/([^)]+)\)/.exec(files[POST]) || [];
      assert.deepStrictEqual([`${FOLDER}/${picture}` in files, POST in repo.files(SNAPSHOT_REF)], [true, false], 'the premise');
      gone.forEach((name) => repo.on(pictureOf(name), refuse(404, 'Not Found')));

      assert.strictEqual(succeeded(await createPost(repo, { body }, LATER)).path, POST);
      assert.strictEqual(repo.head('main'), head);
      assert.deepStrictEqual(repo.files(SNAPSHOT_REF), files);
      assert.strictEqual(repo.pictures.length, asked);
    });
  }
});

describe('POST /admin/posts: what is no address, and a list that cannot say', () => {
  for (const url of ['日本語', 'blog/ !?']) {
    test(`${url} leaves nothing of it: a 400 before a picture is downloaded`, async () => {
      const repo = holding();

      await assertRefused(repo, () => createPost(repo, { url }), { code: 400, body: 'The address has nothing left in it: send a url with some of a to z or 0 to 9' });
      assert.deepStrictEqual(repo.pictures, []);
    });
  }

  test('a list of the posts that GitHub cut short is a 500, and nothing is written', async () => {
    const repo = holding();
    repo.on(listOf(POSTS), cutShort);
    const run = await createPost(repo);

    assert.strictEqual(run.sent.code, 500, JSON.stringify(run.sent.body));
    assert.ok(run.sent.body.includes(`GitHub cut the list of ${POSTS} short`), run.sent.body);
    assert.deepStrictEqual(run.calls.filter(isWrite), []);
  });

  for (const [named, code, data, options] of [
    ['nobody signed in', 401, {}, { user: { authenticated: false, roles: {} } }],
    ['a user who is neither admin nor blogger', 403, {}, { user: { authenticated: true, roles: { admin: false, blogger: false } } }],
    ['a website the brand does not have', 400, { target: 'blog' }, {}],
  ]) {
    test(`${named} is a ${code} that says nothing of the post there, and GitHub is never asked`, async () => {
      const run = await createPost(holding({ [POST]: postFile() }), data, options);

      assert.strictEqual(run.sent.code, code, JSON.stringify(run.sent.body));
      assert.ok(!run.sent.body.includes(POST), run.sent.body);
      assert.deepStrictEqual(run.calls, []);
    });
  }

  test('a free address with deploy: false is written on both branches, and no build is started', async () => {
    const repo = holding();
    const run = await createPost(repo, { deploy: false });

    assert.strictEqual('deployDispatched' in succeeded(run), false);
    assert.deepStrictEqual(BRANCHES.map((branch) => POST in repo.files(branch)), [true, true]);
    assert.deepStrictEqual(run.calls.filter(isBuild), []);
  });
});

describe('POST /admin/repo/content: the file of a post', () => {
  const writeFile = (repo, path) => runAgainst('admin/repo/content/post.js', ONE_WEBSITE, { path, content: 'Written' }, { github: repo });

  test('one whose address another post has is a 409 that names that post', async () => {
    const repo = holding({ [POST]: postFile() });

    await assertRefused(repo, () => writeFile(repo, 'src/_posts/2026/tech/2026-01-20-a-post.md'), takenBy(POST));
  });

  for (const [named, path] of [
    ['the file of the post that has the address', 'src/_posts/2026/guest/2026-01-14-a-post.md'],
    ['a post of a free address', 'src/_posts/2026/guest/2026-01-20-c-post.md'],
    ['a file that is no post', 'src/_data/authors.json'],
  ]) {
    test(`${named} is written on both branches`, async () => {
      const repo = holding({ [POST]: postFile() });
      succeeded(await writeFile(repo, path));

      for (const branch of BRANCHES) assert.strictEqual(repo.files(branch)[`targets/web/${path}`], 'Written', `on ${branch}`);
    });
  }
});

describe('An address two files have already', () => {
  test('a read and an edit are each a 409 that names both, both stay, and after a delete of one the edit works', async () => {
    const other = `${POSTS}/2025/tech/2025-06-01-a-post.md`;
    const files = { [POST]: postFile(), [other]: postFile({ title: 'The other', id: 5678 }) };
    const repo = holding(files);
    const read = () => runAgainst('content/posts/get.js', ONE_WEBSITE, { url: ADDRESS }, { github: repo });
    const edit = () => runAgainst('admin/posts/put.js', ONE_WEBSITE, { url: ADDRESS, body: 'The new words.' }, { github: repo });

    for (const [named, run] of Object.entries({ read, edit })) {
      const { code, body } = answerOf(await run());

      assert.strictEqual(code, 409, `the ${named}: ${JSON.stringify(body)}`);
      assert.match(body, /^2 posts have the address \/blog\/a-post: /);
      assert.deepStrictEqual([POST, other].filter((path) => !body.includes(path)), [], body);
    }
    for (const branch of BRANCHES) assert.deepStrictEqual(repo.files(branch), { ...REST, ...files }, `on ${branch}`);

    succeeded(await deleteAgainst(ONE_WEBSITE, { path: other }, { github: repo }));
    succeeded(await edit());
    for (const branch of BRANCHES) assert.deepStrictEqual(repo.files(branch), { ...REST, [POST]: postFile().replace('The body of the post.', 'The new words.') }, `on ${branch}`);
  });
});
