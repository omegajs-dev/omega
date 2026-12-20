/**
 * PUT /omega/verts - Update a house vert
 * Admin-only. A sent field replaces the stored one whole, and a field it does
 * not send is kept; id and metadata.created are immutable.
 */
import { FieldPath } from 'firebase-admin/firestore';
import { isHttpUrl, resetInventoryCache } from './utils.js';
import { sentFields } from '../../helpers/schema.js';
import { stamp } from '@omega.js/client/modules/stamp.js';

// Fields a PUT may update (id + metadata are immutable)
const EDITABLE_FIELDS = ['enabled', 'title', 'description', 'button', 'link', 'image', 'footer', 'weight', 'targeting', 'whitelist', 'blacklist'];

export default async ({ ctx, omega, user, data, analytics }) => {

  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }
  if (!user.roles.admin) {
    return ctx.respond('Admin access required', { code: 403 });
  }

  const admin = omega.firebase.admin;
  const vertId = (data.id || '').trim();

  if (!vertId) {
    return ctx.respond('Vert ID is required', { code: 400 });
  }

  const sent = sentFields(data, ctx.request.data);

  if ('link' in sent && !isHttpUrl(sent.link)) {
    return ctx.respond('link must be a valid http(s) URL', { code: 400 });
  }

  const docRef = admin.firestore().doc(`verts/${vertId}`);
  const doc = await docRef.get();

  if (!doc.exists) {
    return ctx.respond('Vert not found', { code: 404 });
  }

  // One FieldPath per sent field, so a sent object replaces the stored one whole
  const fields = EDITABLE_FIELDS.filter((field) => field in sent);
  const writes = fields.flatMap((field) => [new FieldPath(field), sent[field]]);

  await docRef.update(...writes, new FieldPath('metadata', 'updated'), stamp());

  // Same-instance inventory freshness
  resetInventoryCache();

  ctx.log('verts updated:', { vertId, fields });

  analytics.event('verts', { action: 'update' });

  // Fetch updated doc
  const updated = await docRef.get();

  return ctx.respond({
    success: true,
    vert: { id: vertId, ...updated.data() },
  });
};
