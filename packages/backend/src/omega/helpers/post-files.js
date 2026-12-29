/**
 * What the files of a website's posts say: where they and their pictures lie, what a file's
 * name says, and what one post's text says. The files themselves are read and written
 * through site-files/index.js.
 */
const { parse } = require('yaml');
const { escapeRegex } = require('@omega.js/devkit/escape-regex');
const { postPictureFolder, postPicture } = require('@omega.js/devkit/post-picture');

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
 * The id a post's own picture folder is named by, as text: `1234` and `"1234"` are one.
 *
 * @param {*} id - `post.id`, as the front matter holds it.
 * @returns {string|null} Null for none, and for one with a slash, which names a part of another post's folder.
 */
function folderIdOf(id) {
  return id && !String(id).includes('/') ? String(id) : null;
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

/**
 * The id a post's text says, for a caller that reads many: one nobody can read stops none of them.
 *
 * @param {string} text - The whole file, or its front matter alone.
 * @returns {{ id: string|null, unread?: string }} The id as folderIdOf() answers it, and the text itself where its front matter cannot be read.
 */
function postIdOf(text) {
  try {
    return { id: folderIdOf(readPostFile(text).parsed?.post?.id) };
  } catch (e) {
    return { id: null, unread: text };
  }
}

/**
 * Whether a text names a file anywhere, as a person writes it or as an address does
 * (`my%20cat.jpg`), and not only one with a longer name.
 *
 * @param {string} text - The text.
 * @param {string} file - The file's name, with a folder before it or not.
 * @returns {boolean}
 */
function namesFile(text, file) {
  return [file, encodeURI(file)].some((name) => new RegExp(`(?<![\\p{L}\\p{N}._-])${escapeRegex(name)}(?![\\p{L}\\p{N}])`, 'u').test(text));
}

/**
 * Which files of its folder a post shows: its header picture, by the website's own rule, and
 * each file its text or its front matter names.
 *
 * @param {object} post
 * @param {string} post.path - The post's file, whose name the header picture may have.
 * @param {string} post.text - The whole file.
 * @param {Array<{ path: string }>} post.files - What its picture folder holds, as `files.list()` answers it.
 * @param {{ path: string }} post.target - The web target, as cmsContext() answers it.
 * @returns {string[]} The paths, from the root of the repo.
 * @throws {Error} When the front matter cannot be read, as readPostFile() throws.
 */
function picturesShownBy({ path, text, files, target }) {
  const { image, id } = readPostFile(text).parsed.post;
  const fileAt = (address) => `${target.path}/src${address}`;
  const header = fileAt(postPicture({ image, id, slug: postNameOf(path).slug }, (address) => files.some((file) => file.path === fileAt(address))));

  return files.map((file) => file.path).filter((file) => file === header || namesFile(text, file.split('/').pop()));
}

module.exports = {
  POSTS_DIR,
  postsFolder,
  picturesFolder,
  folderIdOf,
  postNameOf,
  isPostOf,
  readPostFile,
  postIdOf,
  namesFile,
  picturesShownBy,
};
