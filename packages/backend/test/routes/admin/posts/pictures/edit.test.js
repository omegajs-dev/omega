/**
 * Test: PUT /admin/posts, the pictures of a post
 *
 * An edit stores each new picture beside the post, under a name nobody has seen, and takes out
 * each one it stops showing, in the commit of its text. What a person put in the folder and
 * what another post shows stays. So a case compares every file each branch is left with.
 *
 * The real route runs on a deployed instance, against a repo in memory (_github-repo.js) that
 * answers for the picture host too.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ONE_WEBSITE, PICTURE_HOST, answerOf, pictureBytes, postFile, runAgainst } = require('../../../../lib/_cms-target-harness.js');
const { githubRepo, pictureOf, refuse } = require('../../../../lib/_github-repo.js');
const { SNAPSHOT_REF } = require('../../../../../dist/vendor/devkit/deploy.js');

const BRANCHES = ['main', SNAPSHOT_REF];
const POSTS = 'targets/web/src/_posts';
const PICTURES = 'targets/web/src/assets/images/blog';

/** The post a case edits, its address, and the folder of its pictures. */
const POST = `${POSTS}/2026/guest/2026-01-14-a-post.md`;
const ADDRESS = 'https://acme.com/blog/a-post';
const FOLDER = `${PICTURES}/post-1234`;

/** Its two pictures: the header, which has the post's own name, and the one in its text. */
const HEADER = `${FOLDER}/a-post.jpg`;
const MAP = `${FOLDER}/the-map.jpg`;
const TEXT = 'Look at it:\n\n![The map](@post/the-map.jpg)\n\nThat is all.';

/** Another post, with a picture of its own. */
const OTHER = `${POSTS}/2025/tech/2025-06-01-another-post.md`;

/** A picture of a person, outside every post's folder. */
const ADA = '/assets/images/team/ada.jpg';

/** The text of a post, its front matter that of postFile() unless a case has its own. */
const post = (text, top = postFile()) => top.replace('The body of the post.', () => text);

/** The repo a case starts from. */
const FILES = {
  'README.md': 'The brand.',
  [`targets/web/src${ADA}`]: 'A picture of a person',
  [POST]: post(TEXT),
  [HEADER]: 'The header picture',
  [MAP]: 'The picture in the text',
  [OTHER]: postFile({ title: 'Another Post', id: 5678 }),
  [`${PICTURES}/post-5678/another-post.jpg`]: 'The picture of the other post',
};

/** A repo that holds these files on both branches. */
const onBoth = (files) => githubRepo({ main: files, [SNAPSHOT_REF]: files });

/** These files, without some of them. */
const without = (files, ...gone) => Object.fromEntries(Object.entries(files).filter(([file]) => !gone.includes(file)));

/** Edit the post. */
const editPost = (repo, data) => runAgainst('admin/posts/put.js', ONE_WEBSITE, { url: ADDRESS, ...data }, { github: repo });

/** Edit the post, which must succeed. */
async function edited(repo, data) {
  const { code, body } = answerOf(await editPost(repo, data));

  assert.strictEqual(code, 200, JSON.stringify(body));
}

/** The name of the one picture the post's folder holds on the default branch beside these files. */
function newPicture(repo, files) {
  const names = Object.keys(repo.files('main')).filter((file) => file.startsWith(`${FOLDER}/`) && !(file in files)).map((file) => file.slice(FOLDER.length + 1));

  assert.strictEqual(names.length, 1, `one new picture, got: ${names.join(', ')}`);

  return names[0];
}

/** Assert that both branches hold exactly these files. */
function assertHolds(repo, files) {
  for (const branch of BRANCHES) assert.deepStrictEqual(repo.files(branch), files, `on ${branch}`);
}

describe('PUT /admin/posts: a picture of the text', () => {
  test('one that is added is stored under a new name on both branches, and the text shows it from there, in one commit on each', async () => {
    const repo = onBoth(FILES);
    const heads = BRANCHES.map(repo.head);
    await edited(repo, { body: `${TEXT}\n\n![A cat](${PICTURE_HOST}photo-2)` });
    const name = newPicture(repo, FILES);

    assert.match(name, /^a-cat-[0-9a-z]{8}\.jpg$/);
    assertHolds(repo, {
      ...FILES,
      [POST]: post(`${TEXT}\n\n![A cat](@post/${name})`),
      [`${FOLDER}/${name}`]: await pictureBytes(repo.pictures[0]),
    });
    assert.deepStrictEqual(BRANCHES.map((branch) => repo.tip(branch).parents), heads.map((head) => [head]));
  });

  test('one that is taken out leaves both branches, and the header picture stays', async () => {
    const repo = onBoth(FILES);
    await edited(repo, { body: 'No picture any more.' });

    assertHolds(repo, { ...without(FILES, MAP), [POST]: post('No picture any more.') });
  });

  test('another one with the same words beside it gets another name than each before it, which goes, and the same one again keeps its name', async () => {
    const repo = onBoth(FILES);
    const rest = without(FILES, MAP);
    const names = ['the-map.jpg'];

    for (const photo of ['photo-3', 'photo-4']) {
      await edited(repo, { body: `![The map](${PICTURE_HOST}${photo})` });
      const name = newPicture(repo, rest);
      names.push(name);

      assert.match(name, /^the-map-[0-9a-z]{8}\.jpg$/);
      assertHolds(repo, { ...rest, [POST]: post(`![The map](@post/${name})`), [`${FOLDER}/${name}`]: await pictureBytes(repo.pictures.at(-1)) });
    }

    assert.strictEqual(new Set(names).size, 3, names.join(', '));

    const files = repo.files('main');
    await edited(repo, { body: `![The map](${PICTURE_HOST}photo-4)` });
    assertHolds(repo, files);
  });

  test('one whose words hold none of a to z and 0 to 9 is named by its signs alone', async () => {
    const repo = onBoth(FILES);
    await edited(repo, { body: `${TEXT}\n\n![猫](${PICTURE_HOST}photo-2)` });
    const name = newPicture(repo, FILES);

    assert.match(name, /^[0-9a-z]{8}\.jpg$/);
    assertHolds(repo, { ...FILES, [POST]: post(`${TEXT}\n\n![猫](@post/${name})`), [`${FOLDER}/${name}`]: await pictureBytes(repo.pictures[0]) });
  });

  test('one the website shows from itself is downloaded for nobody, and stays as it was typed', async () => {
    const repo = onBoth(FILES);
    const text = `Another word.\n\n![The map](@post/the-map.jpg)\n\n![Ada](${ADA})`;
    await edited(repo, { body: text });

    assert.deepStrictEqual(repo.pictures, []);
    assertHolds(repo, { ...FILES, [POST]: post(text) });
  });

  test('one that cannot be downloaded stays at the address that was typed, and the rest is saved', async () => {
    const repo = onBoth(FILES);
    repo.on(pictureOf('gone'), refuse(404, 'Not Found'));
    await edited(repo, { body: `${TEXT}\n\n![Gone](${PICTURE_HOST}gone)\n\n![A cat](${PICTURE_HOST}photo-2)` });
    const name = newPicture(repo, FILES);

    assert.deepStrictEqual(without(repo.files('main'), `${FOLDER}/${name}`), {
      ...FILES,
      [POST]: post(`${TEXT}\n\n![Gone](${PICTURE_HOST}gone)\n\n![A cat](@post/${name})`),
    });
  });
});

describe('PUT /admin/posts: the header picture', () => {
  /** What the public read answers as the post's main picture. */
  const shownHeader = async (repo) => answerOf(await runAgainst('content/posts/get.js', ONE_WEBSITE, { url: ADDRESS }, { github: repo })).body.headerImageURL;

  test('a new one is stored and named in the front matter, the one before it goes, and the public read answers it', async () => {
    const repo = onBoth(FILES);
    const rest = without(FILES, HEADER, POST);
    const names = [];

    for (const photo of ['photo-5', 'photo-6']) {
      await edited(repo, { headerImageURL: `${PICTURE_HOST}${photo}` });
      const name = newPicture(repo, rest);
      names.push(name);

      const { [POST]: text, ...files } = repo.files('main');
      assert.deepStrictEqual(files, { ...rest, [`${FOLDER}/${name}`]: await pictureBytes(repo.pictures.at(-1)) });
      assertHolds(repo, { ...files, [POST]: text });
      // Its own line is all that is new in the post
      assert.strictEqual(text.split('\n').filter((line) => !line.startsWith('  image:')).join('\n'), FILES[POST]);
      assert.strictEqual(await shownHeader(repo), `https://acme.com/assets/images/blog/post-1234/${name}`);
    }

    assert.match(names[0], /-[0-9a-z]{8}\.jpg$/);
    assert.notStrictEqual(names[1], names[0]);
  });

  test('of a post that names a picture outside its folder, a new one replaces that name, and the picture outside stays', async () => {
    const named = post(TEXT).replace('  id: 1234', `  image: ${ADA} # our Ada\n  id: 1234`);
    const files = { ...without(FILES, HEADER), [POST]: named };
    const repo = onBoth(files);
    await edited(repo, { headerImageURL: `${PICTURE_HOST}photo-5` });
    const name = newPicture(repo, files);

    assertHolds(repo, {
      ...files,
      [POST]: named.replace(ADA, `/assets/images/blog/post-1234/${name}`),
      [`${FOLDER}/${name}`]: await pictureBytes(repo.pictures[0]),
    });
  });

  for (const [named, files, address] of [
    ['the file of its name', FILES, 'https://acme.com/assets/images/blog/post-1234/a-post.jpg'],
    ['one its front matter names', { ...FILES, [POST]: post(TEXT).replace('  id: 1234', `  image: ${ADA}\n  id: 1234`) }, `https://acme.com${ADA}`],
  ]) {
    test(`the post's own, ${named}, sent back as the public read answers it, is downloaded for nobody and changes no letter`, async () => {
      const repo = onBoth(files);
      const headerImageURL = await shownHeader(repo);
      assert.strictEqual(headerImageURL, address, 'the premise');

      const run = await editPost(repo, { headerImageURL });
      const { code, body } = answerOf(run);

      assert.strictEqual(code, 200, JSON.stringify(body));
      assertHolds(repo, files);
      // The stand-in logs a call to the website too, where a download would go
      assert.deepStrictEqual([repo.pictures, run.calls.filter(({ url }) => url.startsWith('https://acme.com/'))], [[], []]);
    });
  }

  test('one that cannot be downloaded is a 400 with its address, and neither branch has a commit', async () => {
    const repo = onBoth(FILES);
    const heads = BRANCHES.map(repo.head);
    repo.on(pictureOf('gone'), refuse(404, 'Not Found'));
    const { code, body } = answerOf(await editPost(repo, { headerImageURL: `${PICTURE_HOST}gone`, body: 'Another text.' }));

    assert.strictEqual(code, 400, JSON.stringify(body));
    assert.ok(body.includes(`${PICTURE_HOST}gone`), body);
    assert.deepStrictEqual(BRANCHES.map(repo.head), heads);
  });
});

describe('PUT /admin/posts: a picture that stays though the post no longer shows it', () => {
  const NAMES_IT = `Seen before: ![The map](/assets/images/blog/post-1234/the-map.jpg)`;

  for (const [named, text] of Object.entries({
    'another post shows it in its text': post(NAMES_IT, postFile({ title: 'Another Post', id: 5678 })),
    'another post has it as its header picture': postFile({ title: 'Another Post', id: 5678 }).replace('  id:', '  image: /assets/images/blog/post-1234/the-map.jpg\n  id:'),
    'another post has the same id': postFile({ title: 'Another Post' }),
    // A list with a hole in it, which the website reads and `yaml` does not
    'another post that cannot be read names the id': postFile({ title: 'Another Post' }).replace('tags: []', 'tags: [a, , b]'),
  })) {
    test(named, async () => {
      const files = { ...FILES, [OTHER]: text };
      const repo = onBoth(files);
      await edited(repo, { body: 'No picture any more.' });

      assertHolds(repo, { ...files, [POST]: post('No picture any more.') });
    });
  }

  test('another post that shows one of two keeps that one alone', async () => {
    const files = { ...FILES, [OTHER]: post(NAMES_IT, postFile({ title: 'Another Post', id: 5678 })) };
    const repo = onBoth(files);
    await edited(repo, { body: 'No picture any more.', headerImageURL: `${PICTURE_HOST}photo-5` });

    for (const branch of BRANCHES) {
      assert.deepStrictEqual([MAP, HEADER].map((file) => file in repo.files(branch)), [true, false], `on ${branch}`);
    }
  });

  test('a file of the folder that the post never showed', async () => {
    const draft = `${FOLDER}/draft.jpg`;
    const repo = onBoth({ ...FILES, [draft]: 'A picture for later' });
    await edited(repo, { body: 'No picture any more.' });

    for (const branch of BRANCHES) assert.strictEqual(repo.files(branch)[draft], 'A picture for later', `on ${branch}`);
  });
});

describe('PUT /admin/posts: a repo that does not hold everything', () => {
  test('a picture the deploy branch lacks goes from the default one, and the deploy branch gets the text over its older one', async () => {
    const deployed = { ...without(FILES, MAP), [POST]: post('An older text.') };
    const repo = githubRepo({ main: FILES, [SNAPSHOT_REF]: deployed });
    await edited(repo, { body: 'No picture any more.' });

    assert.deepStrictEqual(repo.files('main'), { ...without(FILES, MAP), [POST]: post('No picture any more.') });
    assert.deepStrictEqual(repo.files(SNAPSHOT_REF), { ...deployed, [POST]: post('No picture any more.') });
  });

  test('a post with no post.id takes no picture, a 400 that says so, and its words can still be changed', async () => {
    const files = { ...FILES, [POST]: post(TEXT).replace('  id: 1234\n', '') };
    const repo = onBoth(files);

    for (const data of [{ body: `![A cat](${PICTURE_HOST}photo-2)` }, { headerImageURL: `${PICTURE_HOST}photo-5` }]) {
      assert.deepStrictEqual(answerOf(await editPost(repo, data)), {
        code: 400,
        body: 'This post has no post.id, so its pictures have no folder: add one to its front matter',
      });
      assertHolds(repo, files);
    }

    await edited(repo, { title: 'Another title' });
    assertHolds(repo, { ...files, [POST]: files[POST].replace('title: A Post', 'title: "Another title"') });
  });
});
