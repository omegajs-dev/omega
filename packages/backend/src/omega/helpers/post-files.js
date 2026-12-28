/**
 * The files of a website's posts, as the brand's repo on GitHub holds them: where they and
 * their pictures lie, what a file's name says, the files of one folder, the texts of many
 * files at once, and what one post's text says. Everything here reads; the writes live in
 * routes/admin/lib/deploy-branch.js.
 */
const { parse } = require('yaml');
const { postPictureFolder } = require('@omega.js/devkit/post-picture');

// A post's file: its date, then its slug
const POST_FILE = /(?:^|\/)(?:(\d{4}-\d{2}-\d{2})-)?([^/]+)\.(?:md|html)$/;

// The most files one request for texts names. GitHub refuses a query that asks for too much
const TEXTS_PER_REQUEST = 100;

/**
 * The folder a website's posts lie in, from the root of the repo.
 *
 * @param {{ path: string }} target - The web target, as cmsContext() answers it.
 * @returns {string} e.g. `targets/web/src/_posts`.
 */
function postsFolder(target) {
  return `${target.path}/src/_posts`;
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
 * Every file under a folder of the repo, those in its subfolders included.
 *
 * @param {object} options - Options, with the authenticated `octokit`.
 * @param {string} options.owner - The repo's owner.
 * @param {string} options.repo - The repo's bare name.
 * @param {string} options.folder - The folder from the root of the repo, no slash at its end.
 * @param {string} [options.at] - The sha of the commit to read, the default branch's head when omitted.
 * @param {boolean} [options.nested] - `false` leaves the files of its subfolders out.
 * @returns {Promise<{ files: Array<{ path: string, sha: string }>, truncated: boolean }>} Each path from the root of the repo. A folder that is not there has no files.
 * @throws {Error} On any failure but a 404.
 */
async function folderFiles({ octokit, owner, repo, folder, at = 'HEAD', nested = true }) {
  // GitHub reads any value of `recursive` as a yes, so a no leaves it out
  const list = await octokit.rest.git.getTree({ owner, repo, tree_sha: `${at}:${folder}`, ...(nested && { recursive: '1' }) }).catch((e) => {
    if (e.status === 404) return null;
    throw e;
  });

  if (!list) {
    return { files: [], truncated: false };
  }

  const files = list.data.tree
    .filter((entry) => entry.type === 'blob')
    .map((entry) => ({ path: `${folder}/${entry.path}`, sha: entry.sha }));

  return { files, truncated: list.data.truncated };
}

/**
 * folderFiles(), for a caller that a part of the list would mislead.
 *
 * @param {object} options - As folderFiles() takes them.
 * @returns {Promise<Array<{ path: string, sha: string }>>} The files.
 * @throws {Error} When GitHub cut the list short, or as folderFiles() throws.
 */
async function wholeFolder(options) {
  const { files, truncated } = await folderFiles(options);

  if (truncated) {
    throw new Error(`GitHub cut the list of ${options.folder} short`);
  }

  return files;
}

/**
 * The texts of many files, by their shas, 100 files to a request.
 *
 * @param {object} options - Options, with the authenticated `octokit`.
 * @param {string} options.owner - The repo's owner.
 * @param {string} options.repo - The repo's bare name.
 * @param {string[]} options.shas - The files' shas, as folderFiles() answers them. One named twice is asked for once.
 * @param {boolean} [options.topOnly] - Whether the top of each text will do, for a caller that reads the front matter alone. A huge text then comes as far as GitHub answers it.
 * @returns {Promise<Map<string, string>>} Each file's text by its sha, '' for a file that is no text.
 * @throws {Error} When GitHub refuses a request, does not have one of the files, or answers a text cut short that has to be whole.
 */
async function fileTexts({ octokit, owner, repo, shas, topOnly = false }) {
  const wanted = [...new Set(shas)];
  const texts = new Map();

  for (let start = 0; start < wanted.length; start += TEXTS_PER_REQUEST) {
    const page = wanted.slice(start, start + TEXTS_PER_REQUEST);
    const files = page.map((sha, index) => `file${index}: object(oid: "${sha}") { ... on Blob { text isTruncated } }`);
    const { repository } = await octokit.graphql(
      `query ($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${files.join('\n')} } }`,
      { owner, name: repo },
    );

    page.forEach((sha, index) => {
      const file = repository[`file${index}`];

      // A missing file must never read as one with nothing in it
      if (!file) throw new Error(`GitHub has no file ${sha} in ${owner}/${repo}`);

      // Half a text must never read as the whole one: an edit made on it would save that half
      if (file.isTruncated && !topOnly) throw new Error(`The text of the file ${sha} in ${owner}/${repo} comes cut short from GitHub`);

      texts.set(sha, file.text ?? '');
    });
  }

  return texts;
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

module.exports = { postsFolder, picturesFolder, postNameOf, isPostOf, folderFiles, wholeFolder, fileTexts, readPostFile };
