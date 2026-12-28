/**
 * DELETE /admin/repo/content - Delete a file of a website from the GitHub repo
 * Admin/blogger endpoint to take one file away on both branches, as POST writes it to both.
 * It starts no build, as POST starts none
 */
import path from 'node:path/posix';
import { cmsWriteContext, sitePath } from '../../../../helpers/web-target.js';
import { wholeFolder } from '../../../../helpers/post-files.js';
import { removeFilesBothBranches } from '../../lib/deploy-branch.js';

export default async ({ ctx, omega, user, data, analytics }) => {
  // The brand's own repo, and WHICH website inside it: `path` is SITE-relative
  const { octokit, source, target } = cmsWriteContext(omega.config, { user, data });
  const repository = { octokit, owner: source.owner, repo: source.name };
  const repoPath = sitePath(target, data.path);

  // The file where the branch holds it, looked for in its own folder alone
  const pick = async (head) => {
    const files = await wholeFolder({ ...repository, folder: path.dirname(repoPath), at: head.sha, nested: false });

    return files.map((file) => file.path).filter((file) => file === repoPath);
  };

  const removed = await removeFilesBothBranches({
    ctx,
    ...repository,
    message: `📦 admin/repo/content:delete ${repoPath}`,
    pick,
  }).catch(e => e);

  // GitHub's own status is never the answer's: a 404 there would read as a file that is gone
  if (removed instanceof Error) {
    return ctx.respond(removed.message, { code: 500 });
  }

  if (!removed) {
    return ctx.respond('File not found', { code: 404 });
  }

  // Track analytics
  analytics.event('admin/repo/content', { action: 'delete' });

  return ctx.respond({ success: true, deleted: data.path, repoPath, target: target.name });
};
