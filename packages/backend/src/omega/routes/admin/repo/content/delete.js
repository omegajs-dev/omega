/**
 * DELETE /admin/repo/content - Delete one file of a website
 * Admin/blogger endpoint to take a file away wherever POST wrote it. It starts no build,
 * as POST starts none
 */
import path from 'node:path/posix';
import { cmsWriteContext, sitePath } from '../../../../helpers/web-target.js';
import { wholeFolder, failureCode } from '../../../../helpers/site-files/index.js';

export default async ({ ctx, user, data, analytics }) => {
  // WHICH website of the brand, and its files: `path` is SITE-relative
  const { files, target } = cmsWriteContext(ctx, { user, data });
  const repoPath = sitePath(target, data.path);

  // The file where it still is, looked for in its own folder alone
  const pick = async (place) => {
    const found = await wholeFolder(place, path.dirname(repoPath), { nested: false });

    return found.map((file) => file.path).filter((file) => file === repoPath);
  };

  const removed = await files.remove({ pick, message: `📦 admin/repo/content:delete ${repoPath}` }).catch(e => e);
  if (removed instanceof Error) {
    return ctx.respond(removed.message, { code: failureCode(removed) });
  }

  if (!removed) {
    return ctx.respond('File not found', { code: 404 });
  }

  // Track analytics
  analytics.event('admin/repo/content', { action: 'delete' });

  return ctx.respond({ success: true, deleted: data.path, repoPath, target: target.name, ...(files.local && { local: true }) });
};
