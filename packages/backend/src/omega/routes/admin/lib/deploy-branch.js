/**
 * The DEPLOY branch, for every admin publish that writes repo content.
 *
 * The default branch is the record the site is authored on; the DEPLOY branch is
 * what CI builds. A post committed only to the default branch never builds, so every
 * publish reaches both: `writeFileBothBranches` for a one-file write,
 * `commitTreeToDeployBranch` for the post CREATE's Git Trees commit.
 *
 * A brand nobody has deployed locally yet has no deploy branch: the write lands on
 * the default branch alone and the caller is told so.
 */
const { SNAPSHOT_REF } = require('@omega.js/devkit/deploy');

/**
 * The deploy branch's head, and the one read that answers whether it exists.
 *
 * @param {object} options - Options.
 * @param {object} options.octokit - The authenticated Octokit.
 * @param {string} options.owner - The source repo's owner.
 * @param {string} options.repo - The source repo's bare name.
 * @returns {Promise<{ sha: string }|null>} The head, or null when the brand has
 *   never been deployed locally.
 * @throws {Error} On any failure but a 404: a refused token (401, 403) or GitHub
 *   being down must never read as a branch nobody has pushed yet.
 */
async function deployBranchHead({ octokit, owner, repo }) {
  const head = await octokit.rest.git.getRef({ owner, repo, ref: `heads/${SNAPSHOT_REF}` }).catch((e) => {
    if (e.status === 404) return null;
    throw e;
  });

  return head ? { sha: head.data.object.sha } : null;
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

  const base = await octokit.rest.git.getCommit({ owner, repo, commit_sha: head.sha });
  const written = await octokit.rest.git.createTree({
    owner, repo, base_tree: base.data.tree.sha, tree,
  });
  const commit = await octokit.rest.git.createCommit({
    owner, repo, message, tree: written.data.sha, parents: [head.sha],
  });

  await octokit.rest.git.updateRef({ owner, repo, ref: `heads/${SNAPSHOT_REF}`, sha: commit.data.sha });

  ctx.log(`deploy-branch(): ${what} committed to ${SNAPSHOT_REF} as ${commit.data.sha}`);

  return { deployBranch: true, sha: commit.data.sha };
}

module.exports = { writeFileBothBranches, commitTreeToDeployBranch, deployBranchHead };
