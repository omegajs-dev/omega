/**
 * Test: GET /admin/posts
 *
 * The posts of a website, newest first and page by page, or one post by its path. The repo is
 * the record, and a blog has thousands of files: so the order comes from the names, and a page
 * reads the texts of its own posts alone. The real route runs against a repo in memory
 * (_github-repo.js).
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertError } = require('@omega.js/backend/test');
const { BLOGGER_USER, ONE_WEBSITE, TWO_WEBSITES, answerOf, postFile, runAgainst } = require('../../../lib/_cms-target-harness.js');
const { listOf, isTexts, isWrite, textsOf, refuse, cutShort, halfTexts, githubRepo } = require('../../../lib/_github-repo.js');
const { SNAPSHOT_REF } = require('../../../../dist/vendor/devkit/deploy.js');

const POSTS = 'targets/web/src/_posts';

/** Five posts in three folders and two years, the newest first. The second lies in the folder of the year before. */
const NEWEST_FIRST = [
  `${POSTS}/2026/guest/2026-01-14-first.md`,
  `${POSTS}/2025/tech/2026-01-10-second.md`,
  `${POSTS}/2026/guest/2026-01-02-third.md`,
  `${POSTS}/2025/tech/2025-12-31-fourth.md`,
  `${POSTS}/2025/guest/2025-06-01-fifth.md`,
];

/** The five again, two of them of one day, where the first page of two ends. */
const TWO_OF_ONE_DAY = NEWEST_FIRST.map((path) => path.replace('2026-01-02-third', '2026-01-10-third'));

/** What the brand's repo holds beside its posts. */
const REST = {
  'README.md': 'The brand.',
  'targets/web/src/pages/index.md': 'The home page.',
  'targets/web/src/assets/images/blog/post-1/first.jpg': 'A picture',
  'targets/backend/src/index.js': 'The backend.',
};

/** A post with every field it can have, and dashes in its title. */
const FRONTMATTER = [
  'layout: blueprint/blog/post',
  'post:',
  '  title: "Crème brûlée --- at home"',
  '  description: A dessert',
  '  author: ada',
  '  id: 1767225600',
  '  tags:',
  '    - food',
  '  categories:',
  '    - cooking',
  '  source: https://news.example/creme-brulee',
].join('\n');
const WHOLE_POST = `---\n${FRONTMATTER}\n---\n\nThe first line.\n\nThe last line.`;
const WHOLE_ROW = {
  target: 'web',
  title: 'Crème brûlée --- at home',
  description: 'A dessert',
  author: 'ada',
  id: 1767225600,
  tags: ['food'],
  categories: ['cooking'],
  source: 'https://news.example/creme-brulee',
};

/** The files of posts at these paths, each with a text of its own. */
const postsOf = (paths) => Object.fromEntries(paths.map((path, index) => [path, postFile({ title: `Post ${index}`, id: index })]));

/** Ask the route about a repo, as an admin of the brand's one website. */
const ask = (repo, query, options) => runAgainst('admin/posts/get.js', ONE_WEBSITE, query, { github: repo, ...options });

/** What a run was answered, which must be a 200. */
function foundIn(run) {
  const { code, body } = answerOf(run);

  assert.strictEqual(code, 200, JSON.stringify(body));

  return body;
}

const pathsOf = ({ posts }) => posts.map(({ path }) => path);

describe('GET /admin/posts: the posts of a website', () => {
  test('newest first by the date in the name, whatever the folder, as the default branch holds them', async () => {
    const files = { ...REST, ...postsOf(NEWEST_FIRST) };
    const repo = githubRepo({ main: files, [SNAPSHOT_REF]: { ...files, ...postsOf([`${POSTS}/2026/guest/2026-01-15-not-on-main.md`]) } });
    const found = foundIn(await ask(repo, {}));

    assert.deepStrictEqual(pathsOf(found), NEWEST_FIRST);
    assert.deepStrictEqual([found.success, found.count, found.nextCursor], [true, 5, null]);
  });

  test('a post of the list says what its name and its front matter say, and no text', async () => {
    const path = `${POSTS}/2026/guest/2026-01-14-creme-brulee.md`;
    const { posts } = foundIn(await ask(githubRepo({ main: { ...REST, [path]: WHOLE_POST } }), {}));

    assert.deepStrictEqual(posts, [{ path, slug: 'creme-brulee', date: '2026-01-14', ...WHOLE_ROW }]);
  });

  test('two at a time: each post is on one page alone, and each page reads the texts of its own posts alone', async () => {
    const repo = githubRepo({ main: { ...REST, ...postsOf(TWO_OF_ONE_DAY) } });
    const pages = [];
    let startAfter = '';

    // Five at most: a cursor that leads back to the first page would go on for good
    while (startAfter !== null && pages.length < 5) {
      const run = await ask(repo, { limit: 2, startAfter });
      const found = foundIn(run);

      assert.deepStrictEqual(run.calls.filter(isTexts).flatMap(textsOf).sort(), pathsOf(found).map((path) => repo.shaOf('main', path)).sort());
      pages.push(pathsOf(found));
      startAfter = found.nextCursor;
    }

    assert.deepStrictEqual(pages.map((page) => page.length), [2, 2, 1]);
    assert.deepStrictEqual(pages.flat().sort(), [...TWO_OF_ONE_DAY].sort());
  });

  test('a cursor whose post was deleted meanwhile goes on after the place it had', async () => {
    const files = postsOf(TWO_OF_ONE_DAY);
    const first = foundIn(await ask(githubRepo({ main: { ...REST, ...files } }), { limit: 2 }));
    const { [first.nextCursor]: deleted, ...left } = files;

    assert.ok(deleted, `the cursor is the path of a post: ${first.nextCursor}`);
    const next = foundIn(await ask(githubRepo({ main: { ...REST, ...left } }), { startAfter: first.nextCursor }));

    assert.deepStrictEqual(pathsOf(next).sort(), Object.keys(left).filter((path) => path !== first.posts[0].path).sort());
  });

  test('a cursor that is no path of a post of this website is a 400 that names it, and GitHub is never asked', async () => {
    const repo = githubRepo({ main: { ...REST, ...postsOf(NEWEST_FIRST) } });

    for (const startAfter of ['README.md', `${POSTS}/2026/guest`, `/${NEWEST_FIRST[0]}`, `${POSTS}/../pages/index.md`, `${POSTS}-old/2026-01-14-first.md`]) {
      const run = await ask(repo, { startAfter });

      assert.deepStrictEqual(answerOf(run), { code: 400, body: `startAfter names no record: ${startAfter}` });
      assert.deepStrictEqual(run.calls, [], startAfter);
    }
  });

  test('a post whose front matter nobody can read is in the list, by its path and its name alone', async () => {
    const broken = `${POSTS}/2026/guest/2026-01-14-broken.md`;
    const bare = `${POSTS}/2026/guest/2026-01-13-bare.md`;
    const repo = githubRepo({ main: { ...REST, [broken]: '---\npost:\n  title: "A Post\n  id: 1234\n---\n\nThe body.', [bare]: 'A text with no front matter.' } });
    const unread = { target: 'web', title: null, description: null, author: null, id: null, tags: null, categories: null, source: null };

    assert.deepStrictEqual(foundIn(await ask(repo, {})).posts, [
      { path: broken, slug: 'broken', date: '2026-01-14', ...unread },
      { path: bare, slug: 'bare', date: '2026-01-13', ...unread },
    ]);
  });

  test('an .html post is one like the others, one with no date in its name comes last, and a file that is no post is left out', async () => {
    const page = `${POSTS}/2026/guest/2026-01-15-a-page.html`;
    const undated = `${POSTS}/2026/guest/about-us.md`;
    const found = foundIn(await ask(githubRepo({ main: { ...REST, ...postsOf([undated, ...NEWEST_FIRST, page]), [`${POSTS}/2026/.gitkeep`]: '' } }), {}));

    assert.deepStrictEqual(pathsOf(found), [page, ...NEWEST_FIRST, undated]);
    assert.deepStrictEqual([found.count, found.posts[0].slug, found.posts.at(-1).slug, found.posts.at(-1).date], [7, 'a-page', 'about-us', null]);
  });

  test('a website with no post has an empty list', async () => {
    assert.deepStrictEqual(foundIn(await ask(githubRepo({ main: REST }), {})), { success: true, posts: [], count: 0, nextCursor: null });
  });

  test('of two websites, the list holds the posts of the named one alone, and none without a name', async () => {
    const [web, community] = ['web', 'community'].map((target) => `targets/${target}/src/_posts/2026/guest/2026-01-14-a-post.md`);
    const repo = githubRepo({ main: { ...REST, ...postsOf([web, community]) } });
    const listed = (query) => runAgainst('admin/posts/get.js', TWO_WEBSITES, query, { github: repo });

    assert.deepStrictEqual(foundIn(await listed({ target: 'community' })).posts.map(({ path, target }) => [path, target]), [[community, 'community']]);

    const { code, body } = answerOf(await listed({}));
    assert.strictEqual(code, 400);
    assert.match(body, /Missing required parameter: target.*\[web, community\]/);
  });
});

describe('GET /admin/posts: one post by its path', () => {
  const PATH = `${POSTS}/2026/guest/2026-01-14-creme-brulee.md`;
  const SAME_NAME = `${POSTS}/2025/tech/2025-01-14-creme-brulee.md`;
  const FILES = { ...REST, [SAME_NAME]: postFile({ title: 'Another Post' }), [PATH]: WHOLE_POST };

  test('the post of that path with its text, also where another one has the same name', async () => {
    const repo = githubRepo({ main: FILES });

    assert.deepStrictEqual(foundIn(await ask(repo, { path: PATH })), {
      success: true,
      post: {
        path: PATH,
        slug: 'creme-brulee',
        date: '2026-01-14',
        ...WHOLE_ROW,
        sha: repo.shaOf('main', PATH),
        frontmatter: FRONTMATTER,
        body: 'The first line.\n\nThe last line.',
      },
    });
  });

  test('a path no post has is a 404, a folder and a name cut short included', async () => {
    const repo = githubRepo({ main: FILES });

    for (const path of [PATH.replace('/guest/', '/tech/'), `${POSTS}/2026/guest`, PATH.replace('brulee.md', 'bru.md')]) {
      assert.deepStrictEqual(answerOf(await ask(repo, { path })), { code: 404, body: 'Post not found' }, path);
    }
  });

  test('a path outside the website\'s posts answers no word of the file there', async () => {
    const repo = githubRepo({ main: FILES });

    for (const path of ['README.md', 'targets/backend/src/index.js', 'targets/web/src/pages/index.md', `${POSTS}/../pages/index.md`, `/${PATH}`]) {
      const { code, body } = answerOf(await ask(repo, { path }));

      assert.ok([400, 404].includes(code), `${path}: ${code} ${JSON.stringify(body)}`);
    }
  });
});

describe('GET /admin/posts: who may ask, and what a failure says', () => {
  const PATH = NEWEST_FIRST[0];

  test('a blogger may, as an admin may', async () => {
    assert.deepStrictEqual(pathsOf(foundIn(await ask(githubRepo({ main: postsOf([PATH]) }), {}, { user: BLOGGER_USER }))), [PATH]);
  });

  // Refused before GitHub is asked, so these two go through the run's own backend
  test('unauthenticated-rejected', async () => {
    const { http } = await emulator();

    assertError(await http.get('omega/admin/posts', {}), 401, 'The posts should not be listed without authentication');
  });

  test('non-admin-rejected', async () => {
    const http = (await emulator()).http.as('basic');

    assertError(await http.get('omega/admin/posts', {}), 403, 'The posts should not be listed for a user with no role');
  });

  test('whatever GitHub refuses is a 500 with its reason, never a list or a post that is not there', async () => {
    const isRead = (call) => !isWrite(call);

    for (const [what, refused, query] of [
      ['every read of the list', isRead, {}],
      ['the texts of the list', isTexts, {}],
      ['every read of one post', isRead, { path: PATH }],
    ]) {
      for (const status of [401, 403, 500]) {
        const repo = githubRepo({ main: postsOf(NEWEST_FIRST) });
        repo.on(refused, refuse(status, `GitHub said ${status}`));
        const { code, body } = answerOf(await ask(repo, query));

        assert.strictEqual(code, 500, `${what}, a ${status}: ${JSON.stringify(body)}`);
        assert.ok(body.includes(`GitHub said ${status}`), body);
      }
    }
  });

  test('a list GitHub cut short is a 500, never a list with posts left out', async () => {
    const repo = githubRepo({ main: postsOf(NEWEST_FIRST) });
    repo.on(listOf(POSTS), cutShort);
    const { code, body } = answerOf(await ask(repo, {}));

    assert.strictEqual(code, 500, JSON.stringify(body));
    assert.ok(body.includes(`GitHub cut the list of ${POSTS} short`), body);
  });

  test('a text GitHub cut short is a 500 that says so, never half a post', async () => {
    const repo = githubRepo({ main: { [PATH]: `${WHOLE_POST}\n\n${'Another line. '.repeat(100)}` } });
    repo.on(isTexts, halfTexts);
    const { code, body } = answerOf(await ask(repo, { path: PATH }));

    assert.strictEqual(code, 500, JSON.stringify(body));
    assert.match(body, /cut .*short/);
  });
});
