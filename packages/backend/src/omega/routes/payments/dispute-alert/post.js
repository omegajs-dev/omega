import path from 'path';
import { stamp } from '@omega.js/client/modules/stamp.js';
import loadProvider from '../../../libraries/load-provider.js';
import safeCompare from '../../../helpers/safe-compare.js';
import env from '../../../libraries/env.js';
import { brandCurrency, moneyOf } from '../../../libraries/payment/money.js';

// The alert service's words about who paid
export const privateBody = true;

/**
 * POST /payments/dispute-alert?provider=chargeblast&key=XXX
 * Receives dispute alert webhooks (e.g., from Chargeblast), validates them,
 * and saves to Firestore for async processing via onWrite trigger
 *
 * Query params:
 *   - provider: alert provider name (default: 'chargeblast')
 *   - key: must match OMEGA_WEBHOOK_KEY
 *
 * This handler is provider-agnostic. Each provider module defines normalize(body, { currency }):
 * the standard dispute alert shape, in the brand's `currency` when the alert names none.
 */
export default async ({ ctx, omega }) => {
  const admin = omega.firebase.admin;
  const body = ctx.request.body;
  const query = ctx.request.query;

  // Validate key
  const key = query.key;
  if (!safeCompare(key, env.get('OMEGA_WEBHOOK_KEY'))) {
    return ctx.respond('Invalid key', { code: 401 });
  }

  // Determine alert provider (default: chargeblast)
  const provider = query.provider || 'chargeblast';

  // Load the provider module
  let providerModule;
  try {
    providerModule = loadProvider(path.join(import.meta.dirname, 'providers'), provider);
  } catch (e) {
    return ctx.respond(`Unknown alert provider: ${provider}`, { code: 400 });
  }

  // Normalize the payload using the provider
  let alert;
  try {
    alert = providerModule.normalize(body, { currency: brandCurrency(omega.config) });
  } catch (e) {
    return ctx.respond(`Failed to normalize alert: ${e.message}`, { code: 400 });
  }

  const alertId = alert.id;

  ctx.log(`Parsed dispute alert: id=${alertId}, alertProvider=${provider}, paymentProvider=${alert.provider}, amount=${moneyOf(alert)}, card=****${alert.card.last4}`);

  const created = stamp();

  // Claim the alert, then save — in ONE transaction, for the same reason the
  // webhook route does: a read followed by a separate write leaves a window
  // where two same-instant deliveries both see no doc and both write, and a
  // dispute processed twice means two refunds.
  const docRef = admin.firestore().doc(`payments-disputes/${alertId}`);
  const claimed = await admin.firestore().runTransaction(async (transaction) => {
    const existingDoc = await transaction.get(docRef);
    const existing = existingDoc.data();

    if (existingDoc.exists) {
      const namesMore = ['chargeId', 'paymentIntentId'].some((key) => alert[key] && !existing.alert?.[key]);

      // The retry path: an alert that failed, unless its money went back before it did, and one
      // that found no charge once a delivery names what the saved one did not. A plain repeat
      // would only mail the brand again
      const failedUnrefunded = existing.status === 'failed' && existing.actions?.refund !== 'success';

      if (!failedUnrefunded && !(existing.status === 'no-match' && namesMore)) {
        return { claimed: false, status: existing.status };
      }
    }

    // Save with status=pending (trigger handles the rest)
    transaction.set(docRef, {
      id: alertId,
      // Whose payment it is, the trigger finds out by the charge
      owner: null,
      provider: provider,
      status: 'pending',
      alert: alert,
      match: null,
      actions: {
        refund: 'pending',
        cancel: 'pending',
        email: 'pending',
      },
      errors: [],
      error: null,
      metadata: {
        created: created,
        completed: {
          timestamp: null,
          timestampUNIX: null,
        },
      },
      raw: body,
    });

    return { claimed: true, endedAs: existing?.status };
  });

  if (!claimed.claimed) {
    ctx.log(`Duplicate dispute alert ${alertId}, existing status=${claimed.status}, skipping`);
    return ctx.respond({ received: true, duplicate: true });
  }

  if (claimed.endedAs) {
    ctx.log(`Retrying dispute alert ${alertId}, which ended as ${claimed.endedAs}`);
  }

  ctx.log(`Saved payments-disputes/${alertId}: alertProvider=${provider}, paymentProvider=${alert.provider}`);

  // Return 200 immediately — async processing via Firestore trigger
  return ctx.respond({ received: true });
};
