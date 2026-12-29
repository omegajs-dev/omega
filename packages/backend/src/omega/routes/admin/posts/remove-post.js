/**
 * What DELETE /admin/posts takes out of a website's files: the post's file and its image
 * folder, on each branch of the repo, or on this computer, where the post still is.
 */
const { escapeRegex } = require('@omega.js/devkit/escape-regex');
const { wholeFolder } = require('../../../helpers/site-files/index.js');
const { postsFolder, picturesFolder, readPostFile } = require('../../../helpers/post-files.js');

// A post's id as text, so `1234` and `"1234"` are one, null when it has none. A text whose
// front matter cannot be read comes back whole, as `unread`
function postIdOf(text) {
  try {
    const id = readPostFile(text).parsed?.post?.id;

    return { id: id ? String(id) : null };
  } catch (e) {
    return { id: null, unread: text };
  }
}

// Whether a text names the id anywhere, and not only a longer one it is a part of
function namesId(text, id) {
  return new RegExp(`(?<![A-Za-z0-9])${escapeRegex(id)}(?![A-Za-z0-9])`).test(text);
}

/**
 * Delete a post wherever it still is. Its image folder is named by the id in its front
 * matter, and stays when none can be read or another post there has it too.
 *
 * @param {object} ctx - The request's context.
 * @param {object} files - The website's files, as cmsWriteContext() answers them.
 * @param {string} path - The post's file, from the root of the repo.
 * @param {{ path: string }} target - The web target, as cmsWriteContext() answers it.
 * @returns {Promise<boolean>} Whether something went: false for a post that is nowhere.
 * @throws {Error} For a post a local run did not make, or when GitHub fails.
 */
async function removePost(ctx, files, path, target) {
  // Each post's id by its file's sha, for both branches: the same sha is the same text
  const ids = new Map();

  const pick = async (place) => {
    const readIds = async (posts) => {
      const texts = await place.texts(posts.filter((post) => !ids.has(post.sha)), { topOnly: true });

      texts.forEach((text, sha) => ids.set(sha, postIdOf(text)));
    };

    const posts = await wholeFolder(place, postsFolder(target));
    const post = posts.find((file) => file.path === path);

    if (!post) {
      return [];
    }

    await readIds([post]);
    const { id } = ids.get(post.sha);

    // An id with a slash names a part of another post's folder, never one of its own
    if (!id || id.includes('/')) {
      ctx.warn(`removePost(): no post.id in ${path}, its pictures stay`);
      return [path];
    }

    const folder = picturesFolder(target, id);
    const pictures = await wholeFolder(place, folder);

    // Only a folder that holds something costs the read of the other posts
    if (!pictures.length) {
      return [path];
    }

    const others = posts.filter((file) => file.path !== path);
    await readIds(others);
    const twin = others.find((file) => ids.get(file.sha).id === id);

    if (twin) {
      ctx.log(`removePost(): ${folder} stays on ${place.name}, ${twin.path} has the same id`);
      return [path];
    }

    // The website's build reads front matter that is refused here, so such a post may be live
    const unread = others.find((file) => namesId(ids.get(file.sha).unread ?? '', id));

    if (unread) {
      ctx.log(`removePost(): ${folder} stays on ${place.name}, ${unread.path} cannot be read and names the same id`);
      return [path];
    }

    return [path, ...pictures.map((file) => file.path)];
  };

  return files.remove({ pick, message: `📦 admin/posts:delete ${path}` });
}

module.exports = { removePost };
