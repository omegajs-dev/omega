/**
 * What the other posts of a website say of one post's pictures: a delete and an edit take
 * away only what none of them needs.
 */
const { escapeRegex } = require('@omega.js/devkit/escape-regex');
const { picturesFolder, postIdOf, namesFile } = require('../../../helpers/post-files.js');

// Whether a text names the id anywhere, and not only a longer one it is a part of
function namesId(text, id) {
  return new RegExp(`(?<![A-Za-z0-9])${escapeRegex(id)}(?![A-Za-z0-9])`).test(text);
}

/**
 * Read what posts say, each text once: the same sha is the same text, on both branches.
 *
 * @param {object} place - What `files.remove()` and `files.write()` hand their `pick`.
 * @param {Array<{ path: string, sha: string }>} posts - The posts.
 * @param {Map<string, object>} claims - What was read so far, by the file's sha. The new ones join it.
 * @param {string} [folder] - A picture folder. With one the whole text is read, and kept where it names the folder.
 */
async function readClaims(place, posts, claims, folder) {
  const texts = await place.texts(posts.filter((post) => !claims.has(post.sha)), { topOnly: !folder });

  texts.forEach((text, sha) => claims.set(sha, { ...postIdOf(text), ...(folder && text.includes(folder) && { text }) }));
}

/**
 * The pictures of a post that no other post needs. Another post with the same id keeps them
 * all, and so does one that cannot be read and names it.
 *
 * @param {object} ctx - The request's context.
 * @param {object} place - What `files.remove()` and `files.write()` hand their `pick`.
 * @param {object} post - The post: its `path`, its `id` and its `target`, with `posts`, every post of the place, and `claims`, as readClaims() takes them.
 * @param {string[]} post.pictures - The paths that would go. The other posts are read only when there are some.
 * @param {boolean} [post.byName] - Whether one that another post names stays too.
 * @returns {Promise<string[]>} The paths that may go.
 */
async function unneededPictures(ctx, place, { path, id, target, posts, claims, pictures, byName = false }) {
  if (!pictures.length) {
    return [];
  }

  const folder = picturesFolder(target, id);
  const folderName = folder.split('/').pop();
  const others = posts.filter((file) => file.path !== path);

  await readClaims(place, others, claims, byName ? folderName : null);

  const twin = others.find((file) => claims.get(file.sha).id === id);

  if (twin) {
    ctx.log(`unneededPictures(): ${folder} stays on ${place.name}, ${twin.path} has the same id`);
    return [];
  }

  // The website's build reads front matter that is refused here, so such a post may be live
  const unread = others.find((file) => namesId(claims.get(file.sha).unread ?? '', id));

  if (unread) {
    ctx.log(`unneededPictures(): ${folder} stays on ${place.name}, ${unread.path} cannot be read and names the same id`);
    return [];
  }

  return pictures.filter((picture) => {
    // `post-1234/cat.jpg`: the name alone may be a picture of the other post's own
    const address = `${folderName}${picture.slice(folder.length)}`;
    const user = others.find((file) => namesFile(claims.get(file.sha).text ?? '', address));

    if (user) ctx.log(`unneededPictures(): ${picture} stays on ${place.name}, ${user.path} names it`);

    return !user;
  });
}

module.exports = { readClaims, unneededPictures };
