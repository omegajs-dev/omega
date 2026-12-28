/**
 * DELETE /omega/verts - Delete a house vert
 * Admin-only.
 */
import { resetInventoryCache } from './utils.js';
import { requireAdmin } from '../../helpers/guards.js';

export default async ({ ctx, omega, user, data, analytics }) => {
  requireAdmin(user);

  const vertId = (data.id || '').trim();

  if (!vertId) {
    return ctx.respond('Vert ID is required', { code: 400 });
  }

  const { ref } = await omega.utilities.getExisting('verts', vertId, 'Vert');

  await ref.delete();

  // Same-instance inventory freshness
  resetInventoryCache();

  ctx.log('verts deleted:', { vertId });

  analytics.event('verts', { action: 'delete' });

  return ctx.respond({
    success: true,
    deleted: vertId,
  });
};
