/**
 * Test: payment analytics event resolution, resolvePaymentEvent() naming the
 * CANONICAL catalog event a webhook is worth tracking as.
 *
 * A recurring charge produces no transition (active → active, same product), so a
 * provider whose renewal event is missing from isPaymentEvent() silently reports
 * zero recurring revenue: every provider's renewal string is pinned here.
 *
 * A trial's outcome turns on the PRIOR state's term, so those cases pass a `before`
 * the way the webhook does.
 */
const analytics = require('../../../dist/omega/events/firestore/payments-webhooks/analytics.js');
const paypalProvider = require('../../../dist/omega/routes/payments/webhook/providers/paypal.js');
const chargebeeProvider = require('../../../dist/omega/routes/payments/webhook/providers/chargebee.js');
const stripeProvider = require('../../../dist/omega/routes/payments/webhook/providers/stripe.js');
const testProvider = require('../../../dist/omega/routes/payments/webhook/providers/test.js');
const { runTrigger, stripeAccount, withStripe, subscriptionPayload, paidSubscription, subscriberDocs } = require('../../lib/_webhook-harness.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

// A renewed paid subscription — no transition, money moved
function renewedSubscription() {
  return {
    product: { id: 'premium', name: 'Premium' },
    status: 'active',
    trial: { claimed: false },
    payment: { frequency: 'monthly', unitAmount: 999, currency: 'USD', resourceId: '_test-sub-analytics' },
  };
}

function resolveRenewal(eventType) {
  return analytics.resolvePaymentEvent('subscription', null, eventType, renewedSubscription(), {});
}

// The trial term, as every provider reports it: while a trial runs, the
// subscription's paid-through date IS the trial's end, and only the first real
// charge moves it past.
const TRIAL_END_UNIX = 1750000000;
const NEXT_TERM_UNIX = TRIAL_END_UNIX + 30 * 24 * 60 * 60;

// The subscription DURING its trial — nothing has ever been charged
function subscriptionInTrial() {
  return {
    product: { id: 'premium', name: 'Premium' },
    status: 'active',
    trial: { claimed: true, expires: { timestampUNIX: TRIAL_END_UNIX } },
    expires: { timestampUNIX: TRIAL_END_UNIX },
    payment: { frequency: 'monthly', unitAmount: 999, currency: 'USD', resourceId: '_test-sub-analytics' },
  };
}

// The same subscription once a charge has carried it past the trial's end.
// `trial.claimed` is still true — it means "this subscription HAD a trial", never
// "it converted", which is exactly why the term has to be the tiebreaker.
function subscriptionAfterTrial() {
  return { ...subscriptionInTrial(), expires: { timestampUNIX: NEXT_TERM_UNIX } };
}

// The STORED subscription once its conversion is recorded in `trial.outcome`. No
// provider payload ever carries that field: the unified transforms produce only
// `claimed` + `expires`, so this shape is a `before`, never an `after`.
function subscriptionConverted() {
  return { ...subscriptionAfterTrial(), trial: { ...subscriptionInTrial().trial, outcome: 'converted' } };
}

// Chargebee's in-trial payload (test/fixtures/chargebee/subscription-in-trial.json)
// names no `current_term_end`, so `expires` folds to the epoch while
// `trial.expires` is real. Every trial rule has to see THIS shape as a trial, or
// Chargebee's whole trial funnel goes dark.
function chargebeeSubscriptionInTrial() {
  return { ...subscriptionInTrial(), expires: { timestampUNIX: 0 } };
}

// With the provider API unreachable, the stale fallback hands over the webhook's
// own body, and a Chargebee body naming no `current_term_end` folds `expires` to
// the epoch for a PAID subscription as for a trialing one. The two payloads are
// identical, so only the state the subscription arrived FROM tells them apart.
function degradedPaidSubscription() {
  return chargebeeSubscriptionInTrial();
}

// A completed one-time purchase, as the order carries it when the refund lands
function completedPurchase() {
  return {
    product: { id: 'lifetime', name: 'Lifetime' },
    status: 'completed',
    payment: { unitAmount: 9900, currency: 'USD', resourceId: '_test-order-analytics' },
  };
}

/** The value an event goes out with, as the ad services are told it */
function valueSent(resolved) {
  return analytics.buildParams({ resolved, currency: 'USD', provider: 'stripe' }).value;
}

describe('Payment analytics event resolution (renewals per provider)', () => {
  test('stripe-renewal-tracks', async () => {
    const resolved = resolveRenewal('invoice.payment_succeeded');

    assert.ok(resolved, 'A Stripe renewal should resolve to a trackable event');
    assert.strictEqual(resolved.event, 'subscription_renew', 'Recurring revenue has its own canonical name');
    assert.strictEqual(resolved.reason, 'renewal', 'Reason should be renewal');
    assert.strictEqual(valueSent(resolved), 9.99, 'Renewals track the full price');
    assert.ok(stripeProvider.isSupported('invoice.payment_succeeded'), 'Stripe provider should accept the same event string');

    // `invoice.paid` stays out of the INGEST on purpose: Stripe fires it for
    // the same paid invoice, and with no per-invoice dedup a renewal would
    // report twice. The resolver still accepts the string for a brand that
    // pins its endpoint to it, so the ingest side is the one that decides.
    assert.strictEqual(stripeProvider.isSupported('invoice.paid'), false, 'Only one Stripe invoice event may be ingested per renewal');
  });

  test('paypal-renewal-tracks', async () => {
    const resolved = resolveRenewal('PAYMENT.SALE.COMPLETED');

    assert.ok(resolved, 'A PayPal renewal should resolve to a trackable event');
    assert.strictEqual(resolved.reason, 'renewal', 'Reason should be renewal');
    assert.ok(paypalProvider.isSupported('PAYMENT.SALE.COMPLETED'), 'PayPal provider should accept the same event string');
  });

  test('chargebee-renewal-tracks', async () => {
    const resolved = resolveRenewal('subscription_renewed');

    assert.ok(resolved, 'A Chargebee renewal should resolve to a trackable event');
    assert.strictEqual(resolved.reason, 'renewal', 'Reason should be renewal');
    assert.strictEqual(resolved.isRecurring, true, 'Renewals are recurring revenue');
    assert.ok(chargebeeProvider.isSupported('subscription_renewed'), 'Chargebee provider should accept the same event string');
  });

  test('win-back-tracks-a-purchase-not-a-renewal', async () => {
    // A returning subscriber's checkout arrives on a payment event; without
    // the win-back transition it would resolve as a renewal, recurring
    // revenue reported for what is a fresh purchase
    const resolved = analytics.resolvePaymentEvent('subscription', 'subscription-winback', 'invoice.payment_succeeded', renewedSubscription(), {});

    assert.ok(resolved, 'A win-back should resolve to a trackable event');
    assert.strictEqual(resolved.event, 'purchase', 'A win-back is reported as a purchase');
    assert.strictEqual(resolved.reason, 'winback-purchase', 'Reason should be winback-purchase');
    assert.strictEqual(resolved.isRecurring, false, 'A win-back is a purchase, not recurring revenue');
    assert.strictEqual(valueSent(resolved), 9.99, 'Value should be what the customer paid');
  });

  test('a-declined-checkout-tracks-nothing', async () => {
    // No money moved: the transition exists to suppress the dunning email,
    // not to report revenue
    const resolved = analytics.resolvePaymentEvent('subscription', 'checkout-declined', 'invoice.payment_failed', renewedSubscription(), {});

    assert.strictEqual(resolved, null, 'A declined checkout should track nothing');
  });

  test('non-payment-event-tracks-nothing', async () => {
    const resolved = resolveRenewal('subscription_changed');

    assert.strictEqual(resolved, null, 'An event where no money moved should track nothing');
  });

  // A refund is a truth event, GA4's native `refund`, never the dashboard's
  // user_refund_request, which counts a UI click as if it were the outcome.
  test('a-subscription-refund-reports-what-went-back', async () => {
    const resolved = analytics.resolvePaymentEvent(
      'subscription', 'payment-refunded', 'charge.refunded', renewedSubscription(), {},
      { unitAmount: 499, currency: 'USD', reason: 'requested_by_customer' }
    );

    assert.ok(resolved, 'A refund should resolve to a trackable event');
    assert.strictEqual(resolved.event, 'refund', 'The canonical name is GA4\'s own refund event');
    assert.strictEqual(valueSent(resolved), 4.99, 'A partial refund reports what was actually reversed, not the price');
    assert.strictEqual(resolved.isRecurring, false, 'Money going back is never recurring revenue');
  });

  test('a-one-time-refund-reports-the-refund-too', async () => {
    const resolved = analytics.resolvePaymentEvent(
      'one-time', 'purchase-refunded', 'PAYMENT.CAPTURE.REFUNDED', completedPurchase(), {},
      { unitAmount: 9900, currency: 'USD', reason: null }
    );

    assert.strictEqual(resolved.event, 'refund', 'Both categories refund through one canonical event');
    assert.strictEqual(valueSent(resolved), 99);
    assert.strictEqual(resolved.productId, 'lifetime', 'The refund keeps the purchase it reversed');
  });

  test('a-refund-with-no-provider-amount-falls-back-to-the-price', async () => {
    const unified = completedPurchase();
    const resolved = analytics.resolvePaymentEvent('one-time', 'purchase-refunded', 'charge.refunded', unified, {}, null);

    assert.strictEqual(valueSent(resolved), 99, 'A provider that names no amount still reports the reversal');
  });

  // The cancellation transitions fire an event of their own.
  test('a-cancellation-that-took-effect-is-tracked', async () => {
    const resolved = analytics.resolvePaymentEvent('subscription', 'subscription-cancelled', 'customer.subscription.deleted', renewedSubscription(), {});

    assert.ok(resolved, 'A cancellation should resolve to a trackable event');
    assert.strictEqual(resolved.event, 'subscription_cancel');
    assert.strictEqual(valueSent(resolved), 9.99, 'The value is the subscription that ended');
    assert.strictEqual(resolved.isRecurring, false, 'Nothing was charged');
  });

  // Chargebee ends a trial with no card on file by CANCELLING it, and that is
  // a lapse, never paid churn for a customer who never paid a cent.
  test('a-trial-cancelled-with-no-card-on-file-is-a-lapse-not-churn', async () => {
    const cancelled = { ...chargebeeSubscriptionInTrial(), status: 'cancelled' };

    const resolved = analytics.resolvePaymentEvent(
      'subscription', 'subscription-cancelled', 'subscription_cancelled', cancelled, {}, null, chargebeeSubscriptionInTrial()
    );

    assert.ok(resolved, 'a trial cancelled at its end should resolve to a trackable event');
    assert.strictEqual(resolved.event, 'trial_lapse', 'nobody churned: a trial ended without ever paying');
    assert.notStrictEqual(resolved.event, 'subscription_cancel', 'a customer who never paid cannot be paid churn');
    assert.strictEqual(valueSent(resolved), 9.99, 'the value is the subscription that never started paying');
    assert.strictEqual(resolved.isRecurring, false, 'nothing was ever charged');

    // The sweep derives this same id for a lapse, collapsing a race on the two
    // platforms that key on an event id. GA4 dedupes ecommerce on
    // `transaction_id` and a lapse is CUSTOM, so what keeps GA4 honest is a
    // cancelled subscription leaving the sweep's `status == active` query.
    assert.strictEqual(analytics.resolveEventId(resolved, { id: '_test-order', metadata: { updatedBy: { event: { id: 'evt_cancel' } } } }), 'trial_lapse._test-sub-analytics', 'the lapse keys on the SUBSCRIPTION however it was announced');
  });

  // The rule reads the unified TERM, never a provider name: a subscriber who
  // simply quits mid-trial on Stripe or PayPal is the same story.
  test('a-cancellation-inside-the-trial-is-a-lapse-on-every-provider', async () => {
    const cancelled = { ...subscriptionInTrial(), status: 'cancelled' };

    const resolved = analytics.resolvePaymentEvent(
      'subscription', 'subscription-cancelled', 'customer.subscription.deleted', cancelled, {}, null, subscriptionInTrial()
    );

    assert.strictEqual(resolved.event, 'trial_lapse', 'quitting mid-trial is the trial\'s outcome, not a churned subscriber');
    assert.strictEqual(resolved.isRecurring, false);
  });

  test('a-cancellation-after-the-trial-is-still-paid-churn', async () => {
    // The term is the only thing that moved: this subscriber converted and paid,
    // and their cancellation is the churn number it always was.
    const cancelled = { ...subscriptionAfterTrial(), status: 'cancelled' };

    const resolved = analytics.resolvePaymentEvent(
      'subscription', 'subscription-cancelled', 'customer.subscription.deleted', cancelled, {}, null, subscriptionAfterTrial()
    );

    assert.strictEqual(resolved.event, 'subscription_cancel', 'subscription_cancel means a PAID subscriber left');
    assert.strictEqual(valueSent(resolved), 9.99, 'the value is the subscription that ended');
  });

  // The lapse rule reads the PRIOR state, and that state is a stored delivery
  // like any other: a degraded one carries no term, which reads as a trial the
  // subscription left long ago. So the cancelled payload's own evidence has the
  // last word: a term that outlived the trial's end is a subscriber who paid.
  test('a-paid-cancellation-is-churn-even-when-the-stored-record-arrived-degraded', async () => {
    const cancelled = { ...subscriptionAfterTrial(), status: 'cancelled' };

    const resolved = analytics.resolvePaymentEvent(
      'subscription', 'subscription-cancelled', 'customer.subscription.deleted', cancelled, {}, null, degradedPaidSubscription()
    );

    assert.strictEqual(resolved.event, 'subscription_cancel', 'a thin record on file cannot turn paid churn into a trial');
    assert.strictEqual(valueSent(resolved), 9.99);
  });

  // A trial that lapses tells its story ONCE, at the decline. The provider then
  // exhausts dunning and cancels the same never-converted subscription, and that
  // second webhook must not book paid churn at full price on top of the
  // lapse, the very pollution the lapse rule exists to stop.
  test('the-dunning-that-exhausts-a-lapsed-trial-tells-no-second-story', async () => {
    // First, the trial's charge declines. This is the outcome, and it is reported.
    const suspended = { ...subscriptionInTrial(), status: 'suspended' };
    const lapse = analytics.resolvePaymentEvent(
      'subscription', 'payment-failed', 'invoice.payment_failed', suspended, {}, null, subscriptionInTrial()
    );

    assert.strictEqual(lapse.event, 'trial_lapse', 'the decline is where a lapsed trial is told');

    // Then dunning runs out and the provider cancels what it was holding.
    const cancelled = { ...subscriptionInTrial(), status: 'cancelled' };
    const resolved = analytics.resolvePaymentEvent(
      'subscription', 'subscription-cancelled', 'customer.subscription.deleted', cancelled, {}, null, suspended
    );

    assert.strictEqual(resolved, null, 'the outcome was already told at the decline');

    // Chargebee suspends a mid-trial subscription with no term of its own, so the
    // same sequence has to read alike through the epoch-expiry shape.
    const chargebeeSuspended = { ...chargebeeSubscriptionInTrial(), status: 'suspended' };
    const chargebeeCancelled = { ...chargebeeSubscriptionInTrial(), status: 'cancelled' };

    assert.strictEqual(analytics.resolvePaymentEvent('subscription', 'subscription-cancelled', 'subscription_cancelled', chargebeeCancelled, {}, null, chargebeeSuspended), null, 'a term that never existed never left the trial either');
  });

  // The boundary of the rule above: this subscriber converted and paid for
  // months before dunning took them, so the cancellation IS the churn number.
  test('the-dunning-that-exhausts-a-paying-subscriber-is-still-churn', async () => {
    const suspended = { ...subscriptionAfterTrial(), status: 'suspended' };
    const cancelled = { ...subscriptionAfterTrial(), status: 'cancelled' };

    const resolved = analytics.resolvePaymentEvent(
      'subscription', 'subscription-cancelled', 'customer.subscription.deleted', cancelled, {}, null, suspended
    );

    assert.strictEqual(resolved.event, 'subscription_cancel', 'a subscriber who paid and then lapsed on dunning is churn');
    assert.strictEqual(valueSent(resolved), 9.99, 'the value is the subscription that ended');
  });

  test('requesting-a-cancellation-stays-event-less', async () => {
    // Requesting one changes a SCHEDULE, not an outcome: the subscription is
    // still active, no money moved, and it may never cancel at all.
    const resolved = analytics.resolvePaymentEvent('subscription', 'cancellation-requested', 'customer.subscription.updated', renewedSubscription(), {});

    assert.strictEqual(resolved, null, 'cancellation-requested should track nothing');
  });

  // The uncancel fires too, or a retention win stays completely dark. The
  // pair is not symmetric on purpose.
  test('withdrawing-a-cancellation-is-a-retention-win', async () => {
    const resolved = analytics.resolvePaymentEvent('subscription', 'cancellation-removed', 'customer.subscription.updated', renewedSubscription(), {});

    assert.ok(resolved, 'an uncancel should resolve to a trackable event');
    assert.strictEqual(resolved.event, 'subscription_uncancel');
    assert.strictEqual(valueSent(resolved), 9.99, 'the value is the subscription that was kept');
    assert.strictEqual(resolved.isRecurring, false, 'nothing was charged');
  });

  // A plan change fires an event, not just an order email, or every upgrade
  // is invisible to every platform.
  test('a-plan-change-reports-the-plan-it-came-from', async () => {
    const before = {
      ...renewedSubscription(),
      product: { id: 'starter', name: 'Starter' },
      payment: { frequency: 'monthly', unitAmount: 499, currency: 'USD', resourceId: '_test-sub-analytics' },
    };

    const resolved = analytics.resolvePaymentEvent('subscription', 'plan-changed', 'customer.subscription.updated', renewedSubscription(), {}, null, before);

    assert.ok(resolved, 'a plan change should resolve to a trackable event');
    assert.strictEqual(resolved.event, 'subscription_plan_change');
    assert.strictEqual(valueSent(resolved), 9.99, 'the value is the plan they moved TO');
    assert.strictEqual(resolved.isRecurring, false, 'no money moves at the switch itself');

    const params = analytics.buildParams({ resolved, currency: 'USD', provider: 'stripe' });

    assert.strictEqual(params.items[0].item_id, 'premium', 'items[] is the new plan');
    assert.strictEqual(params.previous_item_id, 'starter', 'and the from-plan rides beside it');
    assert.strictEqual(params.previous_item_name, 'Starter');
    assert.strictEqual(params.previous_value, 4.99, 'so the direction of the switch is readable without a second event');
  });

  test('only-a-plan-change-carries-a-previous-plan', async () => {
    const params = analytics.buildParams({ resolved: resolveRenewal('invoice.payment_succeeded'), currency: 'USD', provider: 'stripe' });

    assert.strictEqual('previous_item_id' in params, false, 'a renewal has no plan it came from');
  });

  // The conversion charge arrives exactly like a renewal (no transition, a
  // payment event), so only the trial evidence keeps the funnel's most
  // valuable step from resolving as subscription_renew.
  test('the-first-charge-after-a-trial-is-a-conversion-not-a-renewal', async () => {
    const resolved = analytics.resolvePaymentEvent(
      'subscription', null, 'invoice.payment_succeeded', subscriptionAfterTrial(), {}, null, subscriptionInTrial()
    );

    assert.ok(resolved, 'a converting trial should resolve to a trackable event');
    assert.notStrictEqual(resolved.event, 'subscription_renew', 'a conversion is not a routine renewal');
    assert.strictEqual(resolved.event, 'trial_convert');
    assert.strictEqual(resolved.reason, 'trial-converted');
    assert.strictEqual(valueSent(resolved), 9.99, 'the first real charge is what they actually paid');
    assert.strictEqual(resolved.isRecurring, false, 'the FIRST payment is not recurring revenue');
  });

  // Stripe can deliver `customer.subscription.updated` (trial over, term pushed
  // out) an hour BEFORE `invoice.payment_succeeded`, so the stored doc has left
  // the trial by charge time. The two webhooks race in real time: arrival order
  // is never the signal.
  test('a-conversion-is-a-conversion-whichever-webhook-lands-first', async () => {
    // The prior state the racing `customer.subscription.updated` left behind: out
    // of the trial already, on the very term this charge is paying for.
    const resolved = analytics.resolvePaymentEvent(
      'subscription', null, 'invoice.payment_succeeded', subscriptionAfterTrial(), {}, null, subscriptionAfterTrial()
    );

    assert.ok(resolved, 'the conversion charge should still resolve to a trackable event');
    assert.strictEqual(resolved.event, 'trial_convert', 'a claimed trial with no recorded outcome has not had its first paid charge yet');
    assert.strictEqual(resolved.isRecurring, false, 'the FIRST payment is not recurring revenue, whatever order it arrived in');
  });

  test('the-renewal-behind-a-conversion-is-a-renewal-again', async () => {
    // Month two: same trial.claimed, same payment event, same term on both
    // sides: the racing conversion above is INDISTINGUISHABLE from this on
    // dates alone, which is why the stored outcome is what tells them apart.
    // The payload never carries the stamp; only the doc it arrives at does.
    const resolved = analytics.resolvePaymentEvent(
      'subscription', null, 'invoice.payment_succeeded', subscriptionAfterTrial(), {}, null, subscriptionConverted()
    );

    assert.strictEqual(resolved.event, 'subscription_renew', 'every charge after the conversion is an ordinary renewal');
    assert.strictEqual(resolved.isRecurring, true);
  });

  // The resolver decides the label and the pipeline decides the WRITE that makes
  // the next charge a renewal, so both read one predicate rather than keeping a
  // copy each, the same arrangement `isInsideTrial` has with the
  // trial-lapse sweep.
  test('the-conversion-the-pipeline-stamps-is-the-conversion-the-resolver-books', async () => {
    const charge = { transitionName: null, eventType: 'invoice.payment_succeeded' };

    assert.strictEqual(analytics.isTrialConversion({ ...charge, unified: subscriptionAfterTrial(), before: subscriptionAfterTrial() }), true, 'the charge that converts is the one the pipeline stamps trial.outcome on');
    assert.strictEqual(analytics.isTrialConversion({ ...charge, unified: subscriptionAfterTrial(), before: subscriptionConverted() }), false, 'and it is stamped once: a second paid charge converts nothing');
    assert.strictEqual(analytics.isTrialConversion({ ...charge, unified: subscriptionInTrial(), before: subscriptionInTrial() }), false, 'nor does the $0 invoice a trial STARTS with');
    assert.strictEqual(analytics.isTrialConversion({ ...charge, unified: renewedSubscription(), before: renewedSubscription() }), false, 'nor a renewal on a subscription that never claimed a trial at all');
  });

  // A trial ending unpaid routes through payment-failed, and fires an event
  // there, not just an email.
  test('a-trial-that-ends-unpaid-is-a-lapse', async () => {
    const suspended = { ...subscriptionInTrial(), status: 'suspended' };

    const resolved = analytics.resolvePaymentEvent(
      'subscription', 'payment-failed', 'invoice.payment_failed', suspended, {}, null, subscriptionInTrial()
    );

    assert.ok(resolved, 'the funnel\'s failure mode should resolve to a trackable event');
    assert.strictEqual(resolved.event, 'trial_lapse');
    assert.strictEqual(valueSent(resolved), 9.99, 'the value is the subscription that never started paying');
    assert.strictEqual(resolved.isRecurring, false, 'nothing was ever charged');
  });

  // The trial START invoice is $0 with no transition, so it reaches the
  // conversion branch, then the renewal one, which reads the PLAN price.
  // Before and after are both inside the trial: nothing converted, renewed or
  // was charged, so the only honest answer is no event at all.
  test('the-zero-dollar-trial-invoice-books-nothing', async () => {
    const resolved = analytics.resolvePaymentEvent(
      'subscription', null, 'invoice.payment_succeeded', subscriptionInTrial(), {}, null, subscriptionInTrial()
    );

    assert.notStrictEqual(resolved?.event, 'trial_convert', 'the trial has not converted: the customer is still inside it');
    assert.strictEqual(resolved, null, 'and a $0 invoice inside a trial is not recurring revenue either');
  });

  test('a-chargebee-zero-dollar-trial-invoice-books-nothing-either', async () => {
    const resolved = analytics.resolvePaymentEvent(
      'subscription', null, 'invoice.payment_succeeded', chargebeeSubscriptionInTrial(), {}, null, chargebeeSubscriptionInTrial()
    );

    assert.strictEqual(resolved, null, 'the no-term shape is inside the trial on both sides too');
  });

  // Chargebee names no current_term_end while a trial runs, so a term-end
  // comparison cannot see a Chargebee trial at all: the conversion would
  // fall straight through to the renewal branch.
  test('a-chargebee-conversion-is-a-conversion-too', async () => {
    const resolved = analytics.resolvePaymentEvent(
      'subscription', null, 'invoice.payment_succeeded', subscriptionAfterTrial(), {}, null, chargebeeSubscriptionInTrial()
    );

    assert.ok(resolved, 'a converting Chargebee trial should resolve to a trackable event');
    assert.strictEqual(resolved.event, 'trial_convert', 'an epoch expiry is the ABSENCE of a term, not a term that ended in 1970');
    assert.strictEqual(resolved.isRecurring, false);
  });

  test('a-chargebee-trial-that-ends-unpaid-is-a-lapse-too', async () => {
    const suspended = { ...chargebeeSubscriptionInTrial(), status: 'suspended' };

    const resolved = analytics.resolvePaymentEvent(
      'subscription', 'payment-failed', 'invoice.payment_failed', suspended, {}, null, chargebeeSubscriptionInTrial()
    );

    assert.ok(resolved, 'a lapsing Chargebee trial should resolve to a trackable event');
    assert.strictEqual(resolved.event, 'trial_lapse');
  });

  // Seeing a Chargebee trial must not read a DEGRADED payload as one: the
  // stale fallback hands over a body with no term at all, and for a paid
  // subscriber that is a hole in the payload, not a trial. A renewal there must
  // still book, or real revenue goes silently under-reported.
  test('a-renewal-on-a-degraded-payload-still-books-its-revenue', async () => {
    const resolved = analytics.resolvePaymentEvent(
      'subscription', null, 'subscription_renewed', degradedPaidSubscription(), {}, null, subscriptionConverted()
    );

    assert.ok(resolved, 'a renewal must never go unreported because its payload arrived thin');
    assert.strictEqual(resolved.event, 'subscription_renew');
    assert.strictEqual(valueSent(resolved), 9.99, 'the money moved whatever the payload could say about the term');
    assert.strictEqual(resolved.isRecurring, true);

    // The bound needs one healthy delivery behind it. Two degraded deliveries in
    // a row leave no term on either side, and that renewal still books nothing,
    // narrower than the hole it closes, and it fails toward silence.
    assert.strictEqual(analytics.resolvePaymentEvent('subscription', null, 'subscription_renewed', degradedPaidSubscription(), {}, null, degradedPaidSubscription()), null, 'nothing on either side names a term, so nothing can prove this was not a trial');
  });

  test('a-dunning-failure-months-after-a-trial-is-not-a-lapse', async () => {
    // The same active → suspended shape and the same trial.claimed. Only the
    // term tells them apart: this subscriber has been paying for months.
    const suspended = { ...subscriptionAfterTrial(), status: 'suspended' };

    const resolved = analytics.resolvePaymentEvent(
      'subscription', 'payment-failed', 'invoice.payment_failed', suspended, {}, null, subscriptionAfterTrial()
    );

    assert.strictEqual(resolved, null, 'a routine payment failure is not the trial\'s outcome');
  });

  // A `purchase` is the ONE payment event with a browser twin, and the
  // confirmation page can only ever compute `purchase.<orderId>`: the
  // webhook's event id never reaches a browser. Two ids for one purchase is
  // the double count dedupe exists to prevent.
  test('a-purchase-keys-its-dedupe-id-on-the-order-the-browser-also-knows', async () => {
    const order = { id: '_test-order', metadata: { updatedBy: { event: { id: 'evt_checkout' } } } };

    const firstPurchase = analytics.resolvePaymentEvent('subscription', 'new-subscription', 'invoice.payment_succeeded', renewedSubscription(), {});
    assert.strictEqual(analytics.resolveEventId(firstPurchase, order), 'purchase._test-order', 'the id the confirmation page will send');

    const oneTime = analytics.resolvePaymentEvent('one-time', 'purchase-completed', 'checkout.session.completed', completedPurchase(), {});
    assert.strictEqual(analytics.resolveEventId(oneTime, order), 'purchase._test-order', 'a one-time purchase is the same event to the platforms');

    // A win-back is a second purchase on the same order, but it lands weeks or
    // months later, far outside Meta's and TikTok's ~48h dedupe windows.
    const winback = analytics.resolvePaymentEvent('subscription', 'subscription-winback', 'invoice.payment_succeeded', renewedSubscription(), {});
    assert.strictEqual(analytics.resolveEventId(winback, order), 'purchase._test-order');
  });

  // Everything without a browser twin keys on the webhook delivery instead:
  // a subscription renews against the same order id month after month, so an
  // order-keyed id would have the platforms discard every renewal but the first.
  test('every-other-payment-event-keys-its-dedupe-id-per-webhook-delivery', async () => {
    const resolved = resolveRenewal('invoice.payment_succeeded');
    const order = { id: '_test-order', metadata: { updatedBy: { event: { id: 'evt_september' } } } };

    assert.strictEqual(analytics.resolveEventId(resolved, order), 'subscription_renew.evt_september');
    assert.strictEqual(analytics.resolveEventId(resolved, { id: '_test-order' }), 'subscription_renew._test-order', 'An order with no webhook stamp still gets an id');

    // October's renewal must not collide with September's.
    assert.notStrictEqual(analytics.resolveEventId(resolved, { id: '_test-order', metadata: { updatedBy: { event: { id: 'evt_october' } } } }), analytics.resolveEventId(resolved, order), 'Two renewals on one order are two conversions');

    const refund = analytics.resolvePaymentEvent('subscription', 'payment-refunded', 'charge.refunded', renewedSubscription(), {}, { unitAmount: 999, currency: 'USD' });
    assert.strictEqual(analytics.resolveEventId(refund, order), 'refund.evt_september', 'a refund has no browser twin either');

    // A trial is the one exception: its outcome keys on the SUBSCRIPTION, since
    // two paths can see it (this webhook, and the trial-lapse sweep when no
    // webhook comes, as PayPal fires no trial-end event). One outcome is never
    // two conversions, so both paths compute the same id.
    const converted = analytics.resolvePaymentEvent('subscription', null, 'invoice.payment_succeeded', subscriptionAfterTrial(), {}, null, subscriptionInTrial());
    assert.strictEqual(analytics.resolveEventId(converted, order), 'trial_convert._test-sub-analytics');
    assert.strictEqual(analytics.resolveEventId(converted, { id: '_other-order', metadata: { updatedBy: { event: { id: 'evt_october' } } } }), 'trial_convert._test-sub-analytics', 'a redelivery on another order id is still the same one conversion');
  });

  // GA4 deduplicates `purchase` on `transaction_id`
  // (https://support.google.com/analytics/answer/12313109), so the never-changing
  // SUBSCRIPTION id would count a subscription's first charge and drop every renewal.
  test('two-renewals-of-one-subscription-are-two-transaction-ids', async () => {
    const resolved = resolveRenewal('invoice.payment_succeeded');

    const september = analytics.buildParams({
      resolved, currency: 'USD', provider: 'stripe',
      order: { id: '_test-order', metadata: { updatedBy: { event: { id: 'evt_september' } } } },
      chargeId: 'in_september',
    });
    const october = analytics.buildParams({
      resolved, currency: 'USD', provider: 'stripe',
      order: { id: '_test-order', metadata: { updatedBy: { event: { id: 'evt_october' } } } },
      chargeId: 'in_october',
    });

    assert.strictEqual(september.transaction_id, 'in_september', 'the invoice IS the charge');
    assert.strictEqual(october.transaction_id, 'in_october');
    assert.notStrictEqual(september.transaction_id, october.transaction_id, 'two charges are two transactions to GA4');
    assert.notStrictEqual(september.transaction_id, '_test-sub-analytics', 'and neither is the subscription id');
    assert.strictEqual(september.items[0].item_category, 'subscription', 'a renewal is a subscription product');
  });

  // The one id both halves can compute. The confirmation page holds the order
  // id and nothing else, and GA4 collapses the two halves on it.
  test('a-first-purchase-and-a-trial-start-name-the-order-the-browser-also-holds', async () => {
    const order = { id: '_test-order', metadata: { updatedBy: { event: { id: 'evt_checkout' } } } };

    const firstPurchase = analytics.resolvePaymentEvent('subscription', 'new-subscription', 'customer.subscription.created', renewedSubscription(), {});
    const firstPurchaseParams = analytics.buildParams({ resolved: firstPurchase, currency: 'USD', provider: 'stripe', order, chargeId: null });
    assert.strictEqual(firstPurchaseParams.transaction_id, '_test-order');
    assert.strictEqual(firstPurchaseParams.items[0].item_category, 'subscription', 'a first charge is not recurring, but the product is still a subscription');

    const trialStart = analytics.resolvePaymentEvent('subscription', 'new-subscription', 'customer.subscription.created', subscriptionInTrial(), {});
    assert.strictEqual(trialStart.event, 'trial_start');
    assert.strictEqual(analytics.buildParams({ resolved: trialStart, currency: 'USD', provider: 'stripe', order, chargeId: null }).transaction_id, '_test-order', 'the trial checkout the browser half is about');

    // A one-time buy has exactly one charge, and the order names it.
    const oneTime = analytics.resolvePaymentEvent('one-time', 'purchase-completed', 'checkout.session.completed', completedPurchase(), {});
    const oneTimeParams = analytics.buildParams({ resolved: oneTime, currency: 'USD', provider: 'stripe', order, chargeId: null });
    assert.strictEqual(oneTimeParams.transaction_id, '_test-order');
    assert.strictEqual(oneTimeParams.items[0].item_category, 'one-time', 'a one-time buy is a one-time product');
  });

  test('a-refund-names-the-charge-it-reverses-and-a-charge-event-never-falls-back-to-the-order', async () => {
    const order = { id: '_test-order', metadata: { updatedBy: { event: { id: 'evt_september' } } } };

    const refund = analytics.resolvePaymentEvent('subscription', 'payment-refunded', 'charge.refunded', renewedSubscription(), {}, { unitAmount: 999, currency: 'USD' });

    assert.strictEqual(analytics.buildParams({ resolved: refund, currency: 'USD', provider: 'stripe', order, chargeId: 'in_september' }).transaction_id, 'in_september', 'GA4 nets a refund against the transaction id of the charge it reverses');

    // No charge id in the payload: the WEBHOOK delivery, never the order,
    // which would collapse every renewal into one.
    assert.strictEqual(analytics.buildParams({ resolved: resolveRenewal('invoice.payment_succeeded'), currency: 'USD', provider: 'stripe', order, chargeId: null }).transaction_id, 'evt_september');
  });

  // A one-time order has exactly ONE charge, and no provider names it on the
  // refund: every one-time refund branch hands the pipeline a null chargeId.
  // So the refund names the ORDER, which is the id the purchase it reverses
  // was reported under, and GA4 nets the two.
  test('a-one-time-refund-nets-against-the-purchase-it-reverses', async () => {
    const order = { id: '_test-order', metadata: { updatedBy: { event: { id: 'evt_refund' } } } };

    const purchase = analytics.resolvePaymentEvent('one-time', 'purchase-completed', 'checkout.session.completed', completedPurchase(), {});
    const refund = analytics.resolvePaymentEvent(
      'one-time', 'purchase-refunded', 'charge.refunded', completedPurchase(), {},
      { unitAmount: 9900, currency: 'USD', reason: null }
    );

    const purchaseId = analytics.buildParams({ resolved: purchase, currency: 'USD', provider: 'stripe', order, chargeId: null }).transaction_id;
    const refundId = analytics.buildParams({ resolved: refund, currency: 'USD', provider: 'stripe', order, chargeId: null }).transaction_id;

    assert.strictEqual(purchaseId, '_test-order');
    assert.strictEqual(refundId, purchaseId, 'GA4 nets a one-time refund only if it names the same transaction');
    assert.notStrictEqual(refundId, 'evt_refund', 'the refund webhook delivery would net against nothing');

    // A SUBSCRIPTION refund keeps the charge id: its renewals are separate
    // charges, so the order id would net October's reversal against the
    // first purchase.
    const renewalRefund = analytics.resolvePaymentEvent(
      'subscription', 'payment-refunded', 'charge.refunded', renewedSubscription(), {},
      { unitAmount: 999, currency: 'USD', reason: null }
    );

    assert.strictEqual(analytics.buildParams({ resolved: renewalRefund, currency: 'USD', provider: 'stripe', order, chargeId: 'in_october' }).transaction_id, 'in_october');
  });

  // The outcomes that are NOT charges keep naming their subject: each is a
  // GA4 custom event with no dedupe of its own.
  test('the-events-that-are-not-charges-still-name-the-subscription', async () => {
    const order = { id: '_test-order', metadata: { updatedBy: { event: { id: 'evt_cancel' } } } };
    const cancelled = { ...renewedSubscription(), status: 'cancelled' };

    const resolved = analytics.resolvePaymentEvent('subscription', 'subscription-cancelled', 'customer.subscription.deleted', cancelled, {}, null, renewedSubscription());

    assert.strictEqual(resolved.event, 'subscription_cancel');
    assert.strictEqual(analytics.buildParams({ resolved, currency: 'USD', provider: 'stripe', order, chargeId: null }).transaction_id, '_test-sub-analytics');
  });

  // Every provider has to hand the pipeline an id for the charge, or the
  // renewal branch above has nothing to key on.
  test('every-provider-exposes-its-own-per-charge-id-on-the-parsed-event', async () => {
    const stripe = stripeProvider.parseWebhook({
      body: {
        id: 'evt_stripe',
        type: 'invoice.payment_succeeded',
        data: { object: { id: 'in_september', billing_reason: 'subscription_cycle', parent: { subscription_details: { subscription: 'sub_1', metadata: { uid: 'u1' } } } } },
      },
    });

    assert.strictEqual(stripe.resourceId, 'sub_1', 'the resource is still the subscription to fetch');
    assert.strictEqual(stripe.chargeId, 'in_september', 'and the invoice is the charge');

    const paypal = paypalProvider.parseWebhook({
      body: {
        id: 'WH-paypal',
        event_type: 'PAYMENT.SALE.COMPLETED',
        resource: { id: 'SALE-september', billing_agreement_id: 'I-1', custom_id: 'uid:u1' },
      },
    });

    assert.strictEqual(paypal.resourceId, 'I-1', 'the billing agreement is the subscription');
    assert.strictEqual(paypal.chargeId, 'SALE-september', 'and the sale is the charge');

    const chargebee = chargebeeProvider.parseWebhook({
      body: {
        id: 'ev_chargebee',
        event_type: 'subscription_renewed',
        content: { subscription: { id: 'cb_sub_1' }, invoice: { id: 'inv_september' } },
      },
    });

    assert.strictEqual(chargebee.resourceId, 'cb_sub_1');
    assert.strictEqual(chargebee.chargeId, 'inv_september', 'Chargebee names the renewal invoice');

    // ONLY the renewal's. A `subscription_created` payload carries the
    // checkout's first invoice (test/fixtures/chargebee/webhook-subscription-created.json),
    // and that charge is the ORDER's: the id the browser half sends too.
    const chargebeeCreated = chargebeeProvider.parseWebhook({
      body: {
        id: 'ev_created',
        event_type: 'subscription_created',
        content: { subscription: { id: 'cb_sub_1' }, invoice: { id: 'inv_first' } },
      },
    });

    assert.strictEqual(chargebeeCreated.chargeId, null, 'a first charge is the order\'s, never the invoice\'s');

    // The test provider IS Stripe's parser, so it carries the same id.
    assert.strictEqual(testProvider.parseWebhook({
      body: {
        id: 'evt_test',
        type: 'invoice.payment_succeeded',
        data: { object: { id: 'in_test', billing_reason: 'subscription_cycle', parent: { subscription_details: { subscription: 'sub_1' } } } },
      },
    }).chargeId, 'in_test');

    // A subscription's lifecycle events name no charge at all: the first
    // purchase is the order's, and that is the branch that must not guess.
    assert.strictEqual(stripeProvider.parseWebhook({
      body: { id: 'evt_created', type: 'customer.subscription.created', data: { object: { id: 'sub_1', metadata: { uid: 'u1' } } } },
    }).chargeId, null);
  });

  // A subscription's purchase is reported when it starts, so its first paid charge
  // arrives as a payment of its own. Only the provider can say it was the first
  // (`firstCharge`, from each library's isFirstCharge), and then it is no renewal.
  test('a-first-invoice-that-arrives-after-its-purchase-reports-nothing-more', async () => {
    const order = { id: '_test-order', metadata: { updatedBy: { event: { id: 'evt_first_invoice' } } } };

    const resolved = analytics.resolvePaymentEvent('subscription', null, 'invoice.payment_succeeded', renewedSubscription(), order, null, renewedSubscription(), true);

    assert.strictEqual(resolved, null, 'the purchase already counted this sale');
  });

  test('a-paypal-first-sale-that-arrives-after-its-purchase-reports-nothing-more', async () => {
    const order = { id: '_test-order', metadata: { updatedBy: { event: { id: 'WH-first-sale' } } } };

    const resolved = analytics.resolvePaymentEvent('subscription', null, 'PAYMENT.SALE.COMPLETED', renewedSubscription(), order, null, renewedSubscription(), true);

    assert.strictEqual(resolved, null, 'PayPal\'s first sale is the same purchase');
  });

  test('a-first-invoice-that-starts-the-subscription-is-one-purchase-under-the-order-id', async () => {
    const order = { id: '_test-order', metadata: { updatedBy: { event: { id: 'evt_first_invoice' } } } };

    const resolved = analytics.resolvePaymentEvent('subscription', 'new-subscription', 'invoice.payment_succeeded', renewedSubscription(), order);

    assert.strictEqual(resolved.event, 'purchase', 'the event that starts the subscription is its purchase');
    assert.strictEqual(analytics.buildParams({ resolved, currency: 'USD', provider: 'stripe', order, chargeId: 'in_first' }).transaction_id, '_test-order', 'under the id the thank-you page also sends');
  });

  test('the-next-month-is-one-renewal-under-its-own-charge-id', async () => {
    const order = { id: '_test-order', metadata: { updatedBy: { event: { id: 'evt_october' } } } };

    const resolved = analytics.resolvePaymentEvent('subscription', null, 'invoice.payment_succeeded', renewedSubscription(), order, null, renewedSubscription(), false);

    assert.strictEqual(resolved.event, 'subscription_renew', 'a charge the provider says was not the first is a renewal');
    assert.strictEqual(analytics.buildParams({ resolved, currency: 'USD', provider: 'stripe', order, chargeId: 'in_october', firstCharge: false }).transaction_id, 'in_october', 'under its own charge');
  });

  test('a-returning-subscribers-first-payment-is-one-purchase-and-no-renewal', async () => {
    const order = { id: '_test-order', metadata: { updatedBy: { event: { id: 'evt_winback' } } } };

    const purchase = analytics.resolvePaymentEvent('subscription', 'subscription-winback', 'customer.subscription.created', renewedSubscription(), order);
    const firstInvoice = analytics.resolvePaymentEvent('subscription', null, 'invoice.payment_succeeded', renewedSubscription(), order, null, renewedSubscription(), true);

    assert.strictEqual(purchase.event, 'purchase', 'the new subscription is a purchase');
    assert.strictEqual(firstInvoice, null, 'and its first invoice is not a renewal on top of it');
  });

  test('the-refund-of-a-first-charge-nets-against-its-purchase', async () => {
    const order = { id: '_test-order', metadata: { updatedBy: { event: { id: 'evt_refund' } } } };

    const purchase = analytics.resolvePaymentEvent('subscription', 'new-subscription', 'customer.subscription.created', renewedSubscription(), order);
    const refund = analytics.resolvePaymentEvent('subscription', 'payment-refunded', 'charge.refunded', renewedSubscription(), order, { unitAmount: 999, currency: 'USD', reason: null }, renewedSubscription(), true);

    const purchaseId = analytics.buildParams({ resolved: purchase, currency: 'USD', provider: 'stripe', order, chargeId: null }).transaction_id;
    const refundId = analytics.buildParams({ resolved: refund, currency: 'USD', provider: 'stripe', order, chargeId: 'in_first', firstCharge: true }).transaction_id;

    assert.strictEqual(refundId, '_test-order', 'the refund of the first charge names the order');
    assert.strictEqual(refundId, purchaseId, 'the id its purchase went out under, so GA4 takes the credit back');
  });

  test('the-refund-of-a-later-charge-names-that-charge', async () => {
    const order = { id: '_test-order', metadata: { updatedBy: { event: { id: 'evt_refund' } } } };
    const refund = analytics.resolvePaymentEvent('subscription', 'payment-refunded', 'charge.refunded', renewedSubscription(), order, { unitAmount: 999, currency: 'USD', reason: null }, renewedSubscription(), false);

    assert.strictEqual(analytics.buildParams({ resolved: refund, currency: 'USD', provider: 'stripe', order, chargeId: 'in_october', firstCharge: false }).transaction_id, 'in_october', 'a renewal\'s refund nets against that renewal');
  });

  // Different event names never deduplicate, so a TRIAL checkout must not be a
  // browser `purchase` beside the server's `trial_start`: a $0 trial would
  // carry the plan's price. Both halves say trial_start, keyed on the order,
  // the only id a browser can compute.
  test('a-trial-start-keys-its-dedupe-id-on-the-order-like-its-browser-twin', async () => {
    const order = { id: '_test-order', metadata: { updatedBy: { event: { id: 'evt_checkout' } } } };

    const trialStart = analytics.resolvePaymentEvent('subscription', 'new-subscription', 'customer.subscription.created', subscriptionInTrial(), {});

    assert.strictEqual(trialStart.event, 'trial_start');
    assert.strictEqual(analytics.resolveEventId(trialStart, order), 'trial_start._test-order', 'the id the confirmation page will send');
    assert.notStrictEqual(analytics.resolveEventId(trialStart, order), 'trial_start.evt_checkout', 'the webhook delivery is not derivable in a browser, so it can never key a two-sided event');
  });
});

// trackPayment is what the pipeline hands `firstCharge` to, and a testing run never
// calls it, so it runs here on a production instance. GA4 is the one platform that
// sends: its hit, the instance's one handle on Google, is recorded instead of sent.
describe('trackPayment reports by the provider\'s firstCharge answer', () => {
  const ORDER = { id: '_test-track-order', metadata: { updatedBy: { event: { id: 'evt_track' } } } };

  /** Track one payment on a production instance of a brand that sells in `sellsIn`, answering the GA4 hits it sent */
  function track({ sellsIn = 'USD', ...fields }) {
    // No Meta or TikTok pixel is configured, so neither ad platform is reached
    const omega = ownOmega({ config: { analytics: {}, payment: { currency: sellsIn } }, env: { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined } });
    const { ctx } = ownContext(omega);
    const hits = [];

    // fetch is every other platform's wire: any request is refused, so nothing leaves the machine
    const realFetch = globalThis.fetch;

    ctx.analytics.forUser = () => ({ event: (name, payload) => hits.push({ name, payload }) });
    globalThis.fetch = async (url) => {
      throw new Error(`the case reached ${url}`);
    };

    try {
      analytics.trackPayment({
        category: 'subscription',
        unified: renewedSubscription(),
        order: ORDER,
        userDoc: { auth: { uid: '_test-track-uid' } },
        before: renewedSubscription(),
        uid: '_test-track-uid',
        provider: 'stripe',
        ctx,
        ...fields,
      });
    } finally {
      globalThis.fetch = realFetch;
    }

    return hits;
  }

  test('a first charge the provider named is not reported, and a later one is a renewal under its charge id', () => {
    const payment = { transitionName: null, eventType: 'invoice.payment_succeeded', chargeId: 'in_track_charge' };

    assert.deepStrictEqual(track({ ...payment, firstCharge: true }), [], 'the purchase already counted the first charge');

    const renewal = track({ ...payment, firstCharge: false });

    assert.strictEqual(renewal.length, 1, 'a charge after the first is reported once');
    assert.strictEqual(renewal[0].payload.transaction_id, 'in_track_charge', 'under its own charge');
  });

  test('the refund of a first charge is reported under the order id, of a later charge under that charge', () => {
    const refund = { transitionName: 'payment-refunded', eventType: 'charge.refunded', chargeId: 'in_track_charge', refundDetails: { unitAmount: 999, currency: 'USD', reason: null } };

    assert.deepStrictEqual(track({ ...refund, firstCharge: true }).map((hit) => hit.payload.transaction_id), [ORDER.id], 'the id its purchase went out under');
    assert.deepStrictEqual(track({ ...refund, firstCharge: false }).map((hit) => hit.payload.transaction_id), ['in_track_charge'], 'a renewal\'s refund nets against that renewal');
  });

  /** What a hit says of the money: its event, its value, its item's price and the currency of both */
  const moneyOf = ({ name, payload }) => [name, payload.value, payload.items[0].price, payload.currency];

  test('a purchase is reported in dollars and cents, in its value and in its item', () => {
    const hits = track({ transitionName: 'new-subscription', eventType: 'customer.subscription.created', before: null });

    assert.deepStrictEqual(hits.map(moneyOf), [['purchase', 9.99, 9.99, 'USD']]);
  });

  // What a person pays, and what an ad service is told of it: a yen has no cents
  for (const { unitAmount, currency, value } of [{ unitAmount: 799, currency: 'USD', value: 7.99 }, { unitAmount: 1000, currency: 'JPY', value: 1000 }]) {
    test(`a brand that sells in euros reports a plan billed in ${currency} in ${currency}, its renewal and its refund`, () => {
      const unified = renewedSubscription();
      Object.assign(unified.payment, { unitAmount, currency });
      const paid = { sellsIn: 'EUR', unified, before: unified, chargeId: 'in_track_charge', firstCharge: false };

      const renewal = track({ ...paid, transitionName: null, eventType: 'invoice.payment_succeeded' });
      const refund = track({ ...paid, transitionName: 'payment-refunded', eventType: 'charge.refunded', refundDetails: { unitAmount, currency, reason: null } });

      // GA4 has no event of its own for a renewal: it is a `purchase` there
      assert.deepStrictEqual([...renewal, ...refund].map(moneyOf), [['purchase', value, value, currency], ['refund', value, value, currency]]);
    });
  }
});

// The pipeline asks the provider only when the answer can change the report, and an
// answer it cannot get never holds up the payment. The real trigger runs over a
// Firestore of the case's own (_webhook-harness.js); Stripe's answers are the stand-in.
describe('The pipeline asks whether a payment was the subscription\'s first', () => {
  const UID = '_test-first-charge-pipeline-uid';
  const ORDER_ID = '5480-5480-5480';
  const SUBSCRIPTION_ID = 'sub_test_first_charge_pipeline';
  const INVOICE_ID = 'in_test_first_charge_pipeline';
  const EVENT_ID = '_test-first-charge-pipeline-evt';

  /** The paid invoice as its event carries it: it names its subscription */
  function paidInvoice() {
    return {
      id: INVOICE_ID,
      object: 'invoice',
      status: 'paid',
      billing_reason: 'subscription_cycle',
      amount_paid: 499,
      currency: 'usd',
      parent: { type: 'subscription_details', subscription_details: { subscription: SUBSCRIPTION_ID, metadata: { uid: UID, orderId: ORDER_ID } } },
    };
  }

  /** Deliver the paid invoice, Stripe holding `subscription` and answering from `options` */
  function deliver({ subscription, stored, unreachable = [] }) {
    const stripe = stripeAccount({ subscriptions: [subscription], invoices: [{ ...paidInvoice(), payments: [] }], unreachable });

    return withStripe(stripe, async () => ({
      stripe,
      ...await runTrigger({
        uid: UID,
        orderId: ORDER_ID,
        resourceId: SUBSCRIPTION_ID,
        eventId: EVENT_ID,
        eventType: 'invoice.payment_succeeded',
        resourceType: 'subscription',
        category: 'subscription',
        chargeId: INVOICE_ID,
        provider: 'stripe',
        payload: paidInvoice(),
        seed: subscriberDocs({ uid: UID, orderId: ORDER_ID, resourceId: SUBSCRIPTION_ID, subscription: stored }),
      }),
    }));
  }

  test('a subscription that began with a trial converts as today, and the provider is not asked', async () => {
    const nowUNIX = Math.floor(Date.now() / 1000);
    const subscription = { ...subscriptionPayload({ uid: UID, orderId: ORDER_ID, resourceId: SUBSCRIPTION_ID }), trial_start: nowUNIX - 14 * 86400, trial_end: nowUNIX - 60 };
    const inTrial = { ...paidSubscription({ resourceId: SUBSCRIPTION_ID, orderId: ORDER_ID }), trial: { claimed: true, expires: { timestampUNIX: nowUNIX - 60 } }, expires: { timestampUNIX: nowUNIX - 60 } };

    const { stripe, store } = await deliver({ subscription, stored: inTrial });

    assert.strictEqual(store.get(`payments-webhooks/${EVENT_ID}`).status, 'completed', 'the conversion is processed');
    assert.deepStrictEqual(stripe.called('invoices.retrieve'), [], 'a trial\'s first real charge is its conversion, so nothing is asked');
  });

  test('a provider that cannot answer leaves the payment processed, with one warning naming the charge', async () => {
    const { store, calls } = await deliver({
      subscription: subscriptionPayload({ uid: UID, orderId: ORDER_ID, resourceId: SUBSCRIPTION_ID }),
      stored: paidSubscription({ resourceId: SUBSCRIPTION_ID, orderId: ORDER_ID }),
      unreachable: ['invoices.retrieve', 'invoices.list', 'invoicePayments.list'],
    });

    assert.strictEqual(store.get(`payments-webhooks/${EVENT_ID}`).status, 'completed', 'reporting never holds up a payment');
    assert.strictEqual(store.get(`payments-orders/${ORDER_ID}`).metadata?.updatedBy?.event?.id, EVENT_ID, 'which is written as today');

    const warnings = calls.filter((call) => call.level === 'warn' && call.line.includes(INVOICE_ID));

    assert.strictEqual(warnings.length, 1, `one warning names ${INVOICE_ID}, got: ${warnings.map((call) => call.line).join(' | ')}`);
  });
});
