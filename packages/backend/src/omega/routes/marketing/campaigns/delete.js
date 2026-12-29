/**
 * DELETE /marketing/campaigns - Delete a marketing campaign
 * Admin-only. Can only delete pending campaigns.
 */
import { requireAdmin } from '../../../helpers/guards.js';

export default async ({ ctx, omega, user, data, analytics }) => {
  requireAdmin(user);

  const campaignId = (data.id || '').trim();

  if (!campaignId) {
    return ctx.respond('Campaign ID is required', { code: 400 });
  }

  const doc = await omega.utilities.getExisting('marketing-campaigns', campaignId, 'Campaign');
  const existing = doc.data();

  // Can only delete pending campaigns (sent/failed are historical records)
  if (existing.status !== 'pending') {
    return ctx.respond(`Cannot delete campaign with status "${existing.status}"`, { code: 400 });
  }

  await doc.ref.delete();

  ctx.log('marketing/campaigns deleted:', { campaignId });

  analytics.event('marketing/campaigns', { action: 'delete' });

  return ctx.respond({
    success: true,
    deleted: campaignId,
  });
};
