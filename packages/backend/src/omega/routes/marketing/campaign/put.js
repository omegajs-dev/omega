/**
 * PUT /marketing/campaign - Update a marketing campaign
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
import { sentFields } from '../../../helpers/schema.js';

export default async ({ ctx, omega, user, data, analytics }) => {

  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }
  if (!user.roles.admin) {
    return ctx.respond('Admin access required', { code: 403 });
  }

  // The raw-HTML fields are internal-caller only — an edit over this route (or the
  // MCP update_campaign tool) sends markdown through the escaped lane. Rejecting
  // BEFORE buildCampaignEdit() is what keeps the field out of the stored doc, which
  // the cron sender reads later.
  const internalOnlyFault = prepare.internalOnlyFieldFault(data);

  if (internalOnlyFault) {
    // The field name only, never the payload it tried to smuggle.
    ctx.log(`Rejected: ${internalOnlyFault.message}`);

    return ctx.respond(internalOnlyFault.message, { code: internalOnlyFault.code });
  }

  const admin = omega.firebase.admin;
  const campaignId = (data.id || '').trim();

  if (!campaignId) {
    return ctx.respond('Campaign ID is required', { code: 400 });
  }

  // Fetch existing
  const docRef = admin.firestore().doc(`marketing-campaigns/${campaignId}`);
  const doc = await docRef.get();

  if (!doc.exists) {
    return ctx.respond('Campaign not found', { code: 404 });
  }

  const existing = doc.data();

  // Can only edit pending campaigns
  if (existing.status !== 'pending') {
    return ctx.respond(`Cannot edit campaign with status "${existing.status}"`, { code: 400 });
  }

  const edits = sentFields(data, ctx.request.data);
  const writes = buildCampaignEdit(edits, user.auth.uid);

  await docRef.update(...writes.flat(), new FieldPath('metadata', 'updated'), stamp());

  ctx.log('marketing/campaign updated:', { campaignId, fields: Object.keys(edits) });

  analytics.event('marketing/campaign', { action: 'update' });

  // Fetch updated doc
  const updated = await docRef.get();

  return ctx.respond({
    success: true,
    campaign: { id: campaignId, ...updated.data() },
  });
};
