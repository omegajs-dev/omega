/**
 * PUT /marketing/contact - Sync marketing contact by UID
 * Admin-only endpoint to re-sync a user's data to marketing providers
 */
import { summarizeResults } from '../../../libraries/email/marketing/summarize-results.js';

export default async ({ ctx, data, analytics }) => {

  // The caller the middleware authenticated: the lazy usage counter is no
  // place to read a role from
  const isAdmin = ctx.user.roles?.admin;

  // Admin only endpoint
  if (!isAdmin) {
    return ctx.respond('Admin access required', { code: 403 });
  }

  const uid = (data.uid || '').trim();

  if (!uid) {
    return ctx.respond('UID is required', { code: 400 });
  }

  // The lines from here on name the account acted on, not the admin who acts on it
  ctx = ctx.forUser(uid);

  // Sync via email library (accepts UID string, resolves user doc internally)
  const mailer = ctx.email;
  const result = await mailer.sync(uid);

  // Log result: what a service answered can hold the address, so it is at debug alone
  ctx.log(`marketing/contact sync result of ${uid}: ${summarizeResults(result)}`);
  ctx.debug(`marketing/contact sync result of ${uid}:`, result);

  // Track analytics
  analytics.event('marketing/contact', { action: 'sync' });

  return ctx.respond({
    success: true,
    providers: result,
  });
};
