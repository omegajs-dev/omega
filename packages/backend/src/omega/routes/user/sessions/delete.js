import powertools from 'node-powertools';
import { SESSION_ROOMS, sessionsOf } from '../../../libraries/sessions.js';

/**
 * DELETE /user/sessions - Sign out of all sessions
 * Signs user out of all active sessions and revokes refresh tokens
 */
export default async ({ ctx, omega, user, data }) => {
  const admin = omega.firebase.admin;

  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  // Get target UID
  const uid = data.uid;

  // Require admin to sign out other users
  if (uid !== user.auth.uid && !user.roles.admin) {
    return ctx.respond('Admin required', { code: 403 });
  }

  // The lines from here on name the account acted on, not an admin who acts on it
  ctx = ctx.forUser(uid);

  // Every room omega knows, and the one asked for, which may be an app's own
  const rooms = [...new Set([`sessions/${data.id}`, ...SESSION_ROOMS])];
  const counts = await Promise.all(rooms.map((room) => signOutOfRoom(ctx, uid, room)));
  const count = counts.reduce((sum, ended) => sum + ended, 0);

  // Revoke Firebase refresh tokens
  try {
    await admin.auth().revokeRefreshTokens(uid);
  } catch (e) {
    return ctx.respond(`Failed to sign out of all sessions: ${e}`, { code: 500 });
  }

  return ctx.respond({
    sessions: count,
    message: `Successfully signed ${uid} out of all sessions`,
  });
};

/**
 * Sign a user out of one room. It never rejects: a room that cannot be read ends nobody's session.
 * @returns {Promise<number>} How many sessions it ended
 */
async function signOutOfRoom(ctx, uid, room) {
  const admin = ctx.omega.firebase.admin;
  const sessions = await sessionsOf(admin, uid, [room]).catch((e) => {
    ctx.error(`Session query error for session ${room}: ${e}`);
    return [];
  });

  ctx.log(`Signing out of ${sessions.length} active sessions for ${uid} @ ${room}`);

  await Promise.all(sessions.map(async ({ id }) => {
    ctx.log(`Signing out ${room}/${id}...`);

    // Send signout command
    await admin.database().ref(`${room}/${id}/command`)
      .set('signout')
      .catch((e) => ctx.error(`Failed to signout of session ${id}`, e));

    // Delay so the client has time to react to the command
    await powertools.wait(5000);

    // Delete session
    await admin.database().ref(`${room}/${id}`)
      .remove()
      .catch((e) => ctx.error(`Failed to delete session ${id}`, e));

    ctx.log(`Signed out successfully: ${id}`);
  }));

  return sessions.length;
}
