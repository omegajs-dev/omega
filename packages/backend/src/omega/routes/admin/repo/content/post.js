/**
 * POST /admin/repo/content - Write one file of a website
 * Admin/blogger endpoint to write a file, over what is there. It starts no build
 */
import { cmsWriteContext, sitePath } from '../../../../helpers/web-target.js';
import { failureCode } from '../../../../helpers/site-files/index.js';
import { claimAddress } from '../../../../helpers/post-address.js';
import { postNameOf, isPostOf } from '../../../../helpers/post-files.js';

export default async ({ ctx, user, data, analytics }) => {
  // WHICH website of the brand, and its files: `path` is SITE-relative, and the
  // target's folder is what turns it into a repo path
  const { files, target } = cmsWriteContext(ctx, { user, data });

  // `path` stays the caller's site-relative value; `repoPath` is where it lands
  data.repoPath = sitePath(target, data.path);

  // Check for required values
  if (!data.content) {
    return ctx.respond('Missing required parameter: content', { code: 400 });
  }

  ctx.log('main(): Creating file...', data.repoPath);

  // Write the file. One that is a post takes no address another post has
  const write = async () => {
    if (isPostOf(target, data.repoPath)) {
      await claimAddress(files, { target, slug: postNameOf(data.repoPath).slug, path: data.repoPath });
    }

    return files.write([{ path: data.repoPath, bytes: Buffer.from(data.content) }], `📦 admin/repo/content ${data.repoPath}`);
  };
  const written = await write().catch(e => e);
  if (written instanceof Error) {
    return ctx.respond(written.message, { code: failureCode(written) });
  }

  Object.assign(data, written);

  // Track analytics
  analytics.event('admin/repo/content', { action: 'write' });

  // Never printed: it holds the whole file
  return ctx.respond(data, { log: false });
};
