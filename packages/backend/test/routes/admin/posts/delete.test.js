/**
 * Test: DELETE /admin/posts
 *
 * A post leaves the repo in one commit on each branch that holds it, its file and its own
 * pictures together, and nothing else is touched: not a picture another post uses, and no
 * file outside. So a case compares every file each branch is left with, not only those that go.
 *
 * The real route runs on a deployed instance, against a repo in memory (_github-repo.js).
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertError } = require('@omega.js/backend/test');
const { ONE_WEBSITE, TWO_WEBSITES, answerOf, postFile, runAgainst, deleteAgainst } = require('../../../lib/_cms-target-harness.js');
const {
  headOf,
  moveOf,
  listOf,
  isTexts,
  isBuild,
  isWrite,
  textsOf,
  refuse,
  cutShort,
  githubRepo,
} = require('../../../lib/_github-repo.js');
const { SNAPSHOT_REF } = require('../../../../dist/vendor/devkit/deploy.js');

const BRANCHES = ['main', SNAPSHOT_REF];
const POSTS = 'targets/web/src/_posts';
const IMAGES = 'targets/web/src/assets/images/blog';

/** The post a case deletes, with the id 1234 unless it says otherwise. */
const POST = `${POSTS}/2026/guest/2026-01-14-a-post.md`;
/** Another post, in another year's folder. */
const OTHER = `${POSTS}/2025/tech/2025-06-01-another-post.md`;

/** What the brand's repo holds beside its posts and their pictures. */
const REST = {
  'README.md': 'The brand.',
  'targets/web/src/pages/index.md': 'The home page.',
  'targets/web/src/assets/images/team/ada.jpg': 'A picture of a person',
  'targets/backend/src/index.js': 'The backend.',
};

/** The two pictures of a post, in the folder of its id. */
const picturesOf = (id) => ({
  [`${IMAGES}/post-${id}/a-post.jpg`]: `The main picture of ${id}`,
  [`${IMAGES}/post-${id}/inline.jpg`]: `The picture in the text of ${id}`,
});

/** The repo a case starts from: the post and its pictures, with the rest of the brand. */
const FILES = { ...REST, [POST]: postFile(), ...picturesOf(1234) };

/** What the route answers when it took the post away and started the build. */
const DELETED = { code: 200, body: { path: POST, target: 'web', deleted: true, deployDispatched: true } };

/** A repo that holds these files on both branches. */
const onBoth = (files) => githubRepo({ main: files, [SNAPSHOT_REF]: files });

/** These files, without some of them. */
const without = (files, ...gone) => Object.fromEntries(Object.entries(files).filter(([file]) => !gone.includes(file)));

/** `without()`, for a post that takes its pictures with it. */
const withoutPost = (files) => without(files, POST, ...Object.keys(picturesOf(1234)));

/** Delete the post at a path from a repo of the brand's one website. */
const deletePost = (repo, path = POST, options) => deleteAgainst(ONE_WEBSITE, { path }, { github: repo, ...options });

/** Assert that each of these branches holds exactly these files. */
function assertHolds(repo, files, branches = BRANCHES) {
  for (const branch of branches) assert.deepStrictEqual(repo.files(branch), files, `on ${branch}`);
}

describe('DELETE /admin/posts: the post and its pictures leave both branches', () => {
  test('one commit on each branch takes the file and both pictures, and the website is built', async () => {
    const repo = onBoth(FILES);
    const heads = BRANCHES.map(repo.head);
    const run = await deletePost(repo);

    assert.deepStrictEqual(answerOf(run), DELETED);
    assertHolds(repo, REST);
    assert.deepStrictEqual(
      BRANCHES.map(repo.tip).map(({ message, parents }) => ({ message, parents })),
      heads.map((head) => ({ message: `📦 admin/posts:delete ${POST}`, parents: [head] })),
      'each on top of what the branch held',
    );
    assert.deepStrictEqual(
      run.calls.filter(isBuild).map(({ url, body }) => [url.split('/actions/workflows/')[1], body.ref]),
      [['web-build.yml/dispatches', SNAPSHOT_REF]],
    );
    assert.deepStrictEqual(run.events, [['admin/posts', { action: 'delete' }]]);
  });

  test('the same call again changes nothing, builds nothing and counts nothing', async () => {
    const repo = onBoth(FILES);
    await deletePost(repo);
    const heads = BRANCHES.map(repo.head);
    const run = await deletePost(repo);

    assert.deepStrictEqual(answerOf(run), { code: 200, body: { path: POST, target: 'web', deleted: false } });
    assert.deepStrictEqual(BRANCHES.map(repo.head), heads);
    assert.deepStrictEqual(run.calls.filter(isWrite), []);
    assert.deepStrictEqual(run.events, []);
  });

  test('a post on the deploy branch alone goes from there, and the default branch gets no commit', async () => {
    const repo = githubRepo({ main: REST, [SNAPSHOT_REF]: FILES });
    const head = repo.head('main');

    assert.deepStrictEqual(answerOf(await deletePost(repo)), DELETED);
    assert.strictEqual(repo.head('main'), head);
    assertHolds(repo, REST);
  });

  test('with no deploy branch yet the post goes from the default one, and no build is started', async () => {
    const repo = githubRepo({ main: FILES });

    assert.deepStrictEqual(answerOf(await deletePost(repo)), { code: 200, body: { ...DELETED.body, deployDispatched: false } });
    assertHolds(repo, REST, ['main']);
  });

  test('a post with no picture folder goes alone, and no other post is read for it', async () => {
    const files = { ...REST, [POST]: postFile(), [OTHER]: postFile({ title: 'Another Post' }) };
    const repo = onBoth(files);
    const run = await deletePost(repo);

    assert.deepStrictEqual(answerOf(run), DELETED);
    assertHolds(repo, without(files, POST));
    assert.deepStrictEqual(run.calls.filter(isTexts).flatMap(textsOf).filter((sha) => sha === repo.shaOf('main', OTHER)), []);
  });

  test('deploy: false deletes from both branches, starts no build and says nothing of one', async () => {
    const repo = onBoth(FILES);
    const run = await deleteAgainst(ONE_WEBSITE, { path: POST, deploy: false }, { github: repo });

    assert.deepStrictEqual(answerOf(run), { code: 200, body: { path: POST, target: 'web', deleted: true } });
    assertHolds(repo, REST);
    assert.deepStrictEqual(run.calls.filter(isBuild), []);
  });

  test('a build GitHub refuses to start is told, and the post is deleted all the same', async () => {
    const repo = onBoth(FILES);
    repo.on(isBuild, refuse(403, 'Resource not accessible by personal access token'));

    assert.deepStrictEqual(answerOf(await deletePost(repo)), { code: 200, body: { ...DELETED.body, deployDispatched: false } });
    assertHolds(repo, REST);
  });

  test('every post the list answers goes by the path it has there: an .html one, one with no date and one with dots in its name too', async () => {
    const page = POST.replace('a-post.md', 'a-page.html');
    const undated = `${POSTS}/about-us.md`;
    const dotted = `${POSTS}/2026/guest/2026-01-13-and-then...md`;
    const others = Object.fromEntries([page, undated, dotted].map((path, index) => [path, postFile({ title: `Post ${index}`, id: 5678 + index })]));
    const repo = onBoth({ ...FILES, ...others, ...picturesOf(5678) });
    const { posts } = answerOf(await runAgainst('admin/posts/get.js', ONE_WEBSITE, {}, { github: repo })).body;
    const paths = posts.map(({ path }) => path);

    assert.deepStrictEqual([...paths].sort(), [POST, page, undated, dotted].sort());

    for (const path of paths) {
      assert.deepStrictEqual(answerOf(await deletePost(repo, path)), { code: 200, body: { ...DELETED.body, path } });
    }

    assertHolds(repo, REST);
  });
});

describe('DELETE /admin/posts: a picture folder another post uses stays', () => {
  for (const [named, text] of [
    ['another post with the same id', postFile({ title: 'Another Post' })],
    ['another post that writes the id in quotes', postFile({ title: 'Another Post', id: '"1234"' })],
    // One text is one file to git, so the two have the same sha
    ['a copy of the post, letter for letter', postFile()],
    ['another post saved with the line ends of Windows', postFile({ title: 'Another Post' }).replaceAll('\n', '\r\n')],
  ]) {
    test(`${named} keeps it on both branches, until that one is deleted too`, async () => {
      const files = { ...FILES, [OTHER]: text };
      const repo = onBoth(files);

      assert.deepStrictEqual(answerOf(await deletePost(repo)), DELETED);
      assertHolds(repo, without(files, POST));

      assert.deepStrictEqual(answerOf(await deletePost(repo, OTHER)), { code: 200, body: { ...DELETED.body, path: OTHER } });
      assertHolds(repo, REST);
    });
  }

  test('another post that is an .html file keeps it too', async () => {
    const files = { ...FILES, [OTHER.replace('.md', '.html')]: postFile({ title: 'Another Post' }) };
    const repo = onBoth(files);

    assert.deepStrictEqual(answerOf(await deletePost(repo)), DELETED);
    assertHolds(repo, without(files, POST));
  });

  test('another post on the default branch alone keeps it there, and not on the deploy branch', async () => {
    const files = { ...FILES, [OTHER]: postFile({ title: 'Another Post' }) };
    const repo = githubRepo({ main: files, [SNAPSHOT_REF]: FILES });

    assert.deepStrictEqual(answerOf(await deletePost(repo)), DELETED);
    assertHolds(repo, without(files, POST), ['main']);
    assertHolds(repo, REST, [SNAPSHOT_REF]);
  });

  test('an id that only starts the same is another folder, which stays while this one goes', async () => {
    const files = { ...FILES, [OTHER]: postFile({ title: 'Another Post', id: 12345 }), ...picturesOf(12345) };
    const repo = onBoth(files);

    assert.deepStrictEqual(answerOf(await deletePost(repo)), DELETED);
    assertHolds(repo, withoutPost(files));
  });

  test('the last of 250 other posts keeps it, read 100 to a request and each file once', async () => {
    const others = Object.fromEntries(Array.from({ length: 250 }, (_, index) => [
      `${POSTS}/2025/guest/2025-06-01-post-${String(index).padStart(3, '0')}.md`,
      postFile({ title: `Post ${index}`, id: index === 249 ? 1234 : 5000 + index }),
    ]));
    const files = { ...FILES, ...others };
    const repo = onBoth(files);
    const run = await deletePost(repo);
    const requests = run.calls.filter(isTexts).map(textsOf);

    assert.deepStrictEqual(answerOf(run), DELETED);
    assertHolds(repo, without(files, POST));
    assert.deepStrictEqual(requests.filter((shas) => shas.length > 100), []);
    assert.strictEqual(new Set(requests.flat()).size, requests.flat().length, 'no file is asked for twice');
  });
});

describe('DELETE /admin/posts: a front matter that cannot be read', () => {
  // Texts that hold no id at all
  const NAMELESS = {
    'no front matter': 'The body of the post.',
    'a front matter that holds no post': '---\nlayout: page\n---\n\nThe body of the post.',
    'no post.id': '---\npost:\n  title: A Post\n---\n\nThe body of the post.',
    'a post.id with no value': '---\npost:\n  title: A Post\n  id:\n---\n\nThe body of the post.',
  };

  /** A front matter the website reads and `yaml` does not: a list with a hole in it. */
  const holed = (id) => postFile({ title: 'Another Post', id }).replace('tags: []', 'tags: [a, , b]');

  for (const [named, text] of Object.entries({
    ...NAMELESS,
    'a broken front matter': '---\npost:\n  title: "A Post\n  id: 1234\n---\n\nThe body of the post.',
    'a text above its front matter': `Intro\n${postFile()}`,
    // It would name a folder inside the pictures of the post 1234
    'a slash in its id': postFile({ id: '"1234/deep"' }),
  })) {
    test(`a post with ${named} goes without a picture, and the log names it`, async () => {
      // The folder of the id it does not say, and each folder a guess would find
      const files = Object.assign({ ...FILES, [POST]: text }, ...['1234/deep', 'undefined', 'null', '', 'a-post', '2026-01-14-a-post'].map(picturesOf));
      const repo = onBoth(files);
      const run = await deletePost(repo);

      assert.deepStrictEqual(answerOf(run), DELETED);
      assertHolds(repo, without(files, POST));
      assert.ok(run.logs.some((line) => line.includes(`no post.id in ${POST}`)), run.logs.join('\n'));
    });
  }

  for (const [named, text] of Object.entries({
    'a front matter YAML refuses': holed(1234),
    'a text above its front matter': `Intro\n${postFile({ title: 'Another Post' })}`,
  })) {
    test(`another post with ${named} keeps the pictures when it names the id, and the log names that post`, async () => {
      const files = { ...FILES, [OTHER]: text };
      const repo = onBoth(files);
      const run = await deletePost(repo);

      assert.deepStrictEqual(answerOf(run), DELETED);
      assertHolds(repo, without(files, POST));
      assert.ok(run.logs.some((line) => line.includes(OTHER)), run.logs.join('\n'));
    });
  }

  test('other posts nobody can read an id from, and that do not name this one, hold nothing back', async () => {
    const others = Object.fromEntries([...Object.values(NAMELESS), holed(5678), holed(12345)].map((text, index) => [`${POSTS}/2025/guest/2025-06-0${index + 1}-post.md`, text]));
    const files = { ...FILES, ...others };
    const repo = onBoth(files);

    assert.deepStrictEqual(answerOf(await deletePost(repo)), DELETED);
    assertHolds(repo, withoutPost(files));
  });

  test('a title with three dashes in it is read whole, so the pictures go', async () => {
    const repo = onBoth({ ...FILES, [POST]: postFile({ title: '"Foo --- Bar"' }) });

    assert.deepStrictEqual(answerOf(await deletePost(repo)), DELETED);
    assertHolds(repo, REST);
  });
});

describe('DELETE /admin/posts: nothing in the request reaches another file', () => {
  const INVALID = 'Invalid path: it must be a .md or .html file under targets/web/src/_posts/, as GET /admin/posts lists it';

  test('a path that is no post of the website is a 400, and GitHub is never asked', async () => {
    for (const path of [
      'README.md',
      'targets/web/src/pages/index.md',
      `${IMAGES}/post-1234/a-post.jpg`,
      'targets/community/src/_posts/2026/guest/2026-01-14-a-post.md',
      'targets/web/src/_posts-old/2026/guest/2026-01-14-a-post.md',
      'targets/web/src/_posts.md',
      `${POSTS}/../pages/index.md`,
      `${POSTS}/2026/../../../../community/src/_posts/2026/guest/2026-01-14-a-post.md`,
      POST.replace('.md', '.txt'),
      `/${POST}`,
    ]) {
      const run = await deleteAgainst(TWO_WEBSITES, { path, target: 'web' }, { github: onBoth(FILES) });

      assert.deepStrictEqual(answerOf(run), { code: 400, body: INVALID }, path);
      assert.deepStrictEqual(run.calls, [], path);
    }
  });

  test('a path no post has deletes neither the post of that name in another folder nor one with a longer name', async () => {
    const repo = onBoth(FILES);

    for (const path of [POST.replace('/guest/', '/tech/'), POST.replace('a-post.md', 'a-pos.md')]) {
      assert.deepStrictEqual(answerOf(await deletePost(repo, path)), { code: 200, body: { path, target: 'web', deleted: false } });
    }

    assertHolds(repo, FILES);
  });

  test('a folder named like a post is no post, and what is in it stays', async () => {
    const path = `${POSTS}/2026/guest/2026-01-02-notes.md`;
    const files = { ...FILES, [`${path}/one.md`]: postFile({ title: 'One', id: 1236 }) };
    const repo = onBoth(files);

    assert.deepStrictEqual(answerOf(await deletePost(repo, path)), { code: 200, body: { path, target: 'web', deleted: false } });
    assertHolds(repo, files);
  });

  test('an id, an address or a folder in the request names nothing: the pictures are those of the file\'s own id', async () => {
    const files = { ...FILES, [OTHER]: postFile({ title: 'Another Post', id: 5678 }), ...picturesOf(5678) };
    const repo = onBoth(files);
    const run = await deleteAgainst(ONE_WEBSITE, {
      path: POST,
      id: 5678,
      post: { id: 5678 },
      url: 'https://acme.com/blog/another-post',
      directory: `${POSTS}/2025/tech`,
    }, { github: repo });

    assert.deepStrictEqual(answerOf(run), DELETED);
    assertHolds(repo, withoutPost(files));
  });
});

// What each deletes in a brand's folder is local.test.js's: this backend has none above it
describe('DELETE /admin/posts: only a deployed backend asks GitHub', () => {
  for (const [named, env] of Object.entries({
    'a testing run': { OMEGA_ENVIRONMENT: 'testing', TEST_EXTENDED_MODE: undefined },
    'an extended testing run': { OMEGA_ENVIRONMENT: 'testing', TEST_EXTENDED_MODE: 'true' },
    'a development one': { OMEGA_ENVIRONMENT: 'development' },
  })) {
    test(`${named} answers a 500 and never asks GitHub`, async () => {
      const run = await deletePost(onBoth(FILES), POST, { env: { ...env, GCLOUD_PROJECT: undefined } });

      assert.deepStrictEqual(answerOf(run), { code: 500, body: 'No brand folder above this backend: a local run keeps a website\'s files in it' });
      assert.deepStrictEqual(run.calls, []);
    });
  }
});

describe('DELETE /admin/posts: a read that fails changes no branch', () => {
  const FILES_OF_TWO = { ...FILES, [OTHER]: postFile({ title: 'Another Post' }) };

  for (const [named, statuses, matching] of [
    ['the head of the default branch', [401, 403, 500], () => (call) => headOf('master')(call) || headOf('main')(call)],
    ['the look for a master branch, with a main beside it', [401], () => headOf('master')],
    ['the head of the deploy branch', [401, 403, 500], () => headOf(SNAPSHOT_REF)],
    ['the list of the posts', [401, 403, 500], (repo) => listOf(POSTS, repo.head('main'))],
    ['the list of the posts on the deploy branch', [401, 403, 500], (repo) => listOf(POSTS, repo.head(SNAPSHOT_REF))],
    ['the list of the pictures', [401, 403, 500], () => listOf(`${IMAGES}/post-1234`)],
    ['the text of the post', [401, 403, 500], () => isTexts],
    ['the texts of the other posts', [401, 403, 500], (repo) => (call) => isTexts(call) && textsOf(call).includes(repo.shaOf('main', OTHER))],
  ]) {
    test(`${named}: each refusal is a 500 with the reason`, async () => {
      for (const status of statuses) {
        const repo = onBoth(FILES_OF_TWO);
        repo.on(matching(repo), refuse(status, `GitHub said ${status}`));
        const run = await deletePost(repo);

        assert.strictEqual(run.sent.code, 500, `for a ${status}: ${JSON.stringify(run.sent.body)}`);
        assert.ok(run.sent.body.includes(`GitHub said ${status}`), run.sent.body);
        assert.deepStrictEqual(run.calls.filter(isWrite), [], `for a ${status}`);
      }
    });
  }

  test('a repo with neither a master nor a main branch is a 500 that says so', async () => {
    const repo = githubRepo({ trunk: FILES_OF_TWO, [SNAPSHOT_REF]: FILES_OF_TWO });
    const run = await deletePost(repo);

    assert.strictEqual(run.sent.code, 500, JSON.stringify(run.sent.body));
    assert.ok(run.sent.body.includes('No master or main branch on Acme-Org/acme-omega'), run.sent.body);
    assert.deepStrictEqual(run.calls.filter(isWrite), []);
  });

  for (const [named, folder, branch] of [
    ['the posts', POSTS, 'main'],
    ['the posts on the deploy branch', POSTS, SNAPSHOT_REF],
    ['the pictures', `${IMAGES}/post-1234`, 'main'],
  ]) {
    test(`a list of ${named} that GitHub cut short is a 500`, async () => {
      const repo = onBoth(FILES_OF_TWO);
      repo.on(listOf(folder, repo.head(branch)), cutShort);
      const run = await deletePost(repo);

      assert.strictEqual(run.sent.code, 500, JSON.stringify(run.sent.body));
      assert.ok(run.sent.body.includes(`GitHub cut the list of ${folder} short`), run.sent.body);
      assert.deepStrictEqual(run.calls.filter(isWrite), []);
    });
  }
});

describe('DELETE /admin/posts: a branch somebody else moved meanwhile', () => {
  const THEIRS = { [`${POSTS}/2026/guest/2026-01-15-their-post.md`]: postFile({ title: 'Their Post', id: 4321 }) };

  /** Let somebody else commit to a branch just before the route moves it, until the function this answers is called. */
  const meetAt = (repo, branch) => repo.on(moveOf(branch), (answer) => {
    repo.push(branch, THEIRS);

    return answer();
  });

  test('the default branch keeps their commit, the deploy branch is not touched, and it is a 500', async () => {
    const repo = onBoth(FILES);
    const head = repo.head(SNAPSHOT_REF);
    meetAt(repo, 'main');
    const run = await deletePost(repo);

    assert.strictEqual(run.sent.code, 500, JSON.stringify(run.sent.body));
    assertHolds(repo, { ...FILES, ...THEIRS }, ['main']);
    assert.strictEqual(repo.head(SNAPSHOT_REF), head);
    assert.deepStrictEqual(run.calls.filter(isBuild), []);
  });

  test('the deploy branch keeps theirs after the default one has the delete, and the same call again finishes it', async () => {
    const repo = onBoth(FILES);
    const leave = meetAt(repo, SNAPSHOT_REF);
    const run = await deletePost(repo);

    assert.strictEqual(run.sent.code, 500, JSON.stringify(run.sent.body));
    assertHolds(repo, REST, ['main']);
    assertHolds(repo, { ...FILES, ...THEIRS }, [SNAPSHOT_REF]);

    leave();
    const head = repo.head('main');

    assert.deepStrictEqual(answerOf(await deletePost(repo)), DELETED);
    assert.strictEqual(repo.head('main'), head);
    assertHolds(repo, { ...REST, ...THEIRS }, [SNAPSHOT_REF]);
  });
});

// Refused before anything reaches GitHub, over the run's own backend
describe('DELETE /admin/posts: what the endpoint refuses', () => {
  test('missing-path-rejected, whoever asks', async () => {
    const { http } = await emulator();

    assertError(await http.as('admin').delete('omega/admin/posts', {}), 400, 'Missing path should return 400');
    assertError(await http.delete('omega/admin/posts', {}), 400, 'and before the caller is checked');
  });

  test('unauthenticated-rejected', async () => {
    const { http } = await emulator();

    assertError(await http.delete('omega/admin/posts', { path: POST }), 401, 'Delete post should fail without authentication');
  });

  test('non-admin-rejected', async () => {
    const http = (await emulator()).http.as('basic');

    assertError(await http.delete('omega/admin/posts', { path: POST }), 403, 'Delete post should fail for non-admin user');
  });
});
