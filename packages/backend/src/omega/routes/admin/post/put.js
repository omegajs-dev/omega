/**
 * PUT /admin/post - Edit blog post
 * Admin/blogger endpoint to edit existing blog posts via GitHub
 */
import fetch from 'wonderful-fetch';

import { cleanBody } from './clean-body.js';
import dispatchDeploy from './dispatch-deploy.js';
import { uploadPost } from './upload-post.js';
import { cmsWriteContext } from '../../../helpers/web-target.js';

export default async ({ ctx, omega, user, data, analytics }) => {
  // The brand's own repo. It names the website on `data.target`, and the read below
  // is scoped to it, so an edit lands in the same folder the create wrote to
  const { octokit } = cmsWriteContext(omega.config, { user, data });

  ctx.log('main(): settings', data);

  // Check for required values
  if (!data.url) {
    return ctx.respond('Missing required parameter: url', { code: 400 });
  }
  if (!data.body) {
    return ctx.respond('Missing required parameter: body', { code: 400 });
  }

  // Fix body
  data.body = cleanBody(data.body, data.title);

  ctx.log('main(): Editing post...', data);

  // Fetch existing post using NEW API format
  const fetchedPost = await fetchPost(ctx, data.url, data.target).catch(e => e);
  if (fetchedPost instanceof Error) {
    return ctx.respond(fetchedPost.message, { code: fetchedPost.status || 404 });
  }

  // Upload post
  const uploadResult = await uploadPost(ctx, octokit, data, fetchedPost).catch(e => e);
  if (uploadResult instanceof Error) {
    return ctx.respond(uploadResult.message, { code: uploadResult.status || 500 });
  }

  ctx.log('main(): uploadPost', uploadResult);

  // Content-publish implies deploy (deploy: false opts out)
  await dispatchDeploy(ctx, octokit, data);

  // Track analytics
  analytics.event('admin/post', { action: 'edit' });

  return ctx.respond(data);
};

// Helper: Fetch existing post
async function fetchPost(ctx, url, target) {
  const omega = ctx.omega;

  // Use NEW API format
  const result = await fetch(`${omega.getApiUrl()}/omega/content/post`, {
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

  ctx.log('fetchPost(): Result', result);

  return result;
}
