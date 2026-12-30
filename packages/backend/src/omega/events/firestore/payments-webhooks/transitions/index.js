/**
 * Payment transition detection and dispatch
 *
 * Compares subscription state before and after a webhook to detect meaningful
 * transitions (e.g., new subscription, payment failed, cancellation).
 * Dispatches to individual handler files for each transition type.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const { loadHandler } = require('../../../../libraries/load-handler.js');

// Webhook event types that mean "money went back to the customer", each the
// provider's own string: PayPal v1 sales, PayPal v2 captures (what this
// framework's own one-time purchases refund as), Stripe, Chargebee.
const REFUND_EVENTS = ['PAYMENT.SALE.REFUNDED', 'PAYMENT.CAPTURE.REFUNDED', 'charge.refunded', 'payment_refunded'];

// The transitions that are a completed purchase: a paid subscription start (a trial
// start included), a win-back, a one-time purchase. Only these close a shopper's cart.
const PURCHASE_TRANSITIONS = ['new-subscription', 'subscription-winback', 'purchase-completed'];

// How long a transition claim speaks for: wider than the race it settles (seconds),
// never unbounded. An order id lasts the subscription's whole life, so a second
// dunning cycle or plan change is a NEW occurrence of a name the order already
// carries, and an unbounded claim would suppress its email, analytics and sync.
const CLAIM_WINDOW_MS = 10 * 60 * 1000;

/**
 * Detect what transition occurred based on category and before/after state
 *
 * @param {string} category - 'subscription' or 'one-time'
 * @param {object|null} before - Previous state (null for new users / one-time)
 * @param {object} after - New unified state about to be written
 * @param {string} eventType - Original webhook event type (used for one-time detection)
 * @param {object} [options] - { previouslyCompleted } — this webhook doc already completed once
 * @returns {string|null} Transition name or null if no meaningful change
 */
function detectTransition(category, before, after, eventType, options) {
  if (category === 'subscription') {
    return detectSubscriptionTransition(before, after, eventType, options);
  }

  if (category === 'one-time') {
    return detectOneTimeTransition(eventType, options);
  }

  return null;
}

/**
 * Detect subscription state transitions by comparing before and after
 *
 * Checks are ordered by specificity — most specific first to avoid misclassification.
 *
 * @param {object|null} before - Previous users/{uid}.subscription (null/undefined for new users)
 * @param {object} after - New unified subscription
 * @param {string} eventType - Original webhook event type
 * @param {object} [options] - { previouslyCompleted } — this webhook doc already completed once
 * @returns {string|null} Transition name
 */
function detectSubscriptionTransition(before, after, eventType, options) {
  if (!after) {
    return null;
  }

  // Refund events take priority — detected by webhook event type rather than state diff
  // because the subscription state may not change meaningfully during a refund
  if (REFUND_EVENTS.includes(eventType)) {
    // Idempotency: refund detection is event-type-only, so a webhook doc that is
    // processed a second time (a redelivery, or a doc put back to pending) would
    // re-dispatch payment-refunded and email the customer about the same refund
    // twice. A doc that already completed once has already sent it.
    if (options?.previouslyCompleted) {
      return null;
    }

    return 'payment-refunded';
  }

  const beforeStatus = before?.status;
  const afterStatus = after.status;

  // 1. new-subscription: basic/null → active paid (handler checks after.trial.claimed for trial info)
  if (isBasicOrNull(before) && afterStatus === 'active' && isPaid(after)) {
    return 'new-subscription';
  }

  // 2. subscription-winback: cancelled paid → active paid. A full cancellation
  // leaves the paid product id in place, so without this rule a returning
  // subscriber matches nothing here: no confirmation email, and analytics read
  // the checkout as a renewal.
  if (beforeStatus === 'cancelled' && isPaid(before) && afterStatus === 'active' && isPaid(after)) {
    return 'subscription-winback';
  }

  // 3. checkout-declined: basic/null → suspended. Users are born active on basic,
  // so a declined FIRST checkout reads as active → suspended and, left to the
  // dunning rule, sends the renewal-dunning email to someone who never had a
  // subscription to dun.
  if (isBasicOrNull(before) && afterStatus === 'suspended') {
    return 'checkout-declined';
  }

  // 3b. checkout-declined, the win-back branch: cancelled paid → suspended. A full
  // cancellation keeps the paid product id, so no other rule here matches a returning
  // subscriber whose payment declines. Same handler as above: the user is at the
  // checkout watching it fail, so it logs and sends no dunning email.
  if (beforeStatus === 'cancelled' && isPaid(before) && afterStatus === 'suspended') {
    return 'checkout-declined';
  }

  // 4. payment-failed: active → suspended
  if (beforeStatus === 'active' && afterStatus === 'suspended') {
    return 'payment-failed';
  }

  const isNewlyPending = !before?.cancellation?.pending && !!after.cancellation?.pending;

  // 5. payment-recovered: suspended → active. One that comes back with a cancellation newly
  // pending was cancelled with paid time left, and no payment went through
  if (beforeStatus === 'suspended' && afterStatus === 'active' && !isNewlyPending) {
    return 'payment-recovered';
  }

  // 6. cancellation-requested: pending flips from false → true and the plan is active
  if (afterStatus === 'active' && isNewlyPending) {
    return 'cancellation-requested';
  }

  // 7. cancellation-removed: pending flips from true → false on the same product
  // while still active — the uncancel route's half of the pair above. Same product
  // and behind payment-recovered, so a plan change or a recovery that also clears
  // the schedule keeps its own, more meaningful, name.
  if (
    afterStatus === 'active'
    && before?.cancellation?.pending
    && !after.cancellation?.pending
    && before.product?.id === after.product?.id
  ) {
    return 'cancellation-removed';
  }

  // 8. subscription-cancelled: any non-cancelled → cancelled
  if (beforeStatus !== 'cancelled' && afterStatus === 'cancelled') {
    return 'subscription-cancelled';
  }

  // 9. plan-changed: both active, both paid, different product
  if (
    beforeStatus === 'active'
    && afterStatus === 'active'
    && isPaid(before)
    && isPaid(after)
    && before.product.id !== after.product.id
  ) {
    return 'plan-changed';
  }

  return null;
}

/**
 * Detect one-time payment transitions from event type
 * Simpler than subscriptions — no before/after comparison needed
 *
 * @param {string} eventType - Webhook event type
 * @param {object} [options] - { previouslyCompleted } — this webhook doc already completed once
 * @returns {string|null} Transition name
 */
function detectOneTimeTransition(eventType, options) {
  // Idempotency: EVERY transition on this side is detected from the event type
  // alone, so a webhook doc processed a second time (a redelivery, or a doc put
  // back to pending) would email the customer about the same purchase or refund twice.
  if (options?.previouslyCompleted) {
    return null;
  }

  // Refunds first, and by event type alone — a one-time purchase has no
  // before/after state to diff, the event IS the transition. The strings are the
  // same provider strings the subscription side reads.
  if (REFUND_EVENTS.includes(eventType)) {
    return 'purchase-refunded';
  }

  // Stripe
  if (eventType === 'checkout.session.completed') {
    return 'purchase-completed';
  }

  if (eventType === 'invoice.payment_failed') {
    return 'purchase-failed';
  }

  // PayPal
  if (eventType === 'CHECKOUT.ORDER.APPROVED') {
    return 'purchase-completed';
  }

  // Chargebee. Its provider routes a subscription-less payment_failed to
  // category one-time (routes/payments/webhook/providers/chargebee.js). The
  // subscription side never reaches here: it names payment-failed off the
  // active → suspended state diff, not off this string.
  if (eventType === 'payment_failed') {
    return 'purchase-failed';
  }

  // The success half of that pair. It has to be THIS string, never `invoice_generated`:
  // an invoice is born unpaid, so that would send a receipt nobody paid for. A
  // payment_succeeded carrying a subscription gets no category from its provider,
  // because `subscription_renewed` owns that revenue.
  if (eventType === 'payment_succeeded') {
    return 'purchase-completed';
  }

  // Coinbase Commerce: `charge:confirmed` is its whole success half. Its siblings
  // map to NOTHING on purpose, though both write their order: `charge:pending` is
  // money not yet confirmed, and `charge:failed` is an abandoned checkout, which
  // is never mailed (docs/backend/payment-system.md).
  if (eventType === 'charge:confirmed') {
    return 'purchase-completed';
  }

  return null;
}

/**
 * Claim a detected transition for one order, so only one of two webhooks racing on
 * the same checkout dispatches it. Per order AND transition name; the transaction's
 * read locks the order document (docs/backend/payment-system.md).
 * @param {object} options
 * @param {object} options.admin - The firebase-admin handle
 * @param {string} options.orderId - The order the transition belongs to, `options.uid` whose it is: a first claim makes its record
 * @param {string} options.transitionName - e.g., 'new-subscription', 'payment-failed'
 * @param {string} options.eventId - The webhook event making the claim
 * @param {{ timestamp: string, timestampUNIX: number }} options.now - This run's stamp
 * @returns {Promise<{ claimed: boolean, eventId: string }>} `eventId` holds the claim either way
 */
async function claim({ admin, orderId, uid, transitionName, eventId, now }) {
  const orderRef = admin.firestore().doc(`payments-orders/${orderId}`);

  return admin.firestore().runTransaction(async (transaction) => {
    const orderDoc = await transaction.get(orderRef);
    const existing = orderDoc.data()?.transitions?.[transitionName];

    // A FAILED claim is retaken at any age (the retry re-runs the SAME event id), and
    // so is one older than the window: a repeat, not half of a race. Any other
    // refuses whoever asks, the event that holds it included. A claim with no stamp
    // cannot be shown to be fresh.
    const spent = existing && (now.timestampUNIX - (existing.timestampUNIX || 0)) * 1000 >= CLAIM_WINDOW_MS;

    if (existing && existing.status !== 'failed' && !spent) {
      return { claimed: false, eventId: existing.eventId || 'unknown' };
    }

    transaction.set(orderRef, {
      owner: uid,
      transitions: {
        [transitionName]: {
          eventId: eventId,
          status: 'claimed',
          ...now,
        },
      },
    }, { merge: true });

    return { claimed: true, eventId: eventId };
  });
}

/**
 * Record how the run that WON a claim ended: the holder can still throw after
 * claiming, and a `failed` claim is the one `claim()` retakes inside its window.
 * Only the run that took the claim calls this; with no order there is nothing to settle.
 *
 * @param {object} options
 * @param {object} options.admin - The firebase-admin handle
 * @param {object} options.claim - The claim this run won: `{ orderId, transitionName }`
 * @param {string} options.status - 'done' or 'failed'
 * @returns {Promise<void>}
 */
async function settleClaim({ admin, claim, status }) {
  if (!claim.orderId || !claim.transitionName) {
    return;
  }

  await admin.firestore().doc(`payments-orders/${claim.orderId}`).set({
    transitions: {
      [claim.transitionName]: {
        status: status,
      },
    },
  }, { merge: true });
}

/**
 * Run a transition's handler. It never rejects: a mail that failed undoes no payment.
 *
 * @param {string} transitionName - e.g., 'new-subscription', 'payment-failed'
 * @param {string} category - 'subscription' or 'one-time'
 * @param {object} context - Full context passed to the handler
 * @returns {Promise<void>} Ends once the handler's email is out, or has failed
 */
async function dispatch(transitionName, category, context) {
  const { ctx } = context;
  const handlerPath = path.join(__dirname, category, `${transitionName}.js`);

  // Neither a missing file nor a broken one fails the webhook; a broken one is reported
  if (!jetpack.exists(handlerPath)) {
    ctx.error(`Transition handler [${category}/${transitionName}] not found: ${handlerPath}`);
    return;
  }

  let handler;

  try {
    handler = loadHandler(handlerPath);
  } catch (e) {
    ctx.report(`Transition handler [${category}/${transitionName}] failed to load: ${e.message}`, { code: 500 });
    return;
  }

  try {
    await handler(context);
  } catch (e) {
    ctx.error(`Transition handler [${category}/${transitionName}] of ${context.uid} failed: ${e.message}`, e);
  }
}

// ─── Helpers ───

function isBasicOrNull(sub) {
  return !sub || !sub.product || sub.product.id === 'basic';
}

function isPaid(sub) {
  return sub && sub.product && sub.product.id !== 'basic';
}

module.exports = {
  detectTransition,
  detectSubscriptionTransition,
  detectOneTimeTransition,
  claim,
  settleClaim,
  dispatch,
  CLAIM_WINDOW_MS,
  PURCHASE_TRANSITIONS,
  // Exported for testing
  REFUND_EVENTS,
  isBasicOrNull,
  isPaid,
};
