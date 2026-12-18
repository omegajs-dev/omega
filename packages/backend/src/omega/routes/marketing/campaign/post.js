/**
 * POST /marketing/campaign - Create a marketing campaign
 * Admin-only. Saves to marketing-campaigns collection.
 *
 * - sendAt defaults to 'now' (immediate send)
 * - Future sendAt → saved as 'pending' for cron pickup
 * - Past/now sendAt → saved as 'processing' with `sendStartedAt` from its first write,
 *   so the cron never sees it due, then fired at once and saved as 'sent'/'failed'
 * - Supports type: 'email' (default) or 'push'
 *
 * Content is markdown — converted to HTML at send time per provider.
 */
import pushid from 'pushid';
import { buildCampaignDoc } from './utils.js';
import Marketing from '../../../libraries/email/marketing/index.js';
import prepare from '../../../libraries/email/prepare.js';
import { CAMPAIGN_TYPES, sendPushCampaign } from '../../../events/cron/helpers/marketing-campaigns.js';
import { stamp } from '../../../libraries/stamp.js';

export default async ({ ctx, omega, user, data, analytics }) => {

  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }
  if (!user.roles.admin) {
    return ctx.respond('Admin access required', { code: 403 });
  }

  // The raw-HTML fields are internal-caller only — a campaign authored over this
  // route (or the MCP create_campaign tool) sends markdown through the escaped lane.
  // Rejecting BEFORE buildCampaignDoc() is what keeps the field out of the stored
  // doc, which the cron sender reads later.
  const internalOnlyFault = prepare.internalOnlyFieldFault(data);

  if (internalOnlyFault) {
    // The field name only, never the payload it tried to smuggle.
    ctx.log(`Rejected: ${internalOnlyFault.message}`);

    return ctx.respond(internalOnlyFault.message, { code: internalOnlyFault.code });
  }

  const admin = omega.firebase.admin;
  const campaignId = data.id || pushid();
  const { docFields: given, campaignSettings, now } = buildCampaignDoc(data);
  // A new campaign with no send time is due now, and is an email unless it names a type
  const docFields = { sendAt: now.unix(), type: 'email', ...given };

  if (campaignSettings.test) {
    campaignSettings._testUid = user.auth.uid;
  }

  const isFuture = docFields.sendAt > now.unix();
  const sendsNow = !isFuture && CAMPAIGN_TYPES.includes(docFields.type);

  const doc = {
    ...docFields,
    settings: campaignSettings,
    status: sendsNow ? 'processing' : 'pending',
    ...(sendsNow ? { processingStartedAt: now.unix(), sendStartedAt: now.unix() } : {}),
    metadata: {
      created: {
        timestamp: now.toISOString(),
        timestampUNIX: now.unix(),
      },
      updated: {
        timestamp: now.toISOString(),
        timestampUNIX: now.unix(),
      },
    },
  };

  // Save to Firestore
  const ref = admin.firestore().doc(`marketing-campaigns/${campaignId}`);

  await ref.set(doc);

  ctx.log('marketing/campaign created:', { campaignId, sendAt: docFields.sendAt, isFuture, type: docFields.type });

  // If sendAt is now/past, fire immediately
  let results = null;
  let status = doc.status;

  if (sendsNow) {
    try {
      results = await sendNow(ctx, omega, docFields.type, campaignSettings);
    } catch (e) {
      await ref.set({ status: 'failed', error: e.message, metadata: { updated: stamp() } }, { merge: true });
      throw e;
    }

    status = Marketing.campaignSucceeded(results) ? 'sent' : 'failed';

    await ref.set({
      status,
      results,
      metadata: { updated: stamp() },
    }, { merge: true });

    ctx.log('marketing/campaign sent:', { campaignId, status, results });
  }

  // Analytics
  analytics.event('marketing/campaign', {
    action: isFuture ? 'schedule' : 'send',
    type: docFields.type,
  });

  return ctx.respond({
    success: true,
    id: campaignId,
    status,
    sendAt: docFields.sendAt,
    providers: results,
  });
};

/** Send an email or push campaign at once, answering its provider results. */
function sendNow(ctx, omega, type, campaignSettings) {
  if (type === 'email') {
    return ctx.email.sendCampaign({ ...campaignSettings, sendAt: 'now' });
  }

  return sendPushCampaign(ctx, omega, campaignSettings);
}
