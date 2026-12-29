import pushid from 'pushid';
import { isPlainObject } from '@omega.js/config/merge';
import { requireAdmin } from '../../../helpers/guards.js';
import { keyNames } from '../../../helpers/log-redaction.js';

/**
 * POST /admin/firestore - Write Firestore document
 * Admin-only endpoint to write any document
 */
export default async ({ ctx, omega, user, data }) => {
  requireAdmin(user);

  const admin = omega.firebase.admin;

  // Require path
  if (!data.path) {
    return ctx.respond('Path parameter required.', { code: 400 });
  }

  // Process path placeholders
  let path = data.path;

  if (path.includes('{pushId}')) {
    path = path.replace(/\{pushId\}/gi, pushid());
  } else if (path.includes('{nanoId}')) {
    path = path.replace(/\{nanoId\}/gi, omega.utilities.randomId());
  }

  // Prepare document: dated, with whatever else was sent under its `metadata`. One that is no
  // object is a field of the brand's own, with no place for a date
  const document = { ...data.document };

  if (isPlainObject(document.metadata || {})) {
    ctx.metadata({ tag: data.metadataTag }, document);
  }

  // Build options
  const options = {
    merge: data.merge,
  };

  ctx.log(`main(): Writing ${path}, fields: ${keyNames(document)}`, options);
  ctx.debug(`main(): Writing ${path}`, document);

  // Write to Firestore
  const write = await admin.firestore().doc(path).set(document, options)
    .catch((e) => e);

  if (write instanceof Error) {
    return ctx.respond(write.message, { code: 500 });
  }

  return ctx.respond({ path });
};
