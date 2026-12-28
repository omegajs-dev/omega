/**
 * DELETE /admin/firestore - Delete Firestore document
 * Admin-only endpoint to delete any document but an account's record
 */
import { requireAdmin } from '../../../helpers/guards.js';

export default async ({ ctx, omega, user, data }) => {
  requireAdmin(user);

  const ref = omega.utilities.documentRef(data.path);

  if (!ref) {
    return ctx.respond(`Not a document path: ${data.path}`, { code: 400 });
  }

  // The record alone would leave a sign-in with nothing behind it
  if (ref.parent.path === 'users') {
    return ctx.respond('An account is deleted with DELETE /omega/user, which ends its sign-in too', { code: 400 });
  }

  // Read here and not with getExisting(): any path may be named, one below a record too
  if (!(await ref.get()).exists) {
    return ctx.respond('Document not found', { code: 404 });
  }

  ctx.log(`main(): Deleting ${ref.path}`);

  await ref.delete();

  return ctx.respond({ success: true, deleted: ref.path });
};
