import path from 'path';
import { stamp } from '@omega.js/client/modules/stamp.js';
import { redactTextForLog } from '../../../helpers/log-redaction.js';
import loadProvider from '../../../libraries/load-provider.js';
import { moneyOf } from '../../../libraries/payment/money.js';
import { OUTSIDE_WINDOW_MESSAGE, isWithinRefundWindow, oneTimeRefundRefusal } from '../../../libraries/payment/refund-policy.js';

/**
 * POST /payments/refund
 * Refunds a purchase (docs/backend/payment-system.md § Refunds). Two subjects:
 *
 * - No `orderId`: the authenticated user's SUBSCRIPTION, which has to be cancelled or
 *   pending cancellation first.
 * - With `orderId`: a ONE-TIME purchase. It never touches the user doc, so its
 *   payments-orders doc IS the subject.
 *
 * The provider issues the refund, and its webhook drives the pipeline.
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
    return ctx.respond('Refund must be confirmed', { code: 400 });
  }

  // A named order is a one-time purchase — its own subject, its own guards
  if (data.orderId) {
    return refundOneTimePurchase({ ctx, uid, data });
  }

  const subscription = user.subscription;

  // Require a paid subscription
  if (!subscription || subscription.product?.id === 'basic') {
    ctx.log(`Refund rejected: uid=${uid}, no paid subscription`);
    return ctx.respond('No paid subscription found', { code: 400 });
  }

  // Require cancelled or pending cancellation — cannot refund an active subscription
  const isCancelled = subscription.status === 'cancelled';
  const isPendingCancel = subscription.cancellation?.pending === true;

  if (!isCancelled && !isPendingCancel) {
    ctx.log(`Refund rejected: uid=${uid}, status=${subscription.status}, pending=${subscription.cancellation?.pending}`);
    return ctx.respond('Subscription must be cancelled or pending cancellation before requesting a refund', { code: 400 });
  }

  // Reject if the most recent payment is older than 6 months
  const startDateUNIX = subscription.payment?.startDate?.timestampUNIX
    || subscription.payment?.updatedBy?.date?.timestampUNIX;

  if (!isWithinRefundWindow(startDateUNIX)) {
    ctx.log(`Refund rejected: uid=${uid}, payment too old (startDate=${new Date(startDateUNIX * 1000).toISOString()})`);
    return ctx.respond(OUTSIDE_WINDOW_MESSAGE, { code: 400 });
  }

  const provider = subscription.payment?.provider;
  const resourceId = subscription.payment?.resourceId;

  if (!provider || !resourceId) {
    ctx.log(`Refund rejected: uid=${uid}, missing provider=${provider} or resourceId=${resourceId}`);
    return ctx.respond('Subscription payment details not found', { code: 400 });
  }

  // Load the provider module
  let providerModule;
  try {
    providerModule = loadProvider(path.join(import.meta.dirname, 'providers'), provider);
  } catch (e) {
    return ctx.respond(`Unknown provider: ${provider}`, { code: 400 });
  }

  // Process the refund via the provider
  let refund;
  try {
    refund = await providerModule.processRefund({ resourceId, uid, subscription, ctx });
  } catch (e) {
    // The provider's own words stay in the logs — a client gets one neutral
    // sentence, never an SDK message naming our internals.
    ctx.error(`Failed to process refund via ${provider}: uid=${uid}, sub=${resourceId}, error=${redactTextForLog(e.message)}`);
    return ctx.respond('We could not process your refund right now. Please try again shortly.', { code: 500 });
  }

  // Store refund reason/feedback on the order doc
  const orderId = subscription.payment?.orderId;

  if (orderId) {
    await storeRefundRequest({ ctx, orderId, uid, refund, data });
  }

  ctx.log(`Refund processed: uid=${uid}, provider=${provider}, sub=${resourceId}, amount=${moneyOf(refund)}, full=${refund.full}, reason=${data.reason}`);

  return ctx.respond({ success: true, refund });
};

/**
 * Refund a ONE-TIME purchase, named by its payments-orders doc.
 *
 * The subject is the order, not the user doc: a one-time purchase writes nothing
 * to users/{uid}.subscription, so there is no subscription state to check and
 * nothing to cancel — the purchase is either refundable or it is not.
 *
 * @param {object} options
 * @param {object} options.ctx - Context
 * @param {string} options.uid - The caller's UID
 * @param {object} options.settings - Resolved request settings
 */
async function refundOneTimePurchase({ ctx, uid, data }) {
  const orderId = data.orderId;
  const order = (await ctx.omega.utilities.getRecord('payments-orders', orderId))?.data();

  // Missing and not-yours answer identically: an order id must never be a probe
  // for whether somebody else's purchase exists
  if (!order || order.owner !== uid) {
    ctx.log(`Refund rejected: uid=${uid}, orderId=${orderId}, exists=${!!order}, owner=${order?.owner || 'null'}`);
    return ctx.respond('Order not found', { code: 400 });
  }

  // Type, already-refunded, age and payment details, in the ONE place that
  // decides them: the account page's orders list offers its refund button off
  // the same predicate, so a button it offers is a refund this route accepts.
  const refusal = oneTimeRefundRefusal(order);

  if (refusal) {
    ctx.log(`Refund rejected: uid=${uid}, orderId=${orderId}, ${refusal.reason} (type=${order.type}, status=${order.unified?.status}, request=${!!order.requests?.refund})`);
    return ctx.respond(refusal.message, { code: 400 });
  }

  const provider = order.provider || order.unified?.payment?.provider;
  const resourceId = order.resourceId || order.unified?.payment?.resourceId;

  // Load the provider module
  let providerModule;
  try {
    providerModule = loadProvider(path.join(import.meta.dirname, 'providers'), provider);
  } catch (e) {
    return ctx.respond(`Unknown provider: ${provider}`, { code: 400 });
  }

  // Process the refund via the provider
  let refund;
  try {
    refund = await providerModule.processOneTimeRefund({ resourceId, uid, order, ctx });
  } catch (e) {
    // The provider's own words stay in the logs — a client gets one neutral
    // sentence, never an SDK message naming our internals.
    ctx.error(`Failed to process one-time refund via ${provider}: uid=${uid}, orderId=${orderId}, resource=${resourceId}, error=${redactTextForLog(e.message)}`);
    return ctx.respond('We could not process your refund right now. Please try again shortly.', { code: 500 });
  }

  await storeRefundRequest({ ctx, orderId, uid, refund, data });

  ctx.log(`One-time refund processed: uid=${uid}, provider=${provider}, orderId=${orderId}, resource=${resourceId}, amount=${moneyOf(refund)}, reason=${data.reason}`);

  return ctx.respond({ success: true, refund });
}

/**
 * Store the refund reason/feedback on the order doc.
 *
 * ONE shape for both subjects — the refund record on an order must not differ
 * depending on which branch wrote it.
 *
 * @param {object} options
 * @param {object} options.ctx - Context
 * @param {string} options.orderId - The payments-orders id, `options.uid` whose it is
 * @param {object} options.refund - What the provider returned ({ unitAmount, currency, full })
 * @param {object} options.settings - Resolved request settings (reason, feedback)
 */
async function storeRefundRequest({ ctx, orderId, uid, refund, data }) {
  const admin = ctx.omega.firebase.admin;

  await admin.firestore().doc(`payments-orders/${orderId}`).set({
    owner: uid,
    requests: {
      refund: {
        reason: data.reason || null,
        feedback: data.feedback || null,
        unitAmount: refund.unitAmount,
        currency: refund.currency,
        full: refund.full,
        date: stamp(),
      },
    },
  }, { merge: true });

  ctx.log(`Stored refund request on payments-orders/${orderId}: reason=${data.reason}, amount=${moneyOf(refund)}`);
}

