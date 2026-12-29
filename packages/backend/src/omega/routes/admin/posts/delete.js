/**
 * DELETE /admin/posts - Delete blog post
 * Admin/blogger endpoint to take a post and its pictures out of a website's files
 */
import { removePost } from './remove-post.js';
import { cmsWriteContext } from '../../../helpers/web-target.js';
import { failureCode } from '../../../helpers/site-files/index.js';
import { postsFolder, isPostOf } from '../../../helpers/post-files.js';

export default async ({ ctx, user, data, analytics }) => {
  // WHICH website of the brand, and its files: only a post of that website can be named
  const { files, target } = cmsWriteContext(ctx, { user, data });

  // The file alone names the post: two posts can share the last part of an address
  if (!isPostOf(target, data.path)) {
    return ctx.respond(`Invalid path: it must be a .md or .html file under ${postsFolder(target)}/, as GET /admin/posts lists it`, { code: 400 });
  }

  // Delete the post
  const deleted = await removePost(ctx, files, data.path, target).catch(e => e);
  if (deleted instanceof Error) {
    return ctx.respond(deleted.message, { code: failureCode(deleted) });
  }

  // It is nowhere: nothing changed, so there is nothing to build
  if (!deleted) {
    return ctx.respond({ path: data.path, target: target.name, deleted: false });
  }

  // Content-publish implies deploy (deploy: false opts out)
  const { deploy, deployDispatched } = await files.publish(data);

  // Track analytics
  analytics.event('admin/posts', { action: 'delete' });

  return ctx.respond({
    path: data.path,
    target: target.name,
    deleted: true,
    ...(files.local && { local: true }),
    ...(deploy && { deployDispatched }),
  });
};
