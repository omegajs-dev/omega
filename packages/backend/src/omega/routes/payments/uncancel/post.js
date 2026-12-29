import path from 'path';
import { redactTextForLog } from '../../../helpers/log-redaction.js';
import loadProvider from '../../../libraries/load-provider.js';

/**
 * POST /payments/uncancel
 * Withdraws a scheduled cancellation, so the authenticated user's subscription
 * renews as normal instead of ending at the close of the current billing period.
 *
 * The route writes no subscription state: the provider clears the cancellation and its
 * webhook drives the pipeline. A provider that cannot resume a subscription lacks the
 * uncancel() export (docs/backend/payment-system.md § Capability gating).
 */
export default async ({ ctx, user, data }) => {
  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  const uid = user.auth.uid;
  const confirmed = data.confirmed;

  // Require explicit confirmation
  if (!confirmed) {
    return ctx.respond('Resuming the subscription must be confirmed', { code: 400 });
  }

  const subscription = user.subscription;

  // Require an ACTIVE paid subscription — a suspended or already-ended term
  // cannot be resumed by clearing a scheduled cancellation
  if (!subscription || subscription.status !== 'active' || subscription.product?.id === 'basic') {
    ctx.log(`Uncancel rejected: uid=${uid}, status=${subscription?.status}, product=${subscription?.product?.id}`);
    return ctx.respond('No active paid subscription found', { code: 400 });
  }

  // Require a cancellation actually scheduled — there is nothing else to withdraw
  if (subscription.cancellation?.pending !== true) {
    ctx.log(`Uncancel rejected: uid=${uid}, no cancellation pending`);
    return ctx.respond('Your subscription is not scheduled to cancel', { code: 400 });
  }

  const provider = subscription.payment?.provider;
  const resourceId = subscription.payment?.resourceId;

  if (!provider || !resourceId) {
    ctx.log(`Uncancel rejected: uid=${uid}, missing provider=${provider} or resourceId=${resourceId}`);
    return ctx.respond('Subscription payment details not found', { code: 400 });
  }

  // Load the provider module
  let providerModule;
  try {
    providerModule = loadProvider(path.join(import.meta.dirname, 'providers'), provider);
  } catch (e) {
    return ctx.respond(`Unknown provider: ${provider}`, { code: 400 });
  }

  // The capability gate. A missing export is the provider saying it cannot do
  // this at all — a CLIENT fault to be branched on, not an outage to retry, so
  // the code rides the response properties where every 4xx carries its
  // machine-readable half, and the sentence points at the fallback that works.
  if (typeof providerModule.uncancel !== 'function') {
    ctx.log(`Uncancel not supported: uid=${uid}, provider=${provider}`);
    return ctx.respond('Your payment provider cannot resume a cancelled subscription. Please use the billing portal to manage your subscription.', {
      code: 400,
      additional: { code: 'not-supported-by-provider' },
    });
  }

  // Clear the scheduled cancellation via the provider
  try {
    await providerModule.uncancel({ resourceId, uid, subscription, ctx });
  } catch (e) {
    // The provider's own words stay in the logs — a client gets one neutral
    // sentence, never an SDK message naming our internals.
    ctx.error(`Failed to resume subscription via ${provider}: uid=${uid}, sub=${resourceId}, error=${redactTextForLog(e.message)}`);
    return ctx.respond('We could not resume your subscription right now. Please try again shortly.', { code: 500 });
  }

  // Clear the cancellation request on the order doc — the request is withdrawn,
  // so leaving the reason/feedback behind would misreport the order's state.
  // Null is the same empty shape the pipeline initializes an order with.
  const orderId = subscription.payment?.orderId;

  if (orderId) {
    const admin = ctx.omega.firebase.admin;

    await admin.firestore().doc(`payments-orders/${orderId}`).set({
      owner: uid,
      requests: {
        cancellation: null,
      },
    }, { merge: true });

    ctx.log(`Cleared cancellation request on payments-orders/${orderId}`);
  }

  ctx.log(`Cancellation withdrawn: uid=${uid}, provider=${provider}, sub=${resourceId}`);

  return ctx.respond({ success: true });
};
