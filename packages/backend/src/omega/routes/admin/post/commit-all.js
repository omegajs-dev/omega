/**
 * The one commit POST /admin/post makes: every file (images + post) through the
 * Git Trees API, then the same tree on the deploy branch.
 */
const { defaultBranchHead, commitTree, commitTreeToDeployBranch } = require('../lib/deploy-branch.js');

// Helper: Commit all files (images + post) in a single commit using Git Trees API
async function commitAll(ctx, octokit, data, files) {
  const owner = data.githubUser;
  const repo = data.githubRepo;

  ctx.log('commitAll(): Committing', files.length, 'files');

  // The commit stands on the default branch as it is now
  const head = await defaultBranchHead({ octokit, owner, repo });

  ctx.log('commitAll(): Latest commit', head.sha, 'on', head.ref);

  // Create blobs for each file
  const treeItems = [];

  for (const file of files) {
    const blob = await octokit.rest.git.createBlob({
      owner: owner,
      repo: repo,
      content: file.content,
      encoding: file.encoding,
    });

    ctx.log('commitAll(): Created blob for', file.path, blob.data.sha);

    treeItems.push({
      path: file.path,
      mode: '100644',
      type: 'blob',
      sha: blob.data.sha,
    });
  }

  // Create the commit
  const postPath = files[files.length - 1].path;
  const message = `📦 admin/post:create ${postPath}`;
  const commitSha = await commitTree({ octokit, owner, repo, head, tree: treeItems, message });

  ctx.log('commitAll(): Created commit', commitSha);

  // The same files, on the branch CI builds. The blobs above are repo-level
  // objects, so the tree items are reused and nothing uploads twice; a brand
  // with no deploy branch yet keeps the commit above and is told so.
  const deployed = await commitTreeToDeployBranch({
    ctx,
    octokit,
    owner: owner,
    repo: repo,
    tree: treeItems,
    message: message,
    what: postPath,
  });

  data.deployBranch = deployed.deployBranch;

  return commitSha;
}

module.exports = { commitAll };
