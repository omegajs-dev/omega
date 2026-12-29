/**
 * Test: GET /content/posts answers the one post an address names, INSIDE one web target.
 *
 * The read is what the editor loads and what PUT /admin/posts writes back over, so any
 * other article it answers is one an edit lands on. A post is the file of
 * `targets/<name>/src/_posts` whose name, without its date and ending, is the last part
 * of the address.
 */
const {
  ONE_WEBSITE,
  TWO_WEBSITES,
  answerOf,
  githubDouble,
  postFile,
  postsAt,
  readAgainst,
} = require('../../lib/_cms-target-harness.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const POSTS = 'targets/web/src/_posts';
const COMMUNITY_POSTS = 'targets/community/src/_posts';

/** What every address of no post is answered on `web`. */
const MISS = { code: 404, body: `Post not found in ${POSTS}` };

/** The folders the read listed. */
function listedFolders(calls) {
  return calls
    .filter((call) => call.url.includes('/git/trees/'))
    .map((call) => decodeURIComponent(new URL(call.url).pathname).split('/git/trees/HEAD:')[1]);
}

/** The files the read fetched. */
function fetchedFiles(calls) {
  return calls
    .filter((call) => call.url.includes('/contents/'))
    .map((call) => decodeURIComponent(call.url.split('/contents/')[1]));
}

/** Assert that a read answered the post in this file. */
function assertAnswers(run, filePath) {
  assert.strictEqual(run.sent.code, 200, `the read should succeed, got ${run.sent.code}: ${JSON.stringify(run.sent.body)}`);
  assert.strictEqual(run.sent.body.path, filePath);
}

describe('GET /content/posts: the post is the file whose name the address ends on', () => {
  test('a longer name that starts the same is another post, though it comes first', async () => {
    const filePath = `${POSTS}/2026/guest/2026-01-03-seo-tips.md`;
    const github = githubDouble({ contents: postsAt(`${POSTS}/2026/guest/2026-01-02-seo-tips-2.md`, filePath) });
    const run = await readAgainst(ONE_WEBSITE, { url: 'https://acme.com/blog/seo-tips' }, github);

    assertAnswers(run, filePath);
    assert.strictEqual(run.sent.body.target, 'web', 'the answer says which website it came from');
  });

  test('with that longer name alone, the post is missing and no file is fetched', async () => {
    const github = githubDouble({ contents: postsAt(`${POSTS}/2026/guest/2026-01-02-seo-tips-2.md`) });
    const run = await readAgainst(ONE_WEBSITE, { url: 'https://acme.com/blog/seo-tips' }, github);

    assert.deepStrictEqual(answerOf(run), MISS);
    assert.deepStrictEqual(fetchedFiles(run.calls), []);
  });

  for (const [named, url, file] of [
    ['a name that ends on "blog"', 'https://acme.com/blog/how-to-start-a-blog', '2026-01-02-how-to-start-a-blog.md'],
    ['an address under a language, with a slash at its end', 'https://acme.com/es/blog/seo-tips/', '2026-01-03-seo-tips.md'],
    ['an address on a site served under a folder', 'https://acme.github.io/acme-web/blog/seo-tips', '2026-01-03-seo-tips.md'],
    ['a name with a capital, an underscore and a dot', 'https://acme.com/blog/My_Post.v2', '2026-01-14-My_Post.v2.md'],
    ['a percent-encoded name', 'https://acme.com/blog/caf%C3%A9-tips', '2026-01-14-café-tips.md'],
  ]) {
    test(`${named} answers its post`, async () => {
      const filePath = `${POSTS}/2026/guest/${file}`;

      assertAnswers(await readAgainst(ONE_WEBSITE, { url }, githubDouble({ contents: postsAt(filePath) })), filePath);
    });
  }

  test('a name in other capitals is another name', async () => {
    const github = githubDouble({ contents: postsAt(`${POSTS}/2026/guest/2026-01-14-My_Post.v2.md`) });

    assert.deepStrictEqual(answerOf(await readAgainst(ONE_WEBSITE, { url: 'https://acme.com/blog/my_post.v2' }, github)), MISS);
  });

  // GitHub lists each of these ahead of the post
  for (const [named, other] of [
    ['an image', '2026/guest/2026-01-14-seo-tips.jpg'],
    ['a folder', '2026/2026-01-14-seo-tips.md/notes.txt'],
  ]) {
    test(`${named} of the same name is not the post`, async () => {
      const filePath = `${POSTS}/2026/guest/2026-01-14-seo-tips.md`;
      const github = githubDouble({ contents: { [`${POSTS}/${other}`]: 'not a post', ...postsAt(filePath) } });

      assertAnswers(await readAgainst(ONE_WEBSITE, { url: 'https://acme.com/blog/seo-tips' }, github), filePath);
    });
  }

  // The route is public and reads with the shared token, so no text of the caller's may reach GitHub
  for (const [named, name] of [
    ['a search word', 'a+org:other-org'],
    ['a search word after a space', 'a org:other-org'],
    ['a percent-encoded search word', 'a%20org%3Aother-org'],
  ]) {
    test(`${named} in the address is a missing post, and no request carries it`, async () => {
      const github = githubDouble({ contents: postsAt(`${POSTS}/2026/guest/2026-01-03-seo-tips.md`) });
      const run = await readAgainst(ONE_WEBSITE, { url: `https://acme.com/blog/${name}` }, github);

      assert.deepStrictEqual(answerOf(run), MISS);
      assert.deepStrictEqual(listedFolders(run.calls), [POSTS], 'the folder was read for it');
      assert.deepStrictEqual(run.calls.filter((call) => call.url.includes('other-org')), []);
    });
  }
});

describe('GET /content/posts: what the answer says of the post', () => {
  const filePath = `${POSTS}/2026/guest/2026-01-03-seo-tips.md`;
  const read = (contents) => readAgainst(ONE_WEBSITE, { url: 'https://acme.com/blog/seo-tips' }, githubDouble({ contents }));

  test('a title with three dashes in it is answered whole, and so are the id below it and the text', async () => {
    const run = await read({ [filePath]: postFile({ title: '"Foo --- Bar"' }) });

    assertAnswers(run, filePath);

    const { title, id, body } = run.sent.body;
    assert.deepStrictEqual({ title, id, body }, { title: 'Foo --- Bar', id: 1234, body: 'The body of the post.' });
  });

  test('a post with a text above its front matter is refused with a 500, as the website reads none of it', async () => {
    const github = githubDouble({ contents: { [filePath]: `Intro\n${postFile()}` } });
    // A throw of the route is answered by the request pipeline, a 500 when it names no code
    const { code } = await readAgainst(ONE_WEBSITE, { url: 'https://acme.com/blog/seo-tips' }, github)
      .then(answerOf, (error) => ({ code: error.code || 500 }));

    assert.deepStrictEqual(fetchedFiles(github.calls), [filePath], 'the post was found and fetched');
    assert.strictEqual(code, 500);
  });

  const PICTURES = 'targets/web/src/assets/images/blog/post-1234';

  for (const [named, image, pictures, address] of [
    ['the picture it names', '\n  image: /assets/images/team/ada.jpg', [], 'https://acme.com/assets/images/team/ada.jpg'],
    ['the file of its name in its own folder', '', [`${PICTURES}/inline.jpg`, `${PICTURES}/seo-tips.png`], 'https://acme.com/assets/images/blog/post-1234/seo-tips.png'],
    ['that name as a .jpg when the folder holds none', '', [`${PICTURES}/inline.jpg`], 'https://acme.com/assets/images/blog/post-1234/seo-tips.jpg'],
    ['the same when it has no folder', '', [], 'https://acme.com/assets/images/blog/post-1234/seo-tips.jpg'],
    ['none for image: false', '\n  image: false', [], null],
  ]) {
    test(`its main picture is ${named}`, async () => {
      const text = postFile().replace('  id: 1234', `  id: 1234${image}`);
      const run = await read({ [filePath]: text, ...Object.fromEntries(pictures.map((picture) => [picture, 'A picture'])) });

      assertAnswers(run, filePath);
      assert.strictEqual(run.sent.body.headerImageURL, address);
    });
  }
});

describe('GET /content/posts: only the posts folder of one web target is read', () => {
  test('a post of the other website is missing from this one, whose folder alone is listed', async () => {
    const github = githubDouble({ contents: postsAt(`${POSTS}/2026/guest/2026-01-02-a-post.md`, `${COMMUNITY_POSTS}/2026/guest/2026-01-03-seo-tips.md`) });
    const run = await readAgainst(TWO_WEBSITES, { url: 'https://acme.com/blog/seo-tips', target: 'web' }, github);

    assert.deepStrictEqual(answerOf(run), MISS);
    assert.deepStrictEqual(listedFolders(run.calls), [POSTS]);
  });

  test('the-named-target-is-the-one-read', async () => {
    const filePath = `${COMMUNITY_POSTS}/2026/guest/2026-01-03-seo-tips.md`;
    const github = githubDouble({ contents: postsAt(`${POSTS}/2026/guest/2026-01-03-seo-tips.md`, filePath) });
    const run = await readAgainst(TWO_WEBSITES, { url: 'https://acme.com/blog/seo-tips', target: 'community' }, github);

    assertAnswers(run, filePath);
    assert.strictEqual(run.sent.body.target, 'community');
  });

  test('several-web-targets-require-the-name', async () => {
    const github = githubDouble();

    await assert.rejects(readAgainst(TWO_WEBSITES, { url: 'https://acme.com/blog/seo-tips' }, github), { code: 400, message: /\[web, community\]/ });
    assert.strictEqual(github.calls.length, 0, 'nothing may reach GitHub before the target is known');
  });

  test('a website with no posts folder has no post', async () => {
    const github = githubDouble({ contents: { 'targets/web/src/pages/index.md': 'The home page.' } });

    assert.deepStrictEqual(answerOf(await readAgainst(ONE_WEBSITE, { url: 'https://acme.com/blog/seo-tips' }, github)), MISS);
  });
});

describe('GET /content/posts: a list GitHub did not give whole is never a miss', () => {
  const filePath = `${POSTS}/2026/guest/2026-01-03-seo-tips.md`;

  test('a list cut short with no match in it is a 500', async () => {
    const github = githubDouble({ contents: postsAt(filePath), truncated: true });
    const { code, body } = answerOf(await readAgainst(ONE_WEBSITE, { url: 'https://acme.com/blog/another-post' }, github));

    assert.strictEqual(code, 500);
    assert.match(body, /^Error listing posts: /);
  });

  test('a list cut short with the match in it answers the post', async () => {
    const github = githubDouble({ contents: postsAt(filePath), truncated: true });

    assertAnswers(await readAgainst(ONE_WEBSITE, { url: 'https://acme.com/blog/seo-tips' }, github), filePath);
  });

  test('a list GitHub refuses is a 500 that says why', async () => {
    const github = githubDouble({ contents: postsAt(filePath), listRefusal: 'Resource not accessible by personal access token' });
    const { code, body } = answerOf(await readAgainst(ONE_WEBSITE, { url: 'https://acme.com/blog/seo-tips' }, github));

    assert.strictEqual(code, 500);
    assert.match(body, /^Error listing posts: .*Resource not accessible by personal access token/);
  });
});
