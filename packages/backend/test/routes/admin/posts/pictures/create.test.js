/**
 * Test: POST /admin/posts, the pictures of a new post
 *
 * Each picture is a file named by the words beside it. Two of them, or one and the header, can
 * have words that make one name, and some words make none. The post must still show each picture
 * where its text has it, and each photo goes into the repo light, upright and as a JPEG. The
 * pictures of an edit are edit.test.js's.
 *
 * The real route runs on a deployed instance, against a repo in memory (_github-repo.js) that
 * answers for the picture host too, each address with a picture of its own.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { makePhoto, readPicture } = require('../../../../../dist/vendor/devkit/test/photos.js');
const { ONE_WEBSITE, PICTURE_HOST, POST_SETTINGS, answerOf, pictureBytes, runAgainst } = require('../../../../lib/_cms-target-harness.js');
const { githubRepo, pictureOf } = require('../../../../lib/_github-repo.js');

const POST = 'targets/web/src/_posts/2026/guest/2026-01-14-a-post.md';
const FOLDER = 'targets/web/src/assets/images/blog/post-1234';
const HEADER = `${FOLDER}/a-post.jpg`;

/** A text of these pictures, one to a line, each by its words: the first is `photo-2`. */
const textOf = (...words) => words.map((alt, index) => `![${alt}](${PICTURE_HOST}photo-${index + 2})`).join('\n\n');

/**
 * Make a post of this text in a repo of its own.
 * @param {string} body - The text, as textOf() makes one.
 * @param {Object<string, { bytes: Buffer, type: string }>} [pictures] - What the picture host has at an address by its
 *   name, `photo-1` the header, for one that is not the host's own small JPEG.
 * @returns {Promise<{ repo: object, files: Object<string, string|Buffer> }>} The repo, and what its main branch holds then.
 */
async function posted(body, pictures = {}) {
  const repo = githubRepo({ main: { 'README.md': 'The brand.' } });
  for (const [name, { bytes, type }] of Object.entries(pictures)) {
    repo.on(pictureOf(name), () => new Response(bytes, { status: 200, headers: { 'content-type': type } }));
  }

  const { code, body: said } = answerOf(await runAgainst('admin/posts/post.js', ONE_WEBSITE, { ...POST_SETTINGS, body }, { github: repo }));
  assert.strictEqual(code, 200, JSON.stringify(said));

  return { repo, files: repo.files('main') };
}

/**
 * Make a post of this text, and assert that it shows each picture and its header.
 * @param {string} body - The text, as textOf() makes one.
 * @param {number} count - How many pictures it holds.
 * @returns {Promise<string[]>} The name of each picture's file, in the order of the text.
 */
async function shownBy(body, count) {
  const { repo, files } = await posted(body);

  const names = [...files[POST].matchAll(/\]\(@post\/([^)]+)\)/g)].map(([, name]) => name);
  const photo = (number) => pictureBytes(repo.pictures.find((address) => new URL(address).pathname === `/photo-${number}`));

  assert.strictEqual(names.length, count, files[POST]);
  assert.deepStrictEqual(names.map((name) => files[`${FOLDER}/${name}`]), await Promise.all(names.map((_, index) => photo(index + 2))), names.join(', '));
  assert.deepStrictEqual(files[HEADER], await photo(1), 'the header');

  return names;
}

/** The names of the post's pictures in the repo. */
const picturesOf = (files) => Object.keys(files).filter((file) => file.startsWith(`${FOLDER}/`)).map((file) => file.slice(FOLDER.length + 1));

describe('POST /admin/posts: each picture of a new post has a file of its own', () => {
  for (const [named, words] of [
    ['two whose words make one name', ['A cat', 'a cat!']],
    ['a third whose words make the name the second one gets', ['A cat', 'a cat!', 'A cat 2']],
    ['one whose words make the header\'s name', ['A post']],
  ]) {
    test(named, async () => {
      await shownBy(textOf(...words), words.length);
    });
  }

  test('two whose words hold none of a to z and 0 to 9, and one with no words, each named by its signs alone', async () => {
    const names = await shownBy(textOf('猫', '犬', ''), 3);

    for (const name of names) assert.match(name, /^[0-9a-z]{8}\.jpg$/);
  });
});

describe('POST /admin/posts: what the repo gets of a picture', () => {
  test('a header of 3 MB and 1600 by 1200 pixels is stored half as heavy or less, at its size in pixels', async () => {
    const bytes = await makePhoto(1600, 1200).jpeg({ quality: 97, chromaSubsampling: '4:4:4' }).toBuffer();

    const { files } = await posted('The body of the post.', { 'photo-1': { bytes, type: 'image/jpeg' } });

    assert.ok(files[HEADER].length <= bytes.length / 2, `${bytes.length} bytes became ${files[HEADER].length}`);
    assert.deepStrictEqual(await readPicture(files[HEADER]), { format: 'jpeg', width: 1600, height: 1200, orientation: undefined });
  });

  test('a header of 4000 by 3000 pixels, saved lying down with the note that turns it, is stored upright', async () => {
    const bytes = await makePhoto(4000, 3000).withMetadata({ orientation: 6 }).jpeg({ quality: 90 }).toBuffer();

    const { files } = await posted('The body of the post.', { 'photo-1': { bytes, type: 'image/jpeg' } });

    assert.deepStrictEqual(await readPicture(files[HEADER]), { format: 'jpeg', width: 1536, height: 2048, orientation: undefined });
  });

  test('a header that is a PNG is stored as a .jpg alone', async () => {
    const bytes = await makePhoto(640, 480).png().toBuffer();

    const { files } = await posted('The body of the post.', { 'photo-1': { bytes, type: 'image/png' } });

    assert.deepStrictEqual(picturesOf(files), ['a-post.jpg']);
    assert.deepStrictEqual(await readPicture(files[HEADER]), { format: 'jpeg', width: 640, height: 480, orientation: undefined });
  });

  test('an SVG in the text stays at its address, and the post is made without it', async () => {
    const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>');

    const { files } = await posted(textOf('A drawing'), { 'photo-2': { bytes, type: 'image/svg+xml' } });

    assert.ok(files[POST].includes(textOf('A drawing')), files[POST]);
    assert.deepStrictEqual(picturesOf(files), ['a-post.jpg']);
  });
});
