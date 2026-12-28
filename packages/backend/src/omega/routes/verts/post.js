/**
 * POST /omega/verts - Create a house vert
 * Admin-only. Saves to the verts collection (the serve route's inventory).
 */
import { isHttpUrl, resetInventoryCache } from './utils.js';
import { requireAdmin } from '../../helpers/guards.js';
import { stamp } from '@omega.js/client/modules/stamp.js';

export default async ({ ctx, omega, user, data, analytics }) => {
  requireAdmin(user);

  if (!isHttpUrl(data.link)) {
    return ctx.respond('link must be a valid http(s) URL', { code: 400 });
  }

  const admin = omega.firebase.admin;
  const vertId = data.id;
  const created = stamp();

  const doc = {
    id: vertId,
    enabled: data.enabled,
    title: data.title,
    description: data.description,
    button: data.button,
    link: data.link,
    image: data.image,
    footer: data.footer,
    weight: data.weight,
    targeting: data.targeting,
    whitelist: data.whitelist,
    blacklist: data.blacklist,
    metadata: {
      created,
      updated: created,
    },
  };

  await admin.firestore().doc(`verts/${vertId}`).set(doc);

  // Same-instance inventory freshness
  resetInventoryCache();

  ctx.log('verts created:', { vertId });

  analytics.event('verts', { action: 'create' });

  // Never printed: it is the stored document, whole
  return ctx.respond({
    success: true,
    vert: { ...doc },
  }, { log: false });
};
