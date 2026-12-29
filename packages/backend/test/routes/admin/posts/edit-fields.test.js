/**
 * Test: PUT /admin/posts, the words of a post
 *
 * An edit changes the fields it is sent and keeps everything else to the letter: a comment, the
 * order, a date without quotes, a key of the brand's own. So a case compares the whole file.
 * The pictures are pictures/edit.test.js's.
 *
 * The real route runs on a deployed instance, against a repo in memory (_github-repo.js).
 */
const assert = require('node:assert/strict');
const { parse } = require('yaml');
const { describe, test } = require('@omega.js/backend/test');
const { ONE_WEBSITE, TWO_WEBSITES, answerOf, postFile, runAgainst } = require('../../../lib/_cms-target-harness.js');
const { githubRepo, isBuild } = require('../../../lib/_github-repo.js');
const { SNAPSHOT_REF } = require('../../../../dist/vendor/devkit/deploy.js');

const BRANCHES = ['main', SNAPSHOT_REF];
const POST = 'targets/web/src/_posts/2026/guest/2026-01-14-a-post.md';
const ADDRESS = 'https://acme.com/blog/a-post';

/** A front matter as a person writes one. The page has a title and a description of its own. */
const TOP = [
  'layout: blueprint/blog/post',
  '# Written by hand, keep the date',
  'date: 2026-01-14',
  'post:',
  '  id: 1234',
  '  # The newsletter says the same',
  '  title: A Post',
  '  tags: [one, two]   # kept short',
  "  description: 'A post about posting'",
  '  author: ada # our own',
  '  categories: ["news"]',
  '  mood: happy',
  'meta:',
  '  title: The title of the page',
  "  description: 'For search engines'",
].join('\n');

/** Its text, which a new one would lose the first line and the blank ones of. */
const TEXT = '# Another title\n\nThe first words.\n\n\n\nThe last words.';

/** A post's file: its front matter, then its text. */
const post = (top = TOP, text = TEXT) => `---\n${top}\n---\n\n${text}`;

/** A repo that holds the post on both branches. */
const holding = (text = post()) => githubRepo({ main: { [POST]: text }, [SNAPSHOT_REF]: { [POST]: text } });

/** Edit the post, by its address. */
const editPost = (repo, data, options) => runAgainst('admin/posts/put.js', ONE_WEBSITE, { url: ADDRESS, ...data }, { github: repo, ...options });

/** What a run was answered, which must be a 200. */
function succeeded(run) {
  const { code, body } = answerOf(run);

  assert.strictEqual(code, 200, JSON.stringify(body));

  return body;
}

/** What the public read answers of the post. */
const read = async (repo) => succeeded(await runAgainst('content/posts/get.js', ONE_WEBSITE, { url: ADDRESS }, { github: repo }));

/** The post's file on both branches, which must hold the same. */
function textOf(repo) {
  const [text, deployed] = BRANCHES.map((branch) => repo.files(branch)[POST]);

  assert.strictEqual(deployed, text, 'the deploy branch holds what the default one does');

  return text;
}

describe('PUT /admin/posts: a field alone changes its own value', () => {
  for (const [field, value, before, after] of [
    ['title', 'Another title', '  title: A Post', '  title: "Another title"'],
    ['description', 'What it is about', "  description: 'A post about posting'", '  description: "What it is about"'],
    ['author', 'grace', '  author: ada # our own', '  author: grace # our own'],
    ['tags', ['three', 'four'], '  tags: [one, two]   # kept short', '  tags: ["three","four"]   # kept short'],
    ['categories', ['product'], '  categories: ["news"]', '  categories: ["product"]'],
  ]) {
    test(`${field}: every other byte of the file is as it was, its text too`, async () => {
      const repo = holding();
      succeeded(await editPost(repo, { [field]: value }));

      assert.strictEqual(textOf(repo), post().replace(before, () => after));
    });
  }

  test('a value that goes over several lines is replaced whole, and each key after it stays', async () => {
    const top = [
      'post:',
      '  title: >-',
      '    A title that goes',
      '    over two lines',
      '  tags:',
      '    - one',
      '    - two',
      '  description: |',
      '    Its first line',
      '    title: its second',
      '  id: 1234',
      '  categories: []',
      'mood: happy',
    ].join('\n');
    const repo = holding(post(top));
    succeeded(await editPost(repo, { title: 'Another title', tags: ['three'], description: 'What it is about' }));
    const { frontmatter } = await read(repo);

    assert.deepStrictEqual(parse(frontmatter), {
      post: { title: 'Another title', tags: ['three'], description: 'What it is about', id: 1234, categories: [] },
      mood: 'happy',
    });
  });

  test('a file with the line ends of Windows keeps them on every line but the one that changes', async () => {
    const repo = holding(post().replaceAll('\n', '\r\n'));
    succeeded(await editPost(repo, { title: 'Another title' }));
    const { title, frontmatter } = await read(repo);
    const others = (top) => top.split('\n').filter((line) => !line.startsWith('  title: "') && !line.startsWith('  title: A Post'));

    assert.strictEqual(title, 'Another title');
    assert.deepStrictEqual(others(frontmatter), others(TOP.replaceAll('\n', '\r\n')));
  });
});

describe('PUT /admin/posts: a title is read back as it was sent', () => {
  for (const title of ['Say "hi": the C:\\new folder', 'Tip #1 # and no comment', "It's $& for $1, $$ and $'", '2026-01-14']) {
    test(title, async () => {
      const repo = holding();
      succeeded(await editPost(repo, { title }));

      assert.strictEqual((await read(repo)).title, title);
    });
  }
});

describe('PUT /admin/posts: a field the post does not have, and one that is sent empty', () => {
  const LINES = {
    title: ['Another title', '  title: A Post\n'],
    description: ['What it is about', "  description: 'A post about posting'\n"],
    author: ['grace', '  author: ada # our own\n'],
    tags: [['three', 'four'], '  tags: [one, two]   # kept short\n'],
    categories: [['product'], '  categories: ["news"]\n'],
  };

  for (const [field, [value, line]] of Object.entries(LINES)) {
    test(`${field}: a post without it gets it, and each line it has stays`, async () => {
      const top = `${TOP}\n`.replace(line, '').trimEnd();
      const repo = holding(post(top));
      succeeded(await editPost(repo, { [field]: value }));
      const { frontmatter, ...answer } = await read(repo);
      const added = frontmatter.split('\n').filter((written) => !top.split('\n').includes(written));

      assert.deepStrictEqual(answer[field], value);
      assert.strictEqual(added.length, 1, frontmatter);
      assert.strictEqual(textOf(repo).replace(`${added[0]}\n`, ''), post(top));
    });
  }

  test('an empty author takes its line out, and an empty list of tags every tag', async () => {
    const repo = holding();
    succeeded(await editPost(repo, { author: '' }));
    assert.strictEqual(textOf(repo), post(TOP.replace('  author: ada # our own\n', '')));

    succeeded(await editPost(repo, { tags: [] }));
    const { author, tags } = await read(repo);
    assert.deepStrictEqual({ author, tags }, { author: undefined, tags: [] });
  });

  for (const field of ['title', 'description']) {
    test(`an empty ${field}, or one of blanks alone, is a 400, and nothing is written`, async () => {
      const repo = holding();
      const heads = BRANCHES.map(repo.head);

      for (const value of ['', ' \t ']) {
        assert.deepStrictEqual(answerOf(await editPost(repo, { [field]: value, author: 'grace' })), { code: 400, body: `A post needs a ${field}` });
      }
      assert.deepStrictEqual(BRANCHES.map(repo.head), heads);
    });
  }
});

describe('PUT /admin/posts: what an edit leaves as it was', () => {
  test('each field sent back as it was read, as the editor does, changes no letter', async () => {
    const file = post(TOP, 'The words of the post.');
    const repo = holding(file);
    const { title, description, author, tags, categories, body } = await read(repo);
    succeeded(await editPost(repo, { title, description, author, tags, categories, body }));

    assert.strictEqual(textOf(repo), file);
  });

  test('a new title moves nothing: the file keeps its path, the answer its address, and the read finds it there', async () => {
    const repo = holding();
    const { url, path } = succeeded(await editPost(repo, { title: 'Another title' }));

    assert.deepStrictEqual({ url, path }, { url: ADDRESS, path: POST });
    assert.deepStrictEqual(BRANCHES.map((branch) => Object.keys(repo.files(branch))), [[POST], [POST]]);
    assert.strictEqual((await read(repo)).title, 'Another title');
  });

  test('nothing but the address, or a word on the build beside it, is a 400 that names the fields', async () => {
    const repo = holding();
    const heads = BRANCHES.map(repo.head);

    for (const data of [{}, { deploy: false, target: 'web' }]) {
      assert.deepStrictEqual(answerOf(await editPost(repo, data)), {
        code: 400,
        body: 'Nothing to change: send body, title, description, headerImageURL, author, tags or categories',
      });
    }
    assert.deepStrictEqual(BRANCHES.map(repo.head), heads);
  });

  test('a post that somebody changes between the read and the commit is a 409, and theirs stays', async () => {
    const theirs = post(TOP, 'The words of somebody else.');
    const repo = holding();
    const deployed = repo.head(SNAPSHOT_REF);
    const isRead = ({ method, url }) => method === 'GET' && decodeURIComponent(url).endsWith(`/contents/${POST}`);
    const leave = repo.on(isRead, async (answer) => {
      const reply = await answer();
      leave();
      repo.push('main', { [POST]: theirs });

      return reply;
    });

    assert.deepStrictEqual(answerOf(await editPost(repo, { body: 'The new words.' })), {
      code: 409,
      body: 'The post was changed meanwhile: read it again, then send the edit once more',
    });
    assert.strictEqual(repo.tip('main').message, 'Somebody else, on main');
    assert.strictEqual(repo.files('main')[POST], theirs);
    assert.strictEqual(repo.head(SNAPSHOT_REF), deployed);
  });
});

// Who may ask is in edit.test.js, over the run's own backend
describe('PUT /admin/posts: the branches, the build and the website', () => {
  test('with no deploy branch the default one gets the edit, and the answer says that no build was started', async () => {
    const repo = githubRepo({ main: { [POST]: post() } });
    const { deployBranch, deployDispatched } = succeeded(await editPost(repo, { body: 'The new words.' }));

    assert.deepStrictEqual({ deployBranch, deployDispatched }, { deployBranch: false, deployDispatched: false });
    assert.strictEqual(repo.files('main')[POST], post(TOP, 'The new words.'));
  });

  test('deploy: false writes both branches and starts no build', async () => {
    const repo = holding();
    const run = await editPost(repo, { body: 'The new words.', deploy: false });
    const body = succeeded(run);

    assert.deepStrictEqual([body.deployBranch, 'deployDispatched' in body], [true, false]);
    assert.deepStrictEqual(run.calls.filter(isBuild), []);
    assert.strictEqual(textOf(repo), post(TOP, 'The new words.'));
  });

  test('of two websites with a post at one address, the named one is edited and built, and none is without a name', async () => {
    const community = POST.replace('/web/', '/community/');
    const files = { [POST]: postFile(), [community]: postFile() };
    const repo = githubRepo({ main: files, [SNAPSHOT_REF]: files });
    const onEach = (data) => runAgainst('admin/posts/put.js', TWO_WEBSITES, { url: ADDRESS, body: 'The new words.', ...data }, { github: repo });

    assert.strictEqual(answerOf(await onEach()).code, 400);

    const run = await onEach({ target: 'community' });
    succeeded(run);
    for (const branch of BRANCHES) {
      assert.deepStrictEqual(repo.files(branch), { ...files, [community]: postFile().replace('The body of the post.', 'The new words.') }, `on ${branch}`);
    }
    assert.deepStrictEqual(run.calls.filter(isBuild).map(({ url }) => url.split('/actions/workflows/')[1]), ['community-build.yml/dispatches']);
  });
});
