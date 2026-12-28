/**
 * PUT /omega/verts - Update a house vert
 * Admin-only. A sent field replaces the stored one whole, and a field it does
 * not send is kept; id and metadata.created are immutable.
 */
import { FieldPath } from 'firebase-admin/firestore';
import { isHttpUrl, resetInventoryCache } from './utils.js';
import { requireAdmin } from '../../helpers/guards.js';
import { sentFields } from '../../helpers/schema.js';
import { stamp } from '@omega.js/client/modules/stamp.js';

// Fields a PUT may update (id + metadata are immutable)
const EDITABLE_FIELDS = ['enabled', 'title', 'description', 'button', 'link', 'image', 'footer', 'weight', 'targeting', 'whitelist', 'blacklist'];

export default async ({ ctx, omega, user, data, analytics }) => {
  requireAdmin(user);

  const vertId = (data.id || '').trim();

  if (!vertId) {
    return ctx.respond('Vert ID is required', { code: 400 });
  }

  const sent = sentFields(data, ctx.request.data);

  if ('link' in sent && !isHttpUrl(sent.link)) {
    return ctx.respond('link must be a valid http(s) URL', { code: 400 });
  }

  const { ref } = await omega.utilities.getExisting('verts', vertId, 'Vert');

  // One FieldPath per sent field, so a sent object replaces the stored one whole
  const fields = EDITABLE_FIELDS.filter((field) => field in sent);
  const writes = fields.flatMap((field) => [new FieldPath(field), sent[field]]);

  await ref.update(...writes, new FieldPath('metadata', 'updated'), stamp());

  // Same-instance inventory freshness
  resetInventoryCache();

  ctx.log('verts updated:', { vertId, fields });

  analytics.event('verts', { action: 'update' });

  // Fetch updated doc
  const updated = await ref.get();

  // Never printed: it is the stored document, whole
  return ctx.respond({
    success: true,
    vert: { ...updated.data(), id: vertId },
  }, { log: false });
};
