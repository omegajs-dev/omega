import _ from 'lodash';
import pushid from 'pushid';
import { isPlainObject } from '@omega.js/config/merge';
import { documentFromJson, toJson } from '../../../helpers/firestore-json.js';
import { requireAdmin } from '../../../helpers/guards.js';
import { keyNames } from '../../../helpers/log-redaction.js';

// A person's whole record can be in it, twice
export const privateBody = true;

/**
 * POST /admin/firestore - Write Firestore document
 * Admin-only endpoint to write any document
 */
export default async ({ ctx, omega, user, data }) => {
  requireAdmin(user);

  const firestore = omega.firebase.admin.firestore();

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

  // Spread, so nothing sent is an empty document, and a list one with its places as the fields
  const document = documentFromJson({ ...data.document }, { firestore });

  // Dated, with whatever else was sent under its `metadata`. One that is no object is a field
  // of the brand's own, with no place for a date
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
  const ref = firestore.doc(path);
  const written = await (typeof data.before === 'undefined'
    ? ref.set(document, options)
    : writeOver(ref, { before: data.before, document, options })
  ).catch((e) => e);

  if (written instanceof Error) {
    return ctx.respond(written.message, { code: 500 });
  }

  if (written === false) {
    return ctx.respond('The document was changed meanwhile: read it again, then save once more', { code: 409 });
  }

  // Never printed: a brand's own `metadata` may hold anything
  return ctx.respond({ path, metadata: toJson(document.metadata) }, { log: false });
};

/**
 * Write over the document the caller has read, and over no other.
 * @param {object} ref - The document's reference
 * @param {object} write - What set() takes, `document` and `options`, and `before`, the document as
 *   the caller read it, as JSON
 * @returns {Promise<boolean>} False when the stored one is another by now, or gone: it stays as it is
 */
function writeOver(ref, { before, document, options }) {
  return ref.firestore.runTransaction(async (transaction) => {
    const stored = await transaction.get(ref);
    const isAsRead = stored.exists && _.isEqual(toJson(stored.data()), before);

    if (isAsRead) {
      transaction.set(ref, document, options);
    }

    return isAsRead;
  });
}
