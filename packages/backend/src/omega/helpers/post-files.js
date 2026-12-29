/**
 * What the files of a website's posts say: where they and their pictures lie, what a file's
 * name says, and what one post's text says. The files themselves are read and written
 * through site-files/index.js.
 */
const { parse } = require('yaml');
const { postPictureFolder } = require('@omega.js/devkit/post-picture');

// A post's file: its date, then its slug
const POST_FILE = /(?:^|\/)(?:(\d{4}-\d{2}-\d{2})-)?([^/]+)\.(?:md|html)$/;

// Where a website's posts lie, from its own folder
const POSTS_DIR = 'src/_posts';

/**
 * The folder a website's posts lie in, from the root of the repo.
 *
 * @param {{ path: string }} target - The web target, as cmsContext() answers it.
 * @returns {string} e.g. `targets/web/src/_posts`.
 */
function postsFolder(target) {
  return `${target.path}/${POSTS_DIR}`;
}

/**
 * The folder a post's pictures lie in, from the root of the repo.
 *
 * @param {{ path: string }} target - The web target, as cmsContext() answers it.
 * @param {string|number} id - The post's id.
 * @returns {string} e.g. `targets/web/src/assets/images/blog/post-1234`.
 */
function picturesFolder(target, id) {
  return `${target.path}/src${postPictureFolder(id)}`.replace(/\/$/, '');
}

/**
 * What the name of a post's file says. The date in it is optional, as it is to the
 * website's build.
 *
 * @param {string} path - The file's path, or its name alone.
 * @returns {{ date: string|null, slug: string }|null} Null for a file that is no post, which a `.md` or `.html` file is.
 */
function postNameOf(path) {
  const [, date = null, slug] = POST_FILE.exec(path) || [];

  return slug ? { date, slug } : null;
}

/**
 * Whether a path a caller sent is one of this website's posts, there or gone: every path
 * the list of posts answers is.
 *
 * @param {{ path: string }} target - The web target, as cmsContext() answers it.
 * @param {string} path - The path, from the root of the repo.
 * @returns {boolean} Always false for one that climbs with `..`. Dots in a name are fine.
 */
function isPostOf(target, path) {
  return path.startsWith(`${postsFolder(target)}/`) && !path.split('/').includes('..') && postNameOf(path) !== null;
}

/**
 * A post's text in its parts. The front matter ends at the first LINE that is `---`, so
 * the same three characters inside a title end nothing.
 *
 * @param {string} text - The whole file.
 * @returns {{ frontmatter: string, body: string, parsed: object }} The front matter as written, the text under it, and the front matter as data.
 * @throws {Error} When the text has no front matter, or one that is not YAML.
 */
function readPostFile(text) {
  // Split at \n alone, so a file with Windows line ends keeps them
  const lines = text.replace(/^\uFEFF/, '').split('\n');
  const isFence = (line) => line.trimEnd() === '---';
  const end = lines.findIndex((line, index) => index > 0 && isFence(line));

  if (!isFence(lines[0]) || end === -1) {
    throw new Error('The post has no front matter: its file must open with a `---` line, and a second one must end it');
  }

  const frontmatter = lines.slice(1, end).join('\n').trim();

  return {
    frontmatter,
    body: lines.slice(end + 1).join('\n').trim(),
    parsed: parse(frontmatter),
  };
}

module.exports = { POSTS_DIR, postsFolder, picturesFolder, postNameOf, isPostOf, readPostFile };
