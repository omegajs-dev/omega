import { sessionsOf } from '../../../libraries/sessions.js';

/**
 * GET /user/sessions - Get active sessions
 * Returns a user's active sessions in the room asked for, by their id
 */
export default async ({ ctx, omega, user, data }) => {
  const admin = omega.firebase.admin;

  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  // Get target UID
  const uid = data.uid;

  // Require admin to view other users' sessions
  if (uid !== user.auth.uid && !user.roles.admin) {
    return ctx.respond('Admin required', { code: 403 });
  }

  // The lines from here on name the account acted on, not an admin who acts on it
  ctx = ctx.forUser(uid);

  const room = `sessions/${data.id}`;

  ctx.log(`Getting active sessions for ${uid} @ ${room}`);

  // Query sessions
  const sessions = await sessionsOf(admin, uid, [room]).catch((e) => e);

  if (sessions instanceof Error) {
    return ctx.respond(`Session query error: ${sessions}`, { code: 500 });
  }

  // Never printed: a session holds where its person is
  return ctx.respond(Object.fromEntries(sessions.map(({ id, session }) => [id, session])), { log: false });
};
