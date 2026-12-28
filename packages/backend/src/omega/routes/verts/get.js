/**
 * GET /omega/verts - List or get house verts
 * Admin-only. Used by the admin dashboard.
 *
 * Query params:
 *   id: get a single vert by ID
 *   limit: page size, 1 to 100 (default 100)
 *   startAfter: the `nextCursor` of the page before
 */
import { requireAdmin } from '../../helpers/guards.js';

export default async ({ ctx, omega, user, data }) => {
  requireAdmin(user);

  // Single vert by ID
  if (data.id) {
    const doc = await omega.utilities.getExisting('verts', data.id, 'Vert');

    // Never printed, as in the list: they are the stored documents, whole
    return ctx.respond({
      success: true,
      vert: { ...doc.data(), id: doc.id },
    }, { log: false });
  }

  // List verts
  const { docs: verts, nextCursor } = await omega.utilities.listDocs('verts', {
    limit: data.limit,
    startAfter: data.startAfter,
  });

  return ctx.respond({
    success: true,
    verts,
    count: verts.length,
    nextCursor,
  }, { log: false });
};
