/**
 * GET /marketing/campaigns - List or get marketing campaigns
 * Admin-only. Used by calendar frontend.
 *
 * Query params:
 *   id: get a single campaign by ID
 *   start, end: campaigns with a sendAt from start through end, each read as a send time is
 *   status: filter by status (pending, processing, sent, failed)
 *   type: filter by type (email, push)
 *   limit: page size, 1 to 100 (default 100)
 *   startAfter: the `nextCursor` of the page before
 */
import { requireAdmin } from '../../../helpers/guards.js';
import prepare from '../../../libraries/email/prepare.js';

export default async ({ ctx, omega, user, data }) => {
  requireAdmin(user);

  // Single campaign by ID
  if (data.id) {
    const doc = await omega.utilities.getExisting('marketing-campaigns', data.id, 'Campaign');

    // Never printed, as in the list: they are the stored documents, whole
    return ctx.respond({
      success: true,
      campaign: { ...doc.data(), id: doc.id },
    }, { log: false });
  }

  // A date of the filter as a unix second: a send time's reader answers null for `now` and for 0
  const secondOf = (time) => (time === 'now' ? ctx.meta.startTime.timestampUNIX : prepare.normalizeSendAt(time) ?? 0);

  // The clauses the caller sent
  const filters = [
    data.status && ['status', '==', data.status],
    data.type && ['type', '==', data.type],
    data.start && ['sendAt', '>=', secondOf(data.start)],
    data.end && ['sendAt', '<=', secondOf(data.end)],
  ].filter(Boolean);

  // List campaigns with filters
  const { docs: campaigns, nextCursor } = await omega.utilities.listDocs('marketing-campaigns', {
    query: (records) => filters.reduce((filtered, filter) => filtered.where(...filter), records).orderBy('sendAt', 'asc'),
    limit: data.limit,
    startAfter: data.startAfter,
  });

  return ctx.respond({
    success: true,
    campaigns,
    count: campaigns.length,
    nextCursor,
  }, { log: false });
};
