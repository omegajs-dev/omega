/**
 * GET /admin/repo/content - Read a file of a website from the GitHub repo
 * Admin/blogger endpoint to read one text file on the default branch, as POST writes it
 */
import { isUtf8 } from 'node:buffer';
import { cmsWriteContext, sitePath } from '../../../../helpers/web-target.js';

// GitHub answers no content for a bigger file
const MAX_SIZE = 1024 * 1024;

export default async ({ ctx, omega, user, data }) => {
  // The brand's own repo, and WHICH website inside it: `path` is SITE-relative
  const { octokit, source, target } = cmsWriteContext(omega.config, { user, data });
  const repoPath = sitePath(target, data.path);

  ctx.log(`main(): Reading ${repoPath}`);

  const answer = await octokit.rest.repos.getContent({
    owner: source.owner,
    repo: source.name,
    path: repoPath,
  }).catch(e => e);

  if (answer instanceof Error) {
    return answer.status === 404
      ? ctx.respond('File not found', { code: 404 })
      : ctx.respond(answer.message, { code: 500 });
  }

  const { sha, size, content, encoding } = answer.data;

  // A folder is a list of its files; a link and a submodule have no content either
  if (typeof content !== 'string') {
    return ctx.respond(`Not a file: ${data.path}`, { code: 400 });
  }

  if (size > MAX_SIZE || encoding === 'none') {
    return ctx.respond(`Over 1 MB: ${data.path}`, { code: 400 });
  }

  const bytes = Buffer.from(content, 'base64');

  if (!isUtf8(bytes)) {
    return ctx.respond(`Not a text file: ${data.path}`, { code: 400 });
  }

  // Never printed: it is a whole file
  return ctx.respond({
    success: true,
    file: { path: data.path, repoPath, target: target.name, sha, size, content: bytes.toString() },
  }, { log: false });
};
