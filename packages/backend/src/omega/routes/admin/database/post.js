/**
 * POST /admin/database - Write Realtime Database
 * Admin-only endpoint to write any path
 */
import { requireAdmin } from '../../../helpers/guards.js';
import { keyNames } from '../../../helpers/log-redaction.js';

// What is saved may be a person's whole record
export const privateBody = true;

export default async ({ ctx, omega, user, data }) => {
  requireAdmin(user);

  const admin = omega.firebase.admin;

  // Require path
  if (!data.path) {
    return ctx.respond('Path parameter required.', { code: 400 });
  }

  ctx.log(`main(): Write ${data.path}, fields: ${keyNames(data.document)}`);
  ctx.debug(`main(): Write ${data.path}`, data.document);

  // Write to Realtime Database
  const write = await admin.database().ref(data.path).set(data.document)
    .catch((e) => e);

  if (write instanceof Error) {
    return ctx.respond(write.message, { code: 500 });
  }

  // Never printed: the line above names its fields
  return ctx.respond(data.document, { log: false });
};
