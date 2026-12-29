/**
 * PUT /marketing/campaigns - Update a marketing campaign
 * Admin-only. Used by calendar frontend for edits and rescheduling.
 *
 * Writes every field it names: a value replaces the stored one, an empty value
 * removes the key, and a field it does not name is kept. Changing sendAt
 * reschedules the campaign (if still pending).
 */
import { FieldPath } from 'firebase-admin/firestore';
import { buildCampaignEdit } from './utils.js';
import prepare from '../../../libraries/email/prepare.js';
import { stamp } from '@omega.js/client/modules/stamp.js';
import { requireAdmin } from '../../../helpers/guards.js';
import { sentFields } from '../../../helpers/schema.js';

export default async ({ ctx, omega, user, data, analytics }) => {
  requireAdmin(user);

  // The raw-HTML fields are internal-caller only: an edit over this route (or the
  // MCP update_campaign tool) sends markdown through the escaped lane. Rejecting
  // BEFORE buildCampaignEdit() is what keeps the field out of the stored doc, which
  // the cron sender reads later.
  const internalOnlyFault = prepare.internalOnlyFieldFault(data);

  if (internalOnlyFault) {
    // The field name only, never the payload it tried to smuggle.
    ctx.log(`Rejected: ${internalOnlyFault.message}`);

    return ctx.respond(internalOnlyFault.message, { code: internalOnlyFault.code });
  }

  const campaignId = (data.id || '').trim();

  if (!campaignId) {
    return ctx.respond('Campaign ID is required', { code: 400 });
  }

  // Fetch existing
  const doc = await omega.utilities.getExisting('marketing-campaigns', campaignId, 'Campaign');
  const existing = doc.data();

  // Can only edit pending campaigns
  if (existing.status !== 'pending') {
    return ctx.respond(`Cannot edit campaign with status "${existing.status}"`, { code: 400 });
  }

  const edits = sentFields(data, ctx.request.data);
  const writes = buildCampaignEdit(edits, user.auth.uid);

  await doc.ref.update(...writes.flat(), new FieldPath('metadata', 'updated'), stamp());

  ctx.log('marketing/campaigns updated:', { campaignId, fields: Object.keys(edits) });

  analytics.event('marketing/campaigns', { action: 'update' });

  // Fetch updated doc
  const updated = await doc.ref.get();

  // Never printed: it is the stored document, whole
  return ctx.respond({
    success: true,
    campaign: { ...updated.data(), id: campaignId },
  }, { log: false });
};
