/**
 * GET /admin/firestore - Read Firestore document
 * Admin-only endpoint to read any document
 */
import { toJson } from '../../../helpers/firestore-json.js';
import { requireAdmin } from '../../../helpers/guards.js';

export default async ({ ctx, omega, user, data }) => {
  requireAdmin(user);

  const admin = omega.firebase.admin;

  // Require path
  if (!data.path) {
    return ctx.respond('Path parameter required.', { code: 400 });
  }

  ctx.log('main(): Reading', data.path);

  // Read from Firestore
  const doc = await admin.firestore().doc(data.path).get()
    .catch((e) => e);

  if (doc instanceof Error) {
    return ctx.respond(doc.message, { code: 500 });
  }

  // Return empty object if document doesn't exist (doc.data() returns undefined).
  // Never printed: a document can be a person's whole record
  return ctx.respond(toJson(doc.data() || {}), { log: false });
};
