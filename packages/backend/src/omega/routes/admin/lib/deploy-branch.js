/**
 * The two branches every admin change of repo content reaches. The default branch is the
 * record the site is authored on; the DEPLOY branch is what CI builds, so a change on the
 * default branch alone never reaches the site: `writeFileBothBranches` for a one-file
 * write, `commitTreeToDeployBranch` for the post CREATE's Git Trees commit,
 * `removeFilesBothBranches` for a delete.
 *
 * A brand nobody has deployed locally yet has no deploy branch: a write lands on
 * the default branch alone and the caller is told so.
 */
const { SNAPSHOT_REF } = require('@omega.js/devkit/deploy');

// One branch's head, null for a branch that is not there. Any failure but a 404 is thrown:
// a refused token (401, 403) or GitHub being down must never read as a missing branch
async function branchHead({ octokit, owner, repo }, branch) {
  const ref = `heads/${branch}`;
  const head = await octokit.rest.git.getRef({ owner, repo, ref }).catch((e) => {
    if (e.status === 404) return null;
    throw e;
  });

  return head ? { ref, sha: head.data.object.sha } : null;
}

/**
 * The default branch's head: `master`, else `main`.
 *
 * @param {object} repository - `{ octokit, owner, repo }`: the authenticated Octokit, the source repo's owner and its bare name.
 * @returns {Promise<{ ref: string, sha: string }>} The head, its `ref` as `heads/main`.
 * @throws {Error} When the repo has neither, or GitHub fails.
 */
async function defaultBranchHead(repository) {
  const head = await branchHead(repository, 'master') || await branchHead(repository, 'main');

  if (!head) {
    throw new Error(`No master or main branch on ${repository.owner}/${repository.repo}`);
  }

  return head;
}

/**
 * The deploy branch's head, and the one read that answers whether it exists.
 *
 * @param {object} repository - As defaultBranchHead() takes it.
 * @returns {Promise<{ ref: string, sha: string }|null>} The head, or null when the brand has
 *   never been deployed locally.
 * @throws {Error} On any failure but a 404.
 */
async function deployBranchHead(repository) {
  return branchHead(repository, SNAPSHOT_REF);
}

/**
 * One commit on a branch's head: the tree, the commit, then the branch moves to it. It is
 * never forced, so GitHub refuses it when the branch moved after its head was read.
 *
 * @param {object} options - Options, with the authenticated `octokit`.
 * @param {string} options.owner - The source repo's owner.
 * @param {string} options.repo - The source repo's bare name.
 * @param {{ ref: string, sha: string }} options.head - The head, as defaultBranchHead() or deployBranchHead() answers it.
 * @param {object[]} options.tree - The tree items (path, mode, type, sha), laid on what the head holds. A `sha: null` deletes the file.
 * @param {string} options.message - The commit message.
 * @returns {Promise<string>} The new commit's sha.
 */
async function commitTree({ octokit, owner, repo, head, tree, message }) {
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

/** The ONE line a publish prints when the brand has no deploy branch yet. */
function warnNoDeployBranch(ctx, { owner, repo, what }) {
  ctx.warn(`deploy-branch(): no ${SNAPSHOT_REF} branch on ${owner}/${repo}, so ${what} is on the default branch only. Run \`omega deploy\` once from the brand.`);
}

/**
 * Write ONE file to both branches (contents API).
 *
 * @param {object} options - Options, with the request's `ctx` and its authenticated `octokit`.
 * @param {string} options.owner - The source repo's owner.
 * @param {string} options.repo - The source repo's bare name.
 * @param {string} options.path - The file's repo path.
 * @param {string} options.message - The commit message, used on both branches.
 * @param {string} options.content - The file's contents (utf8, base64 encoded here).
 * @param {string} [options.sha] - The file's existing sha ON THE DEFAULT BRANCH.
 * @returns {Promise<{ result: object, deployBranch: boolean }>} The default branch's write, and whether the deploy branch got it too.
 */
async function writeFileBothBranches({ ctx, octokit, owner, repo, path, message, content, sha }) {
  const encoded = Buffer.from(content).toString('base64');

  // The record, first and unconditionally: whatever happens to the deploy
  // branch, the post exists in the branch the site is authored on.
  const result = await octokit.rest.repos.createOrUpdateFileContents({
    owner, repo, path, sha, message, content: encoded,
  });

  if (!await deployBranchHead({ octokit, owner, repo })) {
    warnNoDeployBranch(ctx, { owner, repo, what: path });
    return { result, deployBranch: false };
  }

  // The file's sha on THAT branch: the two branches hold different commits, so
  // the default branch's sha would be rejected as out of date here.
  const existing = await octokit.rest.repos.getContent({ owner, repo, path, ref: SNAPSHOT_REF }).catch((e) => e);

  if (existing instanceof Error && existing.status !== 404) {
    throw existing;
  }

  await octokit.rest.repos.createOrUpdateFileContents({
    owner,
    repo,
    path,
    branch: SNAPSHOT_REF,
    sha: existing instanceof Error ? undefined : existing?.data?.sha,
    message,
    content: encoded,
  });

  ctx.log(`deploy-branch(): ${path} written to the default branch and ${SNAPSHOT_REF}`);

  return { result, deployBranch: true };
}

/**
 * Commit an already-built TREE to the deploy branch, on top of what that branch holds.
 * The default-branch tree's items are reused: a blob is repo-level, so nothing uploads twice.
 *
 * @param {object} options - Options, with the request's `ctx` and its authenticated `octokit`.
 * @param {string} options.owner - The source repo's owner.
 * @param {string} options.repo - The source repo's bare name.
 * @param {object[]} options.tree - The tree items (path, mode, type, sha).
 * @param {string} options.message - The commit message.
 * @param {string} options.what - What is being committed, for the warning line.
 * @returns {Promise<{ deployBranch: boolean, sha: string|null }>} Whether the deploy branch got the commit, and its sha.
 */
async function commitTreeToDeployBranch({ ctx, octokit, owner, repo, tree, message, what }) {
  const head = await deployBranchHead({ octokit, owner, repo });

  if (!head) {
    warnNoDeployBranch(ctx, { owner, repo, what });
    return { deployBranch: false, sha: null };
  }

  const sha = await commitTree({ octokit, owner, repo, head, tree, message });

  ctx.log(`deploy-branch(): ${what} committed to ${SNAPSHOT_REF} as ${sha}`);

  return { deployBranch: true, sha };
}

/**
 * Take files away on both branches, one commit on each that holds some, the default branch
 * first. Both branches are read before the first commit, so a read that fails changes none.
 *
 * @param {object} options - Options, with the request's `ctx` and its authenticated `octokit`.
 * @param {string} options.owner - The source repo's owner.
 * @param {string} options.repo - The source repo's bare name.
 * @param {string} options.message - The commit message, used on both branches.
 * @param {function({ ref: string, sha: string }): Promise<string[]>} options.pick - Asked once for each branch's head: the paths to take away there, `[]` for none. GitHub refuses a path that branch does not hold.
 * @returns {Promise<boolean>} Whether a branch was changed.
 * @throws {Error} On a backend that is not deployed, before GitHub is asked, or when GitHub fails.
 */
async function removeFilesBothBranches({ ctx, octokit, owner, repo, message, pick }) {
  // Stricter than a testing check: a backend started by hand on a laptop holds the real token too
  if (!ctx.isProduction()) {
    throw new Error('Not deleted: only a deployed backend changes a website\'s repo');
  }

  const repository = { octokit, owner, repo };
  const heads = [await defaultBranchHead(repository), await deployBranchHead(repository)].filter(Boolean);
  const removals = [];

  for (const head of heads) {
    const paths = await pick(head);
    if (paths.length) removals.push({ head, paths });
  }

  for (const { head, paths } of removals) {
    const tree = paths.map((path) => ({ path, mode: '100644', type: 'blob', sha: null }));
    const sha = await commitTree({ ...repository, head, tree, message });

    ctx.log(`deploy-branch(): ${paths.length} files removed from ${head.ref} as ${sha}`);
  }

  return removals.length > 0;
}

module.exports = {
  writeFileBothBranches,
  commitTreeToDeployBranch,
  removeFilesBothBranches,
  commitTree,
  defaultBranchHead,
  deployBranchHead,
};
