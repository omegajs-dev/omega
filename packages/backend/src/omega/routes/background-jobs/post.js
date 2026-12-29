/**
 * POST /background-jobs - Start a background job from a page
 * A brand's job says that a page may start it (`fromPage`), and its schema what the page may send.
 */
import { findJob } from '../../libraries/background-job.js';
import { loadJob } from '../../libraries/load-handler.js';
import { trim } from '../../pipeline.js';
import Settings from '../../services/settings.js';

// What a person wrote for the job
export const privateBody = true;

export default async ({ ctx, omega, user, data: { name, data } }) => {
  const file = findJob(omega, name);
  const fromPage = file && loadJob(file).fromPage;

  // One answer for both, so nobody learns which jobs there are
  if (!fromPage) {
    return ctx.respond(`No job named ${name}`, { code: 404 });
  }

  if (!user.authenticated && !fromPage.visitors) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  // The job's schema sees what was sent for the job, as a route's sees its body, and it is
  // checked and trimmed the same way
  const own = Object.assign(Object.create(ctx), { request: { ...ctx.request, body: data, query: {}, data } });
  const settings = new Settings(own);
  own.data = settings.resolve({ schema: `jobs/${name}` });
  trim({ omega, ctx: own, settings });

  const { feature, amount } = fromPage;
  const usage = user.uid ? ctx.usage : ctx.usage.forKey(ctx.request.geolocation.ip);
  const job = await ctx.jobs.start(name, own.data, { feature, amount, usage });

  return ctx.respond({ job });
};
