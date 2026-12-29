/**
 * PUT /admin/posts - Edit blog post
 * Admin/blogger endpoint to edit an existing blog post of a website
 */
import fetch from 'wonderful-fetch';

import { cleanBody } from './clean-body.js';
import { cmsWriteContext } from '../../../helpers/web-target.js';
import { failureCode } from '../../../helpers/site-files/index.js';

export default async ({ ctx, user, data, analytics }) => {
  // The website's files. It names the website on `data.target`, and the read below
  // is scoped to it, so an edit lands in the same folder the create wrote to
  const { files } = cmsWriteContext(ctx, { user, data });

  // Check for required values
  if (!data.url) {
    return ctx.respond('Missing required parameter: url', { code: 400 });
  }
  if (!data.body) {
    return ctx.respond('Missing required parameter: body', { code: 400 });
  }

  // Fix body
  data.body = cleanBody(data.body, data.title);

  ctx.log('main(): Editing post...', data.url);

  // Fetch the stored post over the read route
  const fetchedPost = await fetchPost(ctx, data.url, data.target).catch(e => e);
  if (fetchedPost instanceof Error) {
    return ctx.respond(fetchedPost.message, { code: fetchedPost.status || 404 });
  }

  // Its front matter stays as it was, under the new body
  const { path, sha, frontmatter } = fetchedPost;
  const bytes = Buffer.from(`---\n${frontmatter}\n---\n\n${data.body}`);
  const written = await files.write([{ path, bytes, sha }], `📦 admin/posts:edit ${path}`).catch(e => e);
  if (written instanceof Error) {
    return ctx.respond(written.message, { code: failureCode(written) });
  }

  // Content-publish implies deploy (deploy: false opts out)
  Object.assign(data, written, await files.publish(data));

  // Track analytics
  analytics.event('admin/posts', { action: 'edit' });

  // Never printed: it holds the whole post
  return ctx.respond(data, { log: false });
};

// Helper: Fetch existing post
async function fetchPost(ctx, url, target) {
  const omega = ctx.omega;

  const result = await fetch(`${omega.getApiUrl()}/omega/content/posts`, {
    method: 'get',
    response: 'json',
    timeout: 190000,
    tries: 1,
    query: {
      url: url,
      // The read route looks inside THIS target's folder
      target: target,
    },
  });

  return result;
}
