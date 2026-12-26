import { runAuthHook } from './utils.js';
import { ensureUserDoc } from '../../libraries/user-doc.js';

/**
 * onCreate: make the account's base record, for ALL user creations, the Admin SDK's
 * included, then run the brand's hook. The person's own part and the slow work come later,
 * through the browser's request (routes/user/activity) and the job it writes.
 *
 * `context` is an EventContext, NOT an AuthEventContext: no ipAddress, userAgent or
 * locale. What it and `user` carry: docs/backend/auth-hooks.md.
 */
export default async ({ ctx, omega, user, context }) => {
  const startTime = Date.now();
  const admin = omega.firebase.admin;

  // The uid and nothing else, as the other three auth triggers log it. The full
  // UserRecord (passwordHash, providerData) and the event context are one level
  // down, at debug.
  ctx.log(`onCreate: ${user.uid}`);
  ctx.debug(`onCreate: ${user.uid} record`, user, context);

  try {
    const { doc } = await ensureUserDoc({ ctx, admin, uid: user.uid, user, tag: 'auth:on-create' });

    // An anonymous visitor, or an account deleted meanwhile: there is nobody for the hook
    if (!doc) {
      return;
    }
  } catch (error) {
    // Don't reject: the account exists, and its first request makes the record
    ctx.error(`onCreate: Failed to make the user doc of ${user.uid}:`, error);
  }

  // Whoever wrote the record. A hook that throws is logged and fails nothing
  await runAuthHook('on-create', { omega, ctx, user, context }).catch(e => {
    ctx.error('onCreate: Consumer hook error:', e);
  });

  ctx.log(`onCreate: Completed for ${user.uid} (${Date.now() - startTime}ms)`);
};
