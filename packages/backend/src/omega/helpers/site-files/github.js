/**
 * A website's files in the brand's repo on GitHub: the maker of `files` (index.js) a
 * deployed backend reads and writes them through.
 *
 * Every change reaches TWO branches. The default one is the record the site is authored
 * on; the DEPLOY branch is what CI builds, so a change on the default one alone never
 * reaches the site. A brand nobody has deployed locally yet has no deploy branch: a write
 * lands on the default branch alone, and the caller is told so.
 */
const { posix } = require('node:path');
const { Octokit } = require('@octokit/rest');
const { sourceRepo, repoMissing } = require('@omega.js/config');
const { SNAPSHOT_REF, buildDispatch, dispatchWorkflow } = require('@omega.js/devkit/deploy');
const { defaultBranchOf } = require('@omega.js/devkit/deploy-snapshot');
const { composedWorkflowNameFor } = require('@omega.js/devkit/ci-workflows');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const env = require('../../libraries/env.js');
const { redactTextForLog } = require('../log-redaction.js');
const { assertUnchanged } = require('./changed-meanwhile.js');

// The most files one request for texts names. GitHub refuses a query that asks for too much
const TEXTS_PER_REQUEST = 100;

const WORKFLOW = 'build.yml';

// ---- Reading

/**
 * Every file under a folder of the repo.
 *
 * @param {{ octokit: object, owner: string, repo: string }} repository - The authenticated client, the repo's owner and its bare name.
 * @param {string} folder - The folder from the root of the repo, no slash at its end.
 * @param {object} options - `at`, the commit to read, and `nested`, as `files.list()` takes it.
 * @returns {Promise<{ files: Array<{ path: string, sha: string }>, truncated: boolean }>} A folder that is not there has no files.
 * @throws {Error} On any failure but a 404.
 */
async function folderFiles({ octokit, owner, repo }, folder, { at, nested = true }) {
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
 * The texts of many files by their shas, 100 files to a request.
 *
 * @param {object} repository - As folderFiles() takes it.
 * @param {Array<{ sha: string }>} files - The files, as folderFiles() answers them. A sha named twice is asked for once.
 * @param {object} [options] - `topOnly`, as `files.texts()` takes it.
 * @returns {Promise<Map<string, string>>} Each file's text by its sha, '' for a file that is no text.
 * @throws {Error} When GitHub refuses a request, does not have one of the files, or answers a text cut short that has to be whole.
 */
async function fileTexts({ octokit, owner, repo }, files, { topOnly = false } = {}) {
  const wanted = [...new Set(files.map((file) => file.sha))];
  const texts = new Map();

  for (let start = 0; start < wanted.length; start += TEXTS_PER_REQUEST) {
    const page = wanted.slice(start, start + TEXTS_PER_REQUEST);
    const objects = page.map((sha, index) => `file${index}: object(oid: "${sha}") { ... on Blob { text isTruncated } }`);
    const { repository } = await octokit.graphql(
      `query ($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${objects.join('\n')} } }`,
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
 * One path of a branch, as the contents API answers it.
 *
 * @param {object} repository - As folderFiles() takes it.
 * @param {string} path - The path from the root of the repo.
 * @param {string} [ref] - The branch, the default one when omitted.
 * @returns {Promise<object|null>} GitHub's own answer, null for a path that is not there.
 * @throws {Error} On any failure but a 404.
 */
async function contentAt({ octokit, owner, repo }, path, ref) {
  const answer = await octokit.rest.repos.getContent({ owner, repo, path, ...(ref && { ref }) }).catch((e) => {
    if (e.status === 404) return null;
    throw e;
  });

  return answer && answer.data;
}

/**
 * `files.read()`: one file of the default branch.
 *
 * @param {object} repository - As folderFiles() takes it.
 * @param {string} path - The path from the root of the repo.
 * @returns {Promise<{ sha: string|null, size: number|null, bytes: Buffer|null }|null>} As `files.read()` answers it.
 */
async function readFile(repository, path) {
  const found = await contentAt(repository, path);

  if (!found) {
    return null;
  }

  // A folder is a list of its files; a link and a submodule have no content either
  if (typeof found.content !== 'string') {
    return { sha: null, size: null, bytes: null };
  }

  // Of a file over 1 MB GitHub answers its size alone
  return { sha: found.sha, size: found.size, bytes: found.encoding === 'none' ? null : Buffer.from(found.content, 'base64') };
}

// ---- The two branches

// One branch's head, null for a branch that is not there. Any failure but a 404 is thrown:
// a refused token (401, 403) or GitHub being down must never read as a missing branch
async function branchHead({ octokit, owner, repo }, branch) {
  const ref = `heads/${branch}`;
  const head = await octokit.rest.git.getRef({ owner, repo, ref }).catch((e) => {
    if (e.status === 404) return null;
    throw e;
  });

  return head ? { name: branch, ref, sha: head.data.object.sha } : null;
}

// The default branch's head, the one GitHub names, since every read with no branch is of that
async function defaultBranchHead(repository) {
  const { owner, repo } = repository;
  const name = await defaultBranchOf({ owner, repo, token: env.get('GH_TOKEN') });
  const head = name && await branchHead(repository, name);

  if (!head) {
    throw new Error(`No ${name || 'default'} branch on ${owner}/${repo}`);
  }

  return head;
}

// The deploy branch's head, null when the brand has never been deployed locally: the one
// read that answers whether it exists
function deployBranchHead(repository) {
  return branchHead(repository, SNAPSHOT_REF);
}

// ---- Writing

/**
 * One commit on a branch's head: the tree, the commit, then the branch moves to it. It is
 * never forced, so GitHub refuses it when the branch moved after its head was read.
 *
 * @param {object} repository - As folderFiles() takes it.
 * @param {object} commit
 * @param {{ ref: string, sha: string }} commit.head - The head, as branchHead() answers it.
 * @param {object[]} commit.tree - The tree items (path, mode, type, sha), laid on what the head holds. A `sha: null` deletes the file.
 * @param {string} commit.message - The commit message.
 * @returns {Promise<string>} The new commit's sha.
 */
async function commitTree({ octokit, owner, repo }, { head, tree, message }) {
  const base = await octokit.rest.git.getCommit({ owner, repo, commit_sha: head.sha });
  const written = await octokit.rest.git.createTree({
    owner, repo, base_tree: base.data.tree.sha, tree,
  });
  const commit = await octokit.rest.git.createCommit({
    owner, repo, message, tree: written.data.sha, parents: [head.sha],
  });

  await octokit.rest.git.updateRef({ owner, repo, ref: head.ref, sha: commit.data.sha });

  return commit.data.sha;
}

/**
 * Write ONE file to both branches, through the contents API.
 *
 * @param {object} repository - As folderFiles() takes it.
 * @param {{ path: string, bytes: Buffer }} file - The file.
 * @param {string} message - The commit message, used on both branches.
 * @returns {Promise<boolean>} Whether the deploy branch got it too.
 */
async function writeFile(repository, { path, bytes }, message) {
  const { octokit, owner, repo } = repository;
  const content = bytes.toString('base64');
  const known = (await contentAt(repository, path))?.sha;

  // The record, first and unconditionally: whatever happens to the deploy
  // branch, the file exists in the branch the site is authored on
  await octokit.rest.repos.createOrUpdateFileContents({ owner, repo, path, sha: known, message, content });

  if (!await deployBranchHead(repository)) {
    return false;
  }

  // The file's sha on THAT branch: the two branches hold different commits, so
  // the default branch's sha would be rejected as out of date here
  const deployed = await contentAt(repository, path, SNAPSHOT_REF);

  await octokit.rest.repos.createOrUpdateFileContents({ owner, repo, path, branch: SNAPSHOT_REF, sha: deployed?.sha, message, content });

  return true;
}

/**
 * Both branches as they are now, the default one first, each with what `pick` says of it. A
 * change asks them all before its first commit, so a read that fails changes none.
 *
 * @param {object} repository - As folderFiles() takes it.
 * @param {function} pick - As `files.write()` and `files.remove()` take it.
 * @returns {Promise<Array<{ head: object, paths: string[]|null }>>} The default branch alone for a brand with no deploy branch.
 */
async function pickedBranches(repository, pick) {
  const heads = [await defaultBranchHead(repository), await deployBranchHead(repository)].filter(Boolean);
  const picked = [];

  for (const head of heads) {
    // Read at the head's own commit, so what is read is what the new commit stands on
    picked.push({ head, paths: await pick({ name: head.name, ...filesAt(repository, head.sha) }) });
  }

  return picked;
}

// The tree items that take these files away. GitHub refuses one the branch does not hold
const goneItems = (paths) => paths.map((path) => ({ path, mode: '100644', type: 'blob', sha: null }));

/**
 * Write files, and take others away, in ONE commit on each branch, through the Git Trees API.
 * Each stands on what its branch holds: a tree cut from the other one would deploy its files
 * away. A blob belongs to the repo, so nothing uploads twice.
 *
 * @param {object} ctx - The request's context.
 * @param {object} repository - As folderFiles() takes it.
 * @param {Array<{ path: string, bytes?: Buffer, sha?: string }>} files - The files, as `files.write()` takes them.
 * @param {{ pick?: function, message: string }} options - `pick` as `files.write()` takes it, and the commit message of both branches.
 * @returns {Promise<boolean>} Whether there is a deploy branch, which has them too.
 * @throws {Error} A `code: 409` error when a file is another one by now than the caller read, or what `pick` throws. Nothing is written then.
 */
async function writeTree(ctx, repository, files, { pick = () => [], message }) {
  const { octokit, owner, repo } = repository;
  const branches = await pickedBranches(repository, pick);
  const [{ head: record }] = branches;

  for (const { path, sha } of files.filter((file) => file.bytes && file.sha)) {
    const { files: beside } = await folderFiles(repository, posix.dirname(path), { at: record.sha, nested: false });

    assertUnchanged(sha, beside.find((file) => file.path === path)?.sha);
  }

  const changes = branches.filter(({ paths }) => paths !== null);
  const written = [];

  for (const { path, bytes, sha } of changes.length ? files : []) {
    const blob = bytes && await octokit.rest.git.createBlob({ owner, repo, content: bytes.toString('base64'), encoding: 'base64' });

    written.push({ path, mode: '100644', type: 'blob', sha: blob ? blob.data.sha : sha });
  }

  for (const { head, paths } of changes) {
    const sha = await commitTree(repository, { head, tree: [...written, ...goneItems(paths)], message });

    ctx.log(`siteFiles(): ${written.length} files written to ${head.name} and ${paths.length} removed as ${sha}`);
  }

  return branches.length > 1;
}

/**
 * `files.remove()`: one commit on each branch that holds some of the files.
 *
 * @param {object} ctx - The request's context.
 * @param {object} repository - As folderFiles() takes it.
 * @param {object} options - `{ pick, message }`, as `files.remove()` takes them.
 * @returns {Promise<boolean>} Whether a branch was changed.
 */
async function removeFiles(ctx, repository, { pick, message }) {
  const removals = (await pickedBranches(repository, pick)).filter(({ paths }) => paths.length);

  for (const { head, paths } of removals) {
    const sha = await commitTree(repository, { head, tree: goneItems(paths), message });

    ctx.log(`siteFiles(): ${paths.length} files removed from ${head.name} as ${sha}`);
  }

  return removals.length > 0;
}

/**
 * `files.publish()`: content-publish implies deploy. It dispatches the website's build
 * workflow, which has no push trigger, unless `deploy: false` opts out. A failure is not
 * fatal: the commit stands either way, and the answer says it.
 *
 * @param {object} ctx - The request's context.
 * @param {object} repository - As folderFiles() takes it.
 * @param {{ deploy?: boolean, target: string }} data - The request's data.
 * @returns {Promise<{ deploy: boolean, deployDispatched?: boolean }>} No `deployDispatched` when no build was asked for.
 */
async function startBuild(ctx, repository, data) {
  if (data.deploy === false) {
    return { deploy: false };
  }

  const { owner, repo } = repository;
  // Every target's CI has a name of its own in the SOURCE monorepo. The backend holds the
  // target's NAME and no checkout, so it asks devkit's name-taking form
  const workflow = composedWorkflowNameFor(data.target, WORKFLOW);

  try {
    // The DEPLOY branch, never the default one, whose `file:` specs name folders the runner
    // does not have. No fallback either: a green run of the wrong tree is worse than a wait
    if (!await deployBranchHead(repository)) {
      throw new Error(`no deploy branch yet: run omega deploy once from the brand (${owner}/${repo} has no ${SNAPSHOT_REF})`);
    }

    await dispatchWorkflow(buildDispatch({ owner, repo, workflow, ref: SNAPSHOT_REF }), { token: env.get('GH_TOKEN') });
    ctx.log(`siteFiles(): dispatched ${workflow} on ${owner}/${repo}@${SNAPSHOT_REF}`);

    return { deploy: true, deployDispatched: true };
  } catch (e) {
    ctx.warn(`siteFiles(): deploy dispatch failed (the commit stands): ${redactTextForLog(e.message)}`);

    return { deploy: true, deployDispatched: false };
  }
}

// ---- The door

// The two reads of `files`, at one commit
function filesAt(repository, at) {
  return {
    list: (folder, options) => folderFiles(repository, folder, { at, ...options }),
    texts: (files, options) => fileTexts(repository, files, options),
  };
}

/**
 * The website's files on GitHub. The repo is always the brand's own: a caller's value would
 * let a blogger-role user point the shared GH_TOKEN at any repo it can write.
 *
 * @param {object} ctx - The request's context.
 * @param {{ data: object }} request - The request's data. Its `githubUser` and `githubRepo` are set here, for the answers that carry them.
 * @returns {object} `files`, as index.js describes it.
 * @throws {Error} A `code: 500` error with no token or no repo.
 */
function githubFiles(ctx, { data }) {
  if (!env.has('GH_TOKEN')) {
    throw errorWithCode('GitHub API key not configured.', 500);
  }

  const source = sourceRepo(ctx.omega.config);

  if (!source) {
    throw errorWithCode(`GitHub repo not configured. ${repoMissing('source')}`, 500);
  }

  data.githubUser = source.owner;
  data.githubRepo = source.name;

  const repository = { octokit: new Octokit({ auth: env.get('GH_TOKEN') }), owner: source.owner, repo: source.name };

  return {
    ...filesAt(repository, 'HEAD'),
    read: (path) => readFile(repository, path),
    write: async (files, message, { pick } = {}) => {
      const { path } = files.at(-1);
      const deployBranch = files.length === 1 && !pick
        ? await writeFile(repository, files[0], message)
        : await writeTree(ctx, repository, files, { pick, message });

      if (deployBranch) {
        ctx.log(`siteFiles(): ${path} is on the default branch and ${SNAPSHOT_REF}`);
      } else {
        ctx.warn(`siteFiles(): no ${SNAPSHOT_REF} branch on ${source.owner}/${source.name}, so ${path} is on the default branch only. Run \`omega deploy\` once from the brand.`);
      }

      return { deployBranch };
    },
    remove: (options) => removeFiles(ctx, repository, options),
    publish: (request) => startBuild(ctx, repository, request),
  };
}

module.exports = githubFiles;
