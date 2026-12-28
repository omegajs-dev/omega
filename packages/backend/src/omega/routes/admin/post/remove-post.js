/**
 * What DELETE /admin/post takes out of the brand's repo: the post's file and its image
 * folder, on the default branch and on the deploy branch, each where the post still is.
 */
const { escapeRegex } = require('@omega.js/devkit/escape-regex');
const { removeFilesBothBranches } = require('../lib/deploy-branch.js');
const { postsFolder, picturesFolder, wholeFolder, fileTexts, readPostFile } = require('../../../helpers/post-files.js');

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
 * Delete a post, one commit on each branch that holds it. Its image folder is named by the
 * id in its front matter, and stays when none can be read or another post there has it too.
 *
 * @param {object} ctx - The request's context.
 * @param {object} octokit - The authenticated Octokit.
 * @param {object} data - `{ path, githubUser, githubRepo }`: the post's file from the root of the repo, and the repo.
 * @param {{ path: string }} target - The web target, as cmsWriteContext() answers it.
 * @returns {Promise<boolean>} Whether a branch was changed: false for a post on neither.
 * @throws {Error} On a backend that is not deployed, or when GitHub fails.
 */
async function removePost(ctx, octokit, data, target) {
  const repository = { octokit, owner: data.githubUser, repo: data.githubRepo };

  // Each post's id by its file's sha, for both branches: the same sha is the same text
  const ids = new Map();

  const readIds = async (files) => {
    const shas = files.map((file) => file.sha).filter((sha) => !ids.has(sha));
    const texts = await fileTexts({ ...repository, shas, topOnly: true });

    texts.forEach((text, sha) => ids.set(sha, postIdOf(text)));
  };

  const pick = async (head) => {
    // Listed at the head's own commit, so what is read is what the new commit stands on
    const filesOf = (folder) => wholeFolder({ ...repository, folder, at: head.sha });
    const posts = await filesOf(postsFolder(target));
    const post = posts.find((file) => file.path === data.path);

    if (!post) {
      return [];
    }

    await readIds([post]);
    const { id } = ids.get(post.sha);

    // An id with a slash names a part of another post's folder, never one of its own
    if (!id || id.includes('/')) {
      ctx.warn(`removePost(): no post.id in ${data.path}, its pictures stay`);
      return [data.path];
    }

    const folder = picturesFolder(target, id);
    const pictures = await filesOf(folder);

    // Only a folder that holds something costs the read of the other posts
    if (!pictures.length) {
      return [data.path];
    }

    const others = posts.filter((file) => file.path !== data.path);
    await readIds(others);
    const twin = others.find((file) => ids.get(file.sha).id === id);

    if (twin) {
      ctx.log(`removePost(): ${folder} stays on ${head.ref.replace('heads/', '')}, ${twin.path} has the same id`);
      return [data.path];
    }

    // The website's build reads front matter that is refused here, so such a post may be live
    const unread = others.find((file) => namesId(ids.get(file.sha).unread ?? '', id));

    if (unread) {
      ctx.log(`removePost(): ${folder} stays on ${head.ref.replace('heads/', '')}, ${unread.path} cannot be read and names the same id`);
      return [data.path];
    }

    return [data.path, ...pictures.map((file) => file.path)];
  };

  return removeFilesBothBranches({ ctx, ...repository, message: `📦 admin/post:delete ${data.path}`, pick });
}

module.exports = { removePost };
