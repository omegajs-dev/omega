/**
 * POST /admin/repo/content - Write content to GitHub repo
 * Admin/blogger endpoint to write files to GitHub
 */
import { cmsWriteContext, sitePath } from '../../../../helpers/web-target.js';
import { uploadContent } from './upload-content.js';

export default async ({ ctx, omega, user, data, analytics }) => {
  // The brand's own repo, and WHICH website inside it: `path` is SITE-relative, and
  // the target's folder is what turns it into a repo path
  const { octokit, target } = cmsWriteContext(omega.config, { user, data });

  // `path` stays the caller's site-relative value; `repoPath` is where it lands
  data.repoPath = sitePath(target, data.path);

  // Check for required values
  if (!data.content) {
    return ctx.respond('Missing required parameter: content', { code: 400 });
  }

  ctx.log('main(): Creating file...', data.repoPath);

  // Upload content
  const uploadResult = await uploadContent(ctx, octokit, data).catch(e => e);
  if (uploadResult instanceof Error) {
    return ctx.respond(uploadResult.message, { code: uploadResult.status || 500 });
  }

  ctx.log('main(): uploadContent', uploadResult);

  // Track analytics
  analytics.event('admin/repo/content', { action: 'write' });

  // Never printed: it holds the whole file
  return ctx.respond(data, { log: false });
};
