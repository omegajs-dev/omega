/**
 * GET /admin/repo/content - Read one file of a website
 * Admin/blogger endpoint to read a text file where POST writes it first
 */
import { isUtf8 } from 'node:buffer';
import { cmsWriteContext, sitePath } from '../../../../helpers/web-target.js';
import { failureCode } from '../../../../helpers/site-files/index.js';

// GitHub answers no content for a bigger file
const MAX_SIZE = 1024 * 1024;

export default async ({ ctx, user, data }) => {
  // WHICH website of the brand, and its files: `path` is SITE-relative
  const { files, target } = cmsWriteContext(ctx, { user, data });
  const repoPath = sitePath(target, data.path);

  ctx.log(`main(): Reading ${repoPath}`);

  const file = await files.read(repoPath).catch(e => e);
  if (file instanceof Error) {
    return ctx.respond(file.message, { code: failureCode(file) });
  }

  if (!file) {
    return ctx.respond('File not found', { code: 404 });
  }

  const { sha, size, bytes } = file;

  // A folder, a link or a submodule
  if (size === null) {
    return ctx.respond(`Not a file: ${data.path}`, { code: 400 });
  }

  if (size > MAX_SIZE || !bytes) {
    return ctx.respond(`Over 1 MB: ${data.path}`, { code: 400 });
  }

  if (!isUtf8(bytes)) {
    return ctx.respond(`Not a text file: ${data.path}`, { code: 400 });
  }

  // Never printed: it is a whole file
  return ctx.respond({
    success: true,
    file: { path: data.path, repoPath, target: target.name, sha, size, content: bytes.toString() },
  }, { log: false });
};
