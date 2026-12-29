/**
 * Test: POST /admin/posts, the pictures of a new post
 *
 * Each picture is a file named by the words beside it. Two of them, or one and the header, can
 * have words that make one name, and some words make none. The post must still show each picture
 * where its text has it. The pictures of an edit are edit.test.js's.
 *
 * The real route runs on a deployed instance, against a repo in memory (_github-repo.js) that
 * answers for the picture host too, each address with a picture of its own.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ONE_WEBSITE, PICTURE_HOST, POST_SETTINGS, answerOf, pictureBytes, runAgainst } = require('../../../../lib/_cms-target-harness.js');
const { githubRepo } = require('../../../../lib/_github-repo.js');

const POST = 'targets/web/src/_posts/2026/guest/2026-01-14-a-post.md';
const FOLDER = 'targets/web/src/assets/images/blog/post-1234';

/** A text of these pictures, one to a line, each by its words: the first is `photo-2`. */
const textOf = (...words) => words.map((alt, index) => `![${alt}](${PICTURE_HOST}photo-${index + 2})`).join('\n\n');

/**
 * Make a post of this text, and assert that it shows each picture and its header.
 * @param {string} body - The text, as textOf() makes one.
 * @param {number} count - How many pictures it holds.
 * @returns {Promise<string[]>} The name of each picture's file, in the order of the text.
 */
async function shownBy(body, count) {
  const repo = githubRepo({ main: { 'README.md': 'The brand.' } });
  const { code, body: said } = answerOf(await runAgainst('admin/posts/post.js', ONE_WEBSITE, { ...POST_SETTINGS, body }, { github: repo }));
  assert.strictEqual(code, 200, JSON.stringify(said));

  const files = repo.files('main');
  const names = [...files[POST].matchAll(/\]\(@post\/([^)]+)\)/g)].map(([, name]) => name);
  const photo = (number) => pictureBytes(repo.pictures.find((address) => new URL(address).pathname === `/photo-${number}`));

  assert.strictEqual(names.length, count, files[POST]);
  assert.deepStrictEqual(names.map((name) => files[`${FOLDER}/${name}`]), await Promise.all(names.map((_, index) => photo(index + 2))), names.join(', '));
  assert.deepStrictEqual(files[`${FOLDER}/a-post.jpg`], await photo(1), 'the header');

  return names;
}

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
