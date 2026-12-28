/**
 * DELETE /admin/post - Delete blog post
 * Admin/blogger endpoint to take a post and its pictures out of the brand's repo
 */
import dispatchDeploy from './dispatch-deploy.js';
import { removePost } from './remove-post.js';
import { cmsWriteContext } from '../../../helpers/web-target.js';
import { postsFolder, isPostOf } from '../../../helpers/post-files.js';

export default async ({ ctx, omega, user, data, analytics }) => {
  // The brand's own repo, and WHICH website inside it: only a post of that website
  // can be named
  const { octokit, target } = cmsWriteContext(omega.config, { user, data });

  // The file alone names the post: two posts can share the last part of an address
  if (!isPostOf(target, data.path)) {
    return ctx.respond(`Invalid path: it must be a .md or .html file under ${postsFolder(target)}/, as GET /admin/post lists it`, { code: 400 });
  }

  // Delete the post. GitHub's own status is never the answer's: a 404 there would read as
  // a site without this route
  const deleted = await removePost(ctx, octokit, data, target).catch(e => e);
  if (deleted instanceof Error) {
    return ctx.respond(deleted.message, { code: 500 });
  }

  // On neither branch: nothing was committed, so there is nothing to build
  if (!deleted) {
    return ctx.respond({ path: data.path, target: target.name, deleted: false });
  }

  // Content-publish implies deploy (deploy: false opts out)
  await dispatchDeploy(ctx, octokit, data);

  // Track analytics
  analytics.event('admin/post', { action: 'delete' });

  return ctx.respond({
    path: data.path,
    target: target.name,
    deleted: true,
    ...(data.deploy && { deployDispatched: data.deployDispatched }),
  });
};
