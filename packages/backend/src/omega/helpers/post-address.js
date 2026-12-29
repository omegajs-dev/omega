/**
 * Who has an address of a website's blog: the one place that knows. An address belongs to
 * one post, and a post's file name says which it is, in whatever folder and of whatever day.
 * An address somebody typed into a post as `permalink` is the website's build's to find.
 */
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { wholeFolder } = require('./site-files/index.js');
const { postsFolder, postNameOf, postIdOf } = require('./post-files.js');

// What each refusal is about, as a person reads it
const addressOf = (slug) => `/blog/${slug}`;

/**
 * Every post a website has at an address.
 *
 * @param {object} place - `files`, or what `files.write()` and `files.remove()` hand their `pick`.
 * @param {{ path: string }} target - The web target, as cmsContext() answers it.
 * @param {string} slug - The last part of the address, capitals included.
 * @returns {Promise<Array<{ path: string, sha: string }>>}
 * @throws {Error} When the list of the posts came cut short, which could hide one, or cannot be had.
 */
async function postsAt(place, target, slug) {
  const files = await wholeFolder(place, postsFolder(target));

  return files.filter((file) => postNameOf(file.path)?.slug === slug);
}

/**
 * What a writer may do with an address. It is free, or this very post has it already.
 *
 * @param {object} place - As postsAt() takes it.
 * @param {object} post - The post to write: its `target` and its `slug`.
 * @param {string|number} [post.id] - A new post's id: one there with the same id is the same post, sent again.
 * @param {string} [post.path] - The file that is written, for a writer that knows it.
 * @returns {Promise<string|null>} This very post's path, null for a free address.
 * @throws {Error} A `code: 409` error for an address another post has, or as postsAt() throws.
 */
async function claimAddress(place, { target, slug, id, path }) {
  const posts = await postsAt(place, target, slug);

  if (!posts.length) {
    return null;
  }

  const texts = id ? await place.texts(posts, { topOnly: true }) : new Map();
  const same = posts.find((post) => post.path === path || (id && postIdOf(texts.get(post.sha)).id === String(id)));

  if (!same) {
    throw errorWithCode(`A post has the address ${addressOf(slug)} already: ${posts[0].path}. Choose another address, or change that post.`, 409);
  }

  return same.path;
}

/**
 * The refusal of a read that would have to guess which of several posts is meant.
 *
 * @param {string} slug - The last part of the address.
 * @param {Array<{ path: string }>} posts - The posts that have it.
 * @returns {string} What the 409 says.
 */
function sharedAddress(slug, posts) {
  return `${posts.length} posts have the address ${addressOf(slug)}: ${posts.map((post) => post.path).join(', ')}. Delete one of them, or give its file another name.`;
}

module.exports = { postsAt, claimAddress, sharedAddress };
