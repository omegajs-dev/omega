/**
 * The cleanup of the real files a live GitHub case puts in the brand's repo, shared by the
 * suites of `admin/posts`. `_`-prefixed: a helper, never a suite.
 */
const { Octokit } = require('@octokit/rest');
const { SNAPSHOT_REF } = require('../../dist/vendor/devkit/deploy.js');

/**
 * Delete the files from the default branch and the deploy branch, then cancel any workflow run
 * the test's commits started. It belongs in an `after` hook: a step after a failed one never runs.
 *
 * @param {object} post
 * @param {string} post.owner - The repo's owner.
 * @param {string} post.repo - The repo's bare name.
 * @param {string[]} post.paths - What to delete, each a file or a folder with every file in it.
 * @returns {Promise<void>}
 * @throws {Error} On GitHub's first answer other than a 404, naming the path that may still be there.
 */
async function removeLivePost({ owner, repo, paths }) {
  const octokit = new Octokit({ auth: process.env.GH_TOKEN });
  let failure = null;

  // The routes write both branches, and a file has a sha of its own on each
  for (const branch of [undefined, SNAPSHOT_REF]) {
    for (const path of paths) {
      try {
        const { data } = await octokit.rest.repos.getContent({ owner, repo, path, ref: branch });

        // GitHub answers a list for a folder, and the file itself for a file
        for (const file of [data].flat()) {
          await octokit.rest.repos.deleteFile({
            owner,
            repo,
            path: file.path,
            message: `🧹 @omega.js/backend test cleanup: delete ${file.name}`,
            sha: file.sha,
            branch,
          });
        }
      } catch (e) {
        // A 404 is a file this branch never had. Any other error waits for the end, so every
        // path gets its try before the run says what it left behind.
        if (e.status !== 404) failure ??= new Error(`${path} may still be in ${owner}/${repo} (${branch || 'default branch'}): ${e.message}`, { cause: e });
      }
    }
  }

  try {
    const { data: runs } = await octokit.rest.actions.listWorkflowRunsForRepo({ owner, repo, status: 'in_progress', per_page: 10 });

    for (const run of runs.workflow_runs) {
      if (run.head_commit?.message?.includes('@omega.js/backend test')) {
        try {
          await octokit.rest.actions.cancelWorkflowRun({ owner, repo, run_id: run.id });
        } catch (e) {
          // May already be completed, ignore
        }
      }
    }
  } catch (e) {
    // Workflow cancellation failed, not critical
  }

  if (failure) throw failure;
}

module.exports = { removeLivePost };
