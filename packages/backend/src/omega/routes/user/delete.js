import { getAuthUser } from '../../libraries/auth-user.js';
import { lookUp } from '../../libraries/look-up.js';
import { askDeletion } from '../../libraries/person/deletion-request.js';
import { endAccount } from '../../libraries/person/end-account.js';
import { whatStandsInTheWay } from '../../libraries/person/may-end.js';

/**
 * DELETE /user - Delete user account
 * A person asks for their own account, which then waits (`waiting` in the answer), and an admin
 * ends anybody else's at once. An account that never finished its sign-up goes at once too. A plan
 * that is still charged or a checkout that can still be paid is a 400, its code in `additional`
 */
export default async ({ ctx, omega, user, data }) => {
  const admin = omega.firebase.admin;

  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  // Get target UID and reason
  const uid = data.uid;
  const reason = (data.reason || '').replace(/<[^>]*>/g, '').trim().substring(0, 500);

  const isOwn = uid === user.auth.uid;

  // Require admin to delete other users
  if (!isOwn && !user.roles.admin) {
    return ctx.respond('Admin required', { code: 403 });
  }

  // The lines from here on name the account acted on, not an admin who acts on it
  ctx = ctx.forUser(uid);

  // An anonymous visitor has a sign-in and no record
  const [stored, authUser] = await lookUp(() => Promise.all([omega.utilities.getRecord('users', uid), getAuthUser(admin, uid)]));
  const record = stored?.data() || null;

  if (!record && !authUser) {
    return ctx.respond('User not found', { code: 404 });
  }

  // Every check comes before any write
  const obstacle = await whatStandsInTheWay({ ctx, omega, uid, record, isOwn });

  if (obstacle) {
    return ctx.respond(obstacle.message, { code: 400, additional: { code: obstacle.code } });
  }

  // Nobody can keep an account whose sign-in is gone, and a server of the brand's own has no
  // nightly schedule that would end the wait
  const waits = isOwn
    && authUser !== null
    && record?.flags?.signupProcessed === true
    && omega.options.projectType !== 'custom';

  if (waits) {
    await askDeletion({ ctx, omega, uid, reason });

    return ctx.respond({ success: true, waiting: true });
  }

  await endAccount({ ctx, omega, uid, record, reason });

  return ctx.respond({ success: true });
};
