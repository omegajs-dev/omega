/**
 * What DELETE /admin/posts takes out of a website's files: the post's file and its image
 * folder, on each branch of the repo, or on this computer, where the post still is.
 */
const { readClaims, unneededPictures } = require('./others-pictures.js');
const { wholeFolder } = require('../../../helpers/site-files/index.js');
const { postsFolder, picturesFolder } = require('../../../helpers/post-files.js');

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
  const claims = new Map();

  const pick = async (place) => {
    const posts = await wholeFolder(place, postsFolder(target));
    const post = posts.find((file) => file.path === path);

    if (!post) {
      return [];
    }

    await readClaims(place, [post], claims);
    const { id } = claims.get(post.sha);

    if (!id) {
      ctx.warn(`removePost(): no post.id in ${path}, its pictures stay`);
      return [path];
    }

    const pictures = (await wholeFolder(place, picturesFolder(target, id))).map((file) => file.path);

    return [path, ...await unneededPictures(ctx, place, { path, id, target, posts, claims, pictures })];
  };

  return files.remove({ pick, message: `📦 admin/posts:delete ${path}` });
}

module.exports = { removePost };
