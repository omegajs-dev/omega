/**
 * GET /admin/database - Read Realtime Database
 * Admin-only endpoint to read any path
 */
import { requireAdmin } from '../../../helpers/guards.js';

export default async ({ ctx, omega, user, data }) => {
  requireAdmin(user);

  const admin = omega.firebase.admin;

  // Require path
  if (!data.path) {
    return ctx.respond('Path parameter required.', { code: 400 });
  }

  ctx.log('main(): Read', data.path);

  // Read from Realtime Database
  const snapshot = await admin.database().ref(data.path).once('value')
    .catch((e) => e);

  if (snapshot instanceof Error) {
    return ctx.respond(snapshot.message, { code: 500 });
  }

  // Return empty object if path doesn't exist (snapshot.val() returns null).
  // Never printed: a session holds where its person is
  return ctx.respond(snapshot.val() || {}, { log: false });
};
