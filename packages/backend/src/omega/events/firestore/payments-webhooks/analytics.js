const { redactTextForLog } = require('../../../helpers/log-redaction.js');
const discountCodes = require('../../../libraries/payment/discount-codes.js');
const isTrialing = require('../../../routes/payments/cancel/_is-trialing.js');
const { deliverConversion, delivered } = require('../../../libraries/analytics/conversions.js');
const { buildAttributionContext, buildIdentity } = require('../../../libraries/analytics/match-data.js');

/**
 * Payment analytics: maps a transition, or a bare payment event, to a CANONICAL event
 * name and params; the delivery library owns every platform's dialect. The rules:
 * docs/backend/payment-system.md § Subscription Transitions.
 *
 * Deliberately event-less: `cancellation-requested` (nothing ended, no money moved) and
 * a `payment-failed` outside a trial (the provider still retries). The resolver reads
 * the subscription's TERM, never an invoice amount, so a real charge taken INSIDE a
 * trial books nothing. A trial outcome no provider announces (PayPal's) is the daily
 * trial-lapse sweep's to report.
 */

/**
 * Track payment events across analytics platforms.
 * @param {object} options - Also ctx, uid, provider, eventType, `category` and `transitionName`, if any
 * @param {object} options.unified - The unified subscription/purchase object
 * @param {object} options.order - The order doc about to be written (attribution, request, consent)
 * @param {object} [options.userDoc] - The owner's user doc: the email/phone the match data hashes
 * @param {object|null} [options.refundDetails] - The library's { amount, currency, reason }
 * @param {object|null} [options.before] - The subscription as it stood BEFORE this event
 * @param {string|null} [options.chargeId] - THIS charge's own provider id, where the event names one
 * @param {boolean|null} [options.firstCharge] - Whether that charge was the subscription's first (resolveFirstCharge()), null when not known
 * @returns {Promise<void>} Ends once each platform has answered. It never rejects: one that is down fails no payment
 */
async function trackPayment({ category, transitionName, eventType, unified, order, userDoc, refundDetails, before, uid, provider, chargeId, firstCharge, ctx }) {
  const omega = ctx.omega;
  const config = omega.config;

  try {
    // Resolve what kind of payment event this is
    const resolved = resolvePaymentEvent(category, transitionName, eventType, unified, order, refundDetails, before, firstCharge);

    if (!resolved) {
      ctx.log(`trackPayment: skipped — no trackable event (category=${category}, transition=${transitionName || 'null'}, eventType=${eventType})`);
      return;
    }

    const currency = config.payment?.currency || 'USD';

    ctx.log(`trackPayment: event=${resolved.event}, reason=${resolved.reason}, value=${resolved.value}, currency=${currency}, product=${resolved.productId}, uid=${uid}, provider=${provider}`);

    await delivered(deliverConversion({
      event: resolved.event,
      params: buildParams({ resolved, currency, provider, order, chargeId, firstCharge }),
      attribution: buildAttributionContext(order?.attribution),
      // The doc goes in whole: the ONE reader takes every match parameter off
      // it, so this call site never decides which key an address lives under.
      identity: buildIdentity({
        uid,
        user: userDoc,
        request: order?.request,
      }),
      trackingConsent: order?.trackingConsent,
      eventId: resolveEventId(resolved, order),
      ctx,
      omega,
    }));
  } catch (e) {
    ctx.error(`trackPayment failed: ${e.message}`, e);
  }
}

/**
 * The canonical commerce params every money event carries.
 * GA4's vocabulary IS the canonical one; Meta and TikTok reshape it in the catalog.
 */
function buildParams({ resolved, currency, provider, order, chargeId, firstCharge }) {
  return {
    transaction_id: resolveTransactionId({ resolved, order, chargeId, firstCharge }),
    value: resolved.value,
    currency: currency,
    items: [{
      item_id: resolved.productId,
      item_name: resolved.productName,
      item_category: resolved.category,
      price: resolved.value,
      quantity: 1,
    }],
    payment_provider: provider,
    payment_frequency: resolved.frequency,
    is_trial: resolved.isTrial,
    is_recurring: resolved.isRecurring,
    // The plan a switch came FROM — only a plan change has one, and `items` above
    // is always the plan they switched TO.
    ...(resolved.previous ? {
      previous_item_id: resolved.previous.productId,
      previous_item_name: resolved.previous.productName,
      previous_value: resolved.previous.value,
    } : {}),
  };
}

// The money events with a BROWSER half. Both halves can only ever agree on the
// ORDER — the browser holds nothing else — and both are the FIRST charge of that
// order, so the order id names exactly one charge here.
const ORDER_KEYED_EVENTS = ['purchase', 'trial_start'];

// The events that report a charge the ORDER cannot name: a subscription bills
// again and again against one order, so each of these carries the provider's own
// id for the charge it is about.
const CHARGE_KEYED_EVENTS = ['trial_convert', 'subscription_renew', 'payment_recovered', 'refund'];

/**
 * The `transaction_id` this fire carries: ONE id per CHARGE, since GA4 deduplicates on it
 * and a subscription's id would drop every renewal (docs/shared/analytics.md § The
 * placement rule). A refund nets against its purchase only under the purchase's own id.
 * @param {object} options
 * @param {object} options.resolved - The resolved payment event
 * @param {object} [options.order] - The order doc this event is about
 * @param {string|null} [options.chargeId] - The provider's id for this charge
 * @param {boolean|null} [options.firstCharge] - Whether that charge was the subscription's first
 * @returns {string|undefined}
 */
function resolveTransactionId({ resolved, order, chargeId, firstCharge }) {
  if (ORDER_KEYED_EVENTS.includes(resolved.event)) {
    return order?.id || resolved.resourceId;
  }

  if (CHARGE_KEYED_EVENTS.includes(resolved.event)) {
    // A refund of the charge the purchase went out under: a one-time order's single
    // charge, or a subscription's first. Both purchases were reported under the order id.
    if (resolved.event === 'refund' && (resolved.category === 'one-time' || firstCharge === true)) {
      return order?.id || resolved.resourceId;
    }

    return chargeId || order?.metadata?.updatedBy?.event?.id || resolved.resourceId;
  }

  return resolved.resourceId;
}

/**
 * The platform dedupe id for this fire.
 *
 * `purchase` and `trial_start` have a BROWSER twin, and `<canonical>.<orderId>` is the
 * only id the confirmation page can compute: any other id here is a double count. A
 * reused order id is safe, since a win-back's second purchase lands long after the
 * platforms' dedupe windows.
 *
 * Everything else keys on the WEBHOOK delivery: a subscription renews against one order
 * forever, so an order id would have every renewal dropped as a duplicate.
 */
function resolveEventId(resolved, order) {
  if (ORDER_KEYED_EVENTS.includes(resolved.event)) {
    return `${resolved.event}.${order?.id}`;
  }

  // A trial has ONE outcome, seen by this webhook or, when none comes, by the
  // trial-lapse sweep. Both key on the SUBSCRIPTION, so a race between them is one
  // conversion to every platform that deduplicates.
  if (resolved.event === 'trial_convert' || resolved.event === 'trial_lapse') {
    return `${resolved.event}.${resolved.resourceId}`;
  }

  return `${resolved.event}.${order?.metadata?.updatedBy?.event?.id || order?.id}`;
}

// ---------------------------------------------------------------------------
// Event resolution
// ---------------------------------------------------------------------------

/**
 * Determine what kind of payment event occurred and extract common fields
 * @param {string} category - 'subscription' | 'one-time'
 * @param {string|null} transitionName - The detected transition
 * @param {string} eventType - The provider's webhook event name
 * @param {object} unified - The unified subscription/purchase object
 * @param {object} order - The order doc
 * @param {object|null} [refundDetails] - The library's { amount, currency, reason }
 * @param {object|null} [before] - The subscription as it stood BEFORE this event
 * @param {boolean|null} [firstCharge] - Whether this charge was the subscription's first
 * @returns {object|null} null tracks nothing; `event` is the canonical name, `reason` the finer why the logs read
 */
function resolvePaymentEvent(category, transitionName, eventType, unified, order, refundDetails, before, firstCharge) {
  const productId = unified.product?.id;
  const productName = unified.product?.name;
  const frequency = unified.payment?.frequency || null;
  const isTrial = unified.trial?.claimed === true;
  const resourceId = unified.payment?.resourceId;
  const price = parseFloat(unified.payment?.price || 0);

  // Compute actual amount paid (accounting for trial and discount)
  const value = resolveActualValue(price, isTrial, order?.discount);

  // `category` rides along: a refund's transaction id turns on it (a one-time
  // order names one charge, a subscription names many). It also feeds
  // each item's `item_category`.
  const base = { category, productId, productName, frequency, resourceId, isTrial };

  // --- Refunds (both categories) ---
  // Detected off the TRANSITION rather than the event type, so the transition
  // layer's redelivery guard covers this too: a webhook doc that already
  // completed once detects no transition, and reports no second refund.
  if (transitionName === 'payment-refunded' || transitionName === 'purchase-refunded') {
    return {
      ...base,
      event: 'refund',
      reason: 'refund',
      // What actually went back to the customer — the provider's own number,
      // and only the price as a last resort (a partial refund reported as the
      // full price would overstate the reversal).
      value: resolveRefundValue(refundDetails, unified, price),
      isRecurring: false,
    };
  }

  // --- Subscription transitions ---
  if (category === 'subscription') {
    if (transitionName === 'new-subscription' && isTrial) {
      return { ...base, event: 'trial_start', reason: 'trial-started', value: 0, isRecurring: false };
    }

    if (transitionName === 'new-subscription') {
      return { ...base, event: 'purchase', reason: 'first-purchase', value, isRecurring: false };
    }

    // A win-back is a returning customer buying again — a purchase, at what they
    // actually paid. Its checkout arrives on a payment event, so without this the
    // renewal branch below would claim it and report recurring revenue.
    if (transitionName === 'subscription-winback') {
      return { ...base, event: 'purchase', reason: 'winback-purchase', value, isRecurring: false };
    }

    if (transitionName === 'payment-recovered') {
      return { ...base, event: 'payment_recovered', reason: 'payment-recovered', value: price, isRecurring: true };
    }

    // The cancellation that TOOK EFFECT, valued at the price the churn cost. Inside the
    // trial it is the trial's own lapse, and after a lapse was reported it is nothing:
    // nobody who never paid is churn. The payload's own term overrules the prior state,
    // since a degraded delivery stores none.
    if (transitionName === 'subscription-cancelled') {
      const outlived = outlivedItsTrial(unified, before);

      if (!outlived && isInsideTrial(before)) {
        return { ...base, event: 'trial_lapse', reason: 'trial-cancelled', value: price, isRecurring: false };
      }

      if (!outlived && isLapsedTrialSuspension(before)) {
        return null;
      }

      return { ...base, event: 'subscription_cancel', reason: 'subscription-cancelled', value: price, isRecurring: false };
    }

    // The scheduled cancellation the subscriber took back. No money moves, so the
    // value is the subscription that was KEPT — what the retention win is worth,
    // and the mirror of the churn number the cancellation above reports.
    if (transitionName === 'cancellation-removed') {
      return { ...base, event: 'subscription_uncancel', reason: 'cancellation-removed', value: price, isRecurring: false };
    }

    // An upgrade or a downgrade. No money moves at the switch itself (the
    // provider prorates on its own schedule), so the value is what the customer
    // now pays — and the plan they came from rides along, which is the only way
    // the direction is readable without a second event.
    if (transitionName === 'plan-changed') {
      return {
        ...base,
        event: 'subscription_plan_change',
        reason: 'plan-changed',
        value: price,
        isRecurring: false,
        previous: {
          productId: before?.product?.id || null,
          productName: before?.product?.name || null,
          value: parseFloat(before?.payment?.price || 0),
        },
      };
    }

    // The trial that ended without ever paying. It has the same active → suspended
    // shape a routine dunning failure has, so the PRIOR state is what tells them
    // apart: only a subscription still inside its trial had been charged nothing at
    // all. The value is the subscription that never started paying.
    if (transitionName === 'payment-failed' && isInsideTrial(before)) {
      return { ...base, event: 'trial_lapse', reason: 'trial-lapsed', value: price, isRecurring: false };
    }

    // The first REAL charge after a trial. It arrives exactly like a renewal (no
    // transition, a payment event), so without this check it reads as one, and
    // the funnel's most valuable step is indistinguishable from month two.
    if (isTrialConversion({ transitionName, eventType, unified, before })) {
      return {
        ...base,
        event: 'trial_convert',
        reason: 'trial-converted',
        // A checkout discount lands on exactly this invoice — the trial's own $0
        // is behind us, so this is the one charge it can apply to.
        value: resolveActualValue(price, false, order?.discount),
        isRecurring: false,
      };
    }

    // The subscription's first charge, arriving as a payment of its own after the
    // purchase it paid for was reported: reporting it again counts the sale twice
    if (!transitionName && isPaymentEvent(eventType) && firstCharge === true) {
      return null;
    }

    // A payment event with no transition is a renewal, always at full price (a discount
    // is one-time). Never INSIDE the trial: the trial-start invoice is a $0 payment
    // event, and this branch reads the PLAN price. `before` keeps a thin delivery from
    // reading as a trial and swallowing a real renewal.
    if (!transitionName && isPaymentEvent(eventType) && price > 0 && !isInsideTrial(unified, before)) {
      return { ...base, event: 'subscription_renew', reason: 'renewal', value: price, isRecurring: true };
    }

    return null;
  }

  // --- One-time transitions ---
  if (category === 'one-time') {
    if (transitionName === 'purchase-completed') {
      return { ...base, event: 'purchase', reason: 'one-time-purchase', value, isRecurring: false, productId: productId || 'unknown', productName: productName || 'Unknown' };
    }

    return null;
  }

  return null;
}

/**
 * Is this charge the trial's CONVERSION, its first real money? It reads two durable facts,
 * a trial ever claimed and no `trial.outcome` yet, never whether the stored doc is in its
 * trial now: a provider may push the term out long before it announces the charge. The
 * trial must be OVER, which declines the $0 invoice it STARTS with.
 * @param {object} options
 * @param {string|null} options.transitionName - The detected transition (a conversion has none)
 * @param {string} options.eventType - The provider's webhook event name
 * @param {object} options.unified - The subscription the provider just delivered
 * @param {object|null} [options.before] - The stored subscription this event arrived at
 * @returns {boolean}
 */
function isTrialConversion({ transitionName, eventType, unified, before }) {
  if (transitionName || !isPaymentEvent(eventType) || parseFloat(unified?.payment?.price || 0) <= 0) {
    return false;
  }

  const claimedATrial = unified?.trial?.claimed === true || before?.trial?.claimed === true;

  return !!(claimedATrial && !before?.trial?.outcome && !isInsideTrial(unified, before));
}

/**
 * Is this subscription still INSIDE its free trial, for reporting purposes?
 *
 * `_is-trialing.js` decides, widened only here for Chargebee, whose in-trial payload
 * names no term. The widening stays OUT of that shared predicate: it also waives the
 * cancel route's guard, which missing data must never do. A prior state with a real
 * term bounds it: a term missing now is a hole in the delivery
 * (docs/backend/payment-system.md § POST /payments/cancel).
 * @param {object|null} [subscription] - A subscription object
 * @param {object|null} [before] - The state a delivered payload arrived FROM; omit it for a STORED subscription.
 * @returns {boolean}
 */
function isInsideTrial(subscription, before) {
  if (isTrialing(subscription)) {
    return true;
  }

  if (before?.expires?.timestampUNIX) {
    return false;
  }

  return !!(subscription?.trial?.claimed
    && subscription?.status === 'active'
    && subscription?.trial?.expires?.timestampUNIX
    && !subscription?.expires?.timestampUNIX);
}

/**
 * Does the payload in hand PROVE this subscription outlived its trial?
 *
 * A term reaching PAST the trial's end can only have been paid for, so it overrules a
 * prior state whose degraded delivery lost its term. A missing date proves nothing. A
 * cancelled trial never trips it: Stripe's ends exactly at the trial's end, and
 * Chargebee's has no term at all.
 *
 * @param {object|null} [subscription] - The payload the provider just delivered
 * @param {object|null} [before] - The state it arrived FROM
 * @returns {boolean}
 */
function outlivedItsTrial(subscription, before) {
  const trialExpires = before?.trial?.expires?.timestampUNIX;
  const expires = subscription?.expires?.timestampUNIX;

  return !!(trialExpires && expires && expires > trialExpires);
}

/**
 * Is this the suspension a LAPSED trial leaves behind?
 *
 * A lapsed trial and a subscriber who paid for months share the `suspended` state. The
 * term tells them apart: an unconverted trial never moved its term past the trial's
 * end, and a Chargebee one never had a term.
 *
 * @param {object|null} [subscription] - A subscription object
 * @returns {boolean}
 */
function isLapsedTrialSuspension(subscription) {
  const trialExpires = subscription?.trial?.expires?.timestampUNIX;
  const expires = subscription?.expires?.timestampUNIX;

  return !!(subscription?.status === 'suspended'
    && subscription?.trial?.claimed
    && trialExpires
    && (expires === trialExpires || !expires));
}

/**
 * Compute the actual amount paid, accounting for trial and promo discount
 * Trial = $0, discount = price - savings, otherwise full price
 */
function resolveActualValue(price, isTrial, discount) {
  if (isTrial) {
    return 0;
  }

  // Both coupon shapes count — gating on `percent` alone reported the LIST price
  // as revenue for an amount-based code while the customer paid less
  if (discount?.valid === true) {
    return discountCodes.applyToAmount(price, discount);
  }

  return price;
}

/**
 * What a refund actually reversed: the provider's amount, then the amount the
 * order fold already recorded, then the price as the last resort.
 */
function resolveRefundValue(refundDetails, unified, price) {
  const amount = refundDetails?.amount ?? unified.payment?.refund?.amount;

  return amount === null || amount === undefined ? price : parseFloat(amount);
}

/**
 * Whether this charge was its subscription's first: asked only for a transition-less payment
 * or a subscription refund, never after a trial (that first charge is the conversion).
 * `records` are the provider records the run already read, so the provider need not read them again.
 * @returns {Promise<boolean|null>} null when not asked or not answered (one warning); never rejects
 */
async function resolveFirstCharge({ library, category, transitionName, eventType, unified, before, resource, chargeId, records, provider, ctx }) {
  const reported = transitionName === 'payment-refunded' || (!transitionName && isPaymentEvent(eventType));
  const beganWithTrial = unified?.trial?.claimed === true || before?.trial?.claimed === true;

  if (category !== 'subscription' || !chargeId || !library.isFirstCharge || !reported || beganWithTrial) {
    return null;
  }

  try {
    return await library.isFirstCharge(resource, chargeId, { records, ctx });
  } catch (e) {
    ctx.warn(`FIRST CHARGE UNKNOWN: ${provider} could not say whether charge ${chargeId} was the first of ${unified?.payment?.resourceId || 'its subscription'}, so ${eventType} is reported as if it were not: ${redactTextForLog(e.message)}`);
    return null;
  }
}

/**
 * Check if a webhook event type represents a payment being made
 */
function isPaymentEvent(eventType) {
  if (!eventType) {
    return false;
  }

  return [
    // PayPal
    'PAYMENT.SALE.COMPLETED',
    // Stripe
    'invoice.payment_succeeded',
    'invoice.paid',
    // Chargebee — the renewal event its webhook parser reports for a recurring charge
    'subscription_renewed',
  ].includes(eventType);
}

module.exports = {
  trackPayment,
  // The trial-lapse sweep reports the outcomes no webhook ever announces, and both
  // paths have to agree on what "still inside the trial" means.
  isInsideTrial,
  // The pipeline stamps `trial.outcome` on the charge this books as the conversion,
  // and that stamp is what makes the NEXT charge a renewal — so the write and the
  // label read one predicate rather than a copy each.
  isTrialConversion,
  // The pipeline asks it before it tracks a payment or a subscription refund
  resolveFirstCharge,
  // Exported for testing
  resolvePaymentEvent,
  isPaymentEvent,
  buildParams,
  resolveTransactionId,
  resolveEventId,
};
