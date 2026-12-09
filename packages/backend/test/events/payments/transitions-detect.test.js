/**
 * Test: payment transition detection
 * Unit tests for detectSubscriptionTransition() — a pure function over the
 * before/after unified subscription plus the webhook's event type.
 *
 * Covers the two things the event type alone decides:
 *   1. Refund detection, which must know EVERY provider's refund event string
 *      (the strings are pinned against each provider's own webhook parser here,
 *      so a parser that renames one fails this test instead of silently dropping
 *      the customer's refund email)
 *   2. Refund idempotency — a webhook doc that already completed once must not
 *      dispatch payment-refunded (and its email) a second time
 *   3. The one-time side of the same question — detectOneTimeTransition() reads
 *      the event type alone, so EVERY one-time transition needs that same
 *      idempotency guard, not just the refund
 *
 * And the state rules, where ORDER inside the array is the behavior: each rule
 * added here is proved to fire AND proved not to shadow the rule it sits in
 * front of ([#212](https://github.com/Omega-JS-Stack/omega/issues/212)).
 */
const fs = require('fs');
const path = require('path');
const transitions = require('../../../dist/omega/events/firestore/payments-webhooks/transitions/index.js');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const stripeProvider = require('../../../dist/omega/routes/payments/webhook/providers/stripe.js');
const paypalProvider = require('../../../dist/omega/routes/payments/webhook/providers/paypal.js');
const chargebeeProvider = require('../../../dist/omega/routes/payments/webhook/providers/chargebee.js');
const coinbaseProvider = require('../../../dist/omega/routes/payments/webhook/providers/coinbase.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

// Every transition name the detector can return, and the category whose folder
// holds its handler file
const HANDLED_TRANSITIONS = [
  ['subscription', 'new-subscription'],
  ['subscription', 'subscription-winback'],
  ['subscription', 'checkout-declined'],
  ['subscription', 'payment-failed'],
  ['subscription', 'payment-recovered'],
  ['subscription', 'cancellation-requested'],
  ['subscription', 'cancellation-removed'],
  ['subscription', 'subscription-cancelled'],
  ['subscription', 'plan-changed'],
  ['subscription', 'payment-refunded'],
  ['one-time', 'purchase-completed'],
  ['one-time', 'purchase-failed'],
  ['one-time', 'purchase-refunded'],
];

// A paid, active unified subscription — the shape a refund webhook arrives against
function paidSubscription() {
  return {
    product: { id: 'premium', name: 'Premium' },
    status: 'active',
    cancellation: { pending: false },
    payment: { frequency: 'monthly', price: 9.99 },
  };
}

// A user doc's birth state: active on basic, never subscribed to anything
function basicSubscription() {
  return {
    product: { id: 'basic', name: 'Basic' },
    status: 'active',
    cancellation: { pending: false },
    payment: {},
  };
}

// A fully cancelled paid subscriber — the state a win-back starts from
function cancelledSubscription() {
  return {
    product: { id: 'premium', name: 'Premium' },
    status: 'cancelled',
    cancellation: { pending: false },
    payment: { frequency: 'monthly', price: 9.99 },
  };
}

describe('Payment transition detection (state rules, refund events + idempotency)', () => {
  // ─── State rules: win-back ───
  test('detects-a-win-back', async () => {
    // A subscriber who cancelled outright and came back: the product id stays
    // paid through the cancellation, so no rule but this one describes it
    const detected = transitions.detectSubscriptionTransition(cancelledSubscription(), paidSubscription(), 'customer.subscription.created');

    assert.strictEqual(detected, 'subscription-winback', 'cancelled paid → active paid should detect subscription-winback');
  });

  test('a-first-subscription-is-still-new-subscription', async () => {
    // The win-back rule sits behind new-subscription: a user arriving from
    // basic is still buying for the first time
    const detected = transitions.detectSubscriptionTransition(basicSubscription(), paidSubscription(), 'customer.subscription.created');

    assert.strictEqual(detected, 'new-subscription', 'basic → active paid should still detect new-subscription');
  });

  test('a-cancelled-basic-user-subscribing-is-still-new-subscription', async () => {
    // A cancellation that also downgraded the product leaves nothing to win
    // back: that user reads as a first purchase
    const before = cancelledSubscription();
    before.product = { id: 'basic', name: 'Basic' };

    const detected = transitions.detectSubscriptionTransition(before, paidSubscription(), 'customer.subscription.created');

    assert.strictEqual(detected, 'new-subscription', 'cancelled basic → active paid should still detect new-subscription');
  });

  // ─── State rules: checkout decline ───
  test('detects-a-first-checkout-decline', async () => {
    // A user doc is born active on basic, so a declined FIRST checkout is
    // basic active → suspended: a checkout the user is watching fail, not a
    // renewal that needs dunning
    const after = paidSubscription();
    after.status = 'suspended';

    const detected = transitions.detectSubscriptionTransition(basicSubscription(), after, 'customer.subscription.created');

    assert.strictEqual(detected, 'checkout-declined', 'basic → suspended should detect checkout-declined');
  });

  test('a-new-user-declining-is-also-a-checkout-decline', async () => {
    // No user doc at all (no before state) is the same case
    const after = paidSubscription();
    after.status = 'suspended';

    const detected = transitions.detectSubscriptionTransition(null, after, 'customer.subscription.created');

    assert.strictEqual(detected, 'checkout-declined', 'null → suspended should detect checkout-declined');
  });

  test('detects-a-declined-win-back-checkout', async () => {
    // The win-back branch of the same moment: a full cancellation leaves the
    // PAID product id, so a returning subscriber whose payment declines is
    // cancelled paid → suspended, which neither the rule above, winback nor
    // payment-failed matches. Without its own rule the webhook logs nothing.
    const after = paidSubscription();
    after.status = 'suspended';

    const detected = transitions.detectSubscriptionTransition(cancelledSubscription(), after, 'customer.subscription.created');

    assert.strictEqual(detected, 'checkout-declined', 'cancelled paid → suspended should detect checkout-declined');
  });

  test('a-returning-subscriber-who-pays-is-still-a-win-back', async () => {
    // The declined-win-back rule sits BEHIND subscription-winback: the same
    // before state, and only the outcome tells them apart
    const detected = transitions.detectSubscriptionTransition(cancelledSubscription(), paidSubscription(), 'customer.subscription.created');

    assert.strictEqual(detected, 'subscription-winback', 'cancelled paid → active paid should still detect subscription-winback');
  });

  test('a-paying-subscriber-still-gets-payment-failed', async () => {
    // The decline rule sits in FRONT of payment-failed, so this is the one
    // that proves it did not swallow the dunning case it precedes
    const after = paidSubscription();
    after.status = 'suspended';

    const detected = transitions.detectSubscriptionTransition(paidSubscription(), after, 'invoice.payment_failed');

    assert.strictEqual(detected, 'payment-failed', 'active paid → suspended should still detect payment-failed');
  });

  test('a-second-decline-event-fires-nothing', async () => {
    // The declined checkout's failed invoice arrives after the subscription
    // event already suspended the user: suspended → suspended, no repeat
    const before = paidSubscription();
    before.status = 'suspended';
    const after = paidSubscription();
    after.status = 'suspended';

    const detected = transitions.detectSubscriptionTransition(before, after, 'invoice.payment_failed');

    assert.strictEqual(detected, null, 'suspended → suspended should detect nothing');
  });

  // ─── State rules: recovery ───
  test('detects-a-plain-recovery', async () => {
    // Dunning's happy ending, with no cancellation schedule in the way:
    // the retry succeeded and the provider put the subscriber back
    const before = paidSubscription();
    before.status = 'suspended';

    const detected = transitions.detectSubscriptionTransition(before, paidSubscription(), 'invoice.payment_succeeded');

    assert.strictEqual(detected, 'payment-recovered', 'suspended → active should detect payment-recovered');
  });

  // ─── State rules: cancellation withdrawn ───
  test('detects-a-cancellation-being-withdrawn', async () => {
    const before = paidSubscription();
    before.cancellation = { pending: true };

    const detected = transitions.detectSubscriptionTransition(before, paidSubscription(), 'customer.subscription.updated');

    assert.strictEqual(detected, 'cancellation-removed', 'pending true → false while active should detect cancellation-removed');
  });

  test('a-cancellation-being-scheduled-is-still-cancellation-requested', async () => {
    const after = paidSubscription();
    after.cancellation = { pending: true };

    const detected = transitions.detectSubscriptionTransition(paidSubscription(), after, 'customer.subscription.updated');

    assert.strictEqual(detected, 'cancellation-requested', 'pending false → true should still detect cancellation-requested');
  });

  test('a-recovery-that-clears-a-pending-cancellation-is-still-payment-recovered', async () => {
    // The withdrawal rule sits BEHIND payment-recovered: money moving is the
    // more meaningful half of a suspended subscriber coming back
    const before = paidSubscription();
    before.status = 'suspended';
    before.cancellation = { pending: true };

    const detected = transitions.detectSubscriptionTransition(before, paidSubscription(), 'invoice.payment_succeeded');

    assert.strictEqual(detected, 'payment-recovered', 'suspended → active should still detect payment-recovered');
  });

  test('a-plan-change-that-clears-a-pending-cancellation-is-still-plan-changed', async () => {
    // Same product is part of the rule, so switching plans stays a plan change
    const before = paidSubscription();
    before.cancellation = { pending: true };
    const after = paidSubscription();
    after.product = { id: 'pro', name: 'Pro' };

    const detected = transitions.detectSubscriptionTransition(before, after, 'customer.subscription.updated');

    assert.strictEqual(detected, 'plan-changed', 'A different product should still detect plan-changed');
  });

  // ─── State rules: cancellation ───
  test('detects-a-cancellation', async () => {
    // The term actually ended (or the provider deleted the subscription):
    // any non-cancelled state arriving at cancelled is the one rule for it
    const after = paidSubscription();
    after.status = 'cancelled';

    const detected = transitions.detectSubscriptionTransition(paidSubscription(), after, 'customer.subscription.deleted');

    assert.strictEqual(detected, 'subscription-cancelled', 'active paid → cancelled should detect subscription-cancelled');
  });

  test('a-cancellation-that-also-drops-the-product-is-still-a-cancellation', async () => {
    // The cancel route writes cancelled AND resets to basic in one go: the
    // product moving must not make this read as a plan change
    const after = cancelledSubscription();
    after.product = { id: 'basic', name: 'Basic' };

    const detected = transitions.detectSubscriptionTransition(paidSubscription(), after, 'customer.subscription.deleted');

    assert.strictEqual(detected, 'subscription-cancelled', 'active paid → cancelled basic should still detect subscription-cancelled');
  });

  test('a-second-cancellation-event-fires-nothing', async () => {
    // The rule reads the EDGE (non-cancelled → cancelled), so a redelivered
    // deletion against an already-cancelled subscriber sends no second email
    const detected = transitions.detectSubscriptionTransition(cancelledSubscription(), cancelledSubscription(), 'customer.subscription.deleted');

    assert.strictEqual(detected, null, 'cancelled → cancelled should detect nothing');
  });

  // ─── State rules: plan change ───
  test('detects-a-plan-change', async () => {
    const after = paidSubscription();
    after.product = { id: 'pro', name: 'Pro' };

    const detected = transitions.detectSubscriptionTransition(paidSubscription(), after, 'customer.subscription.updated');

    assert.strictEqual(detected, 'plan-changed', 'active premium → active pro should detect plan-changed');
  });

  test('a-frequency-only-switch-detects-nothing', async () => {
    // The rule keys on the PRODUCT, so monthly → annually on the same plan
    // has no transition of its own. Recorded here because it is a real gap in
    // the table, not an accident: the plan route's own tests pin the state it
    // writes, and analytics reads the renewal, but no email fires for it
    const after = paidSubscription();
    after.payment = { frequency: 'annually', price: 99.99 };

    const detected = transitions.detectSubscriptionTransition(paidSubscription(), after, 'customer.subscription.updated');

    assert.strictEqual(detected, null, 'A frequency-only switch has no transition rule');
  });

  // ─── The guards around the table ───
  test('no-after-state-detects-nothing', async () => {
    // The first line of the detector: with nothing to compare against, every
    // rule below would read `undefined.status` and throw
    assert.strictEqual(transitions.detectSubscriptionTransition(paidSubscription(), null, 'customer.subscription.updated'), null, 'A null after state should detect nothing');
    assert.strictEqual(transitions.detectSubscriptionTransition(paidSubscription(), undefined, 'customer.subscription.updated'), null, 'An undefined after state should detect nothing');
  });

  test('an-unknown-category-detects-nothing', async () => {
    // on-write refuses an unknown category before it ever gets here, so this
    // is the detector's own belt: a category it does not know routes nowhere
    const detected = transitions.detectTransition('donation', null, paidSubscription(), 'charge.refunded');

    assert.strictEqual(detected, null, 'An unknown category should route to no transition');
  });

  test('an-unknown-event-type-detects-nothing-on-either-side', async () => {
    // The one-time side reads the event type ALONE, so an event nothing maps
    // must come back null rather than falling into the last rule it read
    assert.strictEqual(transitions.detectOneTimeTransition('customer.subscription.trial_will_end'), null, 'An unmapped event should detect no one-time transition');

    // The subscription side ignores the event type unless it is a refund, so
    // an unknown type over an unchanged subscription (a renewal) is also null
    assert.strictEqual(transitions.detectSubscriptionTransition(paidSubscription(), paidSubscription(), 'invoice.payment_succeeded'), null, 'A renewal has no transition of its own');
  });

  test('the-paid-helpers-read-the-product-not-the-status', async () => {
    // Every rule in the table branches on these two in boolean position, and
    // both answer for a subscription in ANY status; the status is the other
    // half of each rule, never these
    assert.ok(transitions.isBasicOrNull(null), 'No subscription at all is basic-or-null');
    assert.ok(transitions.isBasicOrNull({ status: 'active' }), 'A subscription with no product is basic-or-null');
    assert.ok(transitions.isBasicOrNull(basicSubscription()), 'Basic is basic-or-null');
    assert.ok(!transitions.isBasicOrNull(cancelledSubscription()), 'A cancelled PAID subscription is not basic: that is what makes the win-back rules necessary');

    assert.ok(!transitions.isPaid(null), 'No subscription at all is not paid');
    assert.ok(!transitions.isPaid(basicSubscription()), 'Basic is not paid');
    assert.ok(transitions.isPaid(cancelledSubscription()), 'A cancelled paid subscription still reads as paid');
  });

  // ─── Every rule has somewhere to dispatch ───
  test('every-detectable-transition-has-a-handler-file', async () => {
    // dispatch() resolves <category>/<name>.js by name: a rule whose handler
    // file is missing logs "not found" and silently sends the customer nothing
    const root = path.join(__dirname, '../../../dist/omega/events/firestore/payments-webhooks/transitions');

    for (const [category, name] of HANDLED_TRANSITIONS) {
      const handlerPath = path.join(root, category, `${name}.js`);

      assert.ok(fs.existsSync(handlerPath), `Transition ${category}/${name} should have a handler file`);
      assert.strictEqual(typeof loadHandler(handlerPath), 'function', `Transition ${category}/${name} handler should export a function`);
    }
  });

  // ─── Refund event strings, per provider ───
  test('detects-stripe-refund', async () => {
    const detected = transitions.detectSubscriptionTransition(paidSubscription(), paidSubscription(), 'charge.refunded');

    assert.strictEqual(detected, 'payment-refunded', 'charge.refunded should detect payment-refunded');
    assert.ok(stripeProvider.isSupported('charge.refunded'), 'Stripe provider should accept the same event string');
  });

  test('detects-paypal-refund', async () => {
    const detected = transitions.detectSubscriptionTransition(paidSubscription(), paidSubscription(), 'PAYMENT.SALE.REFUNDED');

    assert.strictEqual(detected, 'payment-refunded', 'PAYMENT.SALE.REFUNDED should detect payment-refunded');
    assert.ok(paypalProvider.isSupported('PAYMENT.SALE.REFUNDED'), 'PayPal provider should accept the same event string');
  });

  test('detects-chargebee-refund', async () => {
    const detected = transitions.detectSubscriptionTransition(paidSubscription(), paidSubscription(), 'payment_refunded');

    assert.strictEqual(detected, 'payment-refunded', 'payment_refunded should detect payment-refunded');
    assert.ok(chargebeeProvider.isSupported('payment_refunded'), 'Chargebee provider should accept the same event string');
  });

  test('a-refund-outranks-every-state-rule', async () => {
    // The refund check sits in FRONT of the whole table, deliberately: a full
    // refund usually cancels the subscription in the same breath, and reading
    // that state diff instead would send the cancellation email for a refund
    const after = paidSubscription();
    after.status = 'cancelled';

    const detected = transitions.detectSubscriptionTransition(paidSubscription(), after, 'charge.refunded');

    assert.strictEqual(detected, 'payment-refunded', 'A refund that also cancels should still detect payment-refunded');
  });

  test('every-refund-event-is-a-parsed-event', async () => {
    // Each refund string must be one a webhook parser actually delivers:
    // an event no provider reports could never fire the transition
    for (const eventType of transitions.REFUND_EVENTS) {
      const supported = stripeProvider.isSupported(eventType)
        || paypalProvider.isSupported(eventType)
        || chargebeeProvider.isSupported(eventType);

      assert.ok(supported, `Refund event ${eventType} should be supported by a webhook provider`);
    }
  });

  // ─── One-time refunds ───
  test('detects-a-one-time-refund', async () => {
    const detected = transitions.detectOneTimeTransition('charge.refunded');

    assert.strictEqual(detected, 'purchase-refunded', 'A refunded one-time purchase should detect purchase-refunded');
  });

  test('every-refund-event-detects-on-the-one-time-side', async () => {
    // The one-time side reads the same provider strings the subscription
    // side does: a refund is a refund whichever thing was bought
    for (const eventType of transitions.REFUND_EVENTS) {
      assert.strictEqual(transitions.detectOneTimeTransition(eventType), 'purchase-refunded', `${eventType} should detect purchase-refunded for a one-time purchase`);
    }
  });

  test('dispatches-a-one-time-refund-through-detect-transition', async () => {
    // The path on-write actually calls: category + event type, no before state
    const detected = transitions.detectTransition('one-time', null, { product: { id: 'credits' }, status: 'completed' }, 'charge.refunded');

    assert.strictEqual(detected, 'purchase-refunded', 'A one-time refund should route to purchase-refunded');
  });

  test('a-one-time-purchase-still-detects-purchase-completed', async () => {
    // The refund mapping must not shadow the events already on this side
    assert.strictEqual(transitions.detectOneTimeTransition('checkout.session.completed'), 'purchase-completed', 'A completed checkout is still a purchase');
    assert.strictEqual(transitions.detectOneTimeTransition('CHECKOUT.ORDER.APPROVED'), 'purchase-completed', 'An approved PayPal order is still a purchase');
    assert.strictEqual(transitions.detectOneTimeTransition('invoice.payment_failed'), 'purchase-failed', 'A failed one-time invoice is still a failure');
  });

  test('a-chargebee-one-time-failure-detects-through-the-provider-fold', async () => {
    // The fold the pipeline runs: the provider categorizes a subscription-less
    // payment_failed as one-time, and the detector reads the provider's OWN
    // event string off that same parse, so the Chargebee half detects too and
    // the failed-payment email sends.
    const parsed = chargebeeProvider.parseWebhook({
      body: {
        id: 'ev_cb_onetime_fail',
        event_type: 'payment_failed',
        content: {
          invoice: { id: 'inv_cb_onetime_fail' },
          customer: { id: 'cust_cb_onetime', meta_data: '{"uid":"_test-cb-onetime-fail"}' },
        },
      },
    });

    assert.strictEqual(parsed.category, 'one-time', 'A subscription-less Chargebee payment_failed parses as one-time');

    const detected = transitions.detectTransition(parsed.category, null, { product: { id: 'credits' }, status: 'failed' }, parsed.eventType);

    assert.strictEqual(detected, 'purchase-failed', 'Chargebee payment_failed should detect purchase-failed for a one-time purchase');
  });

  test('a-chargebee-one-time-purchase-detects-through-the-provider-fold', async () => {
    // The success half of the same fold: a subscription-less
    // payment_succeeded is the honest paid signal for a one-time purchase:
    // a paid Chargebee one-time sends its receipt and fires its analytics.
    const parsed = chargebeeProvider.parseWebhook({
      body: {
        id: 'ev_cb_onetime_paid',
        event_type: 'payment_succeeded',
        content: {
          invoice: { id: 'inv_cb_onetime_paid' },
          customer: { id: 'cust_cb_onetime', meta_data: '{"uid":"_test-cb-onetime-paid"}' },
        },
      },
    });

    assert.strictEqual(parsed.category, 'one-time', 'A subscription-less Chargebee payment_succeeded parses as one-time');

    const detected = transitions.detectTransition(parsed.category, null, { product: { id: 'credits' }, status: 'completed' }, parsed.eventType);

    assert.strictEqual(detected, 'purchase-completed', 'Chargebee payment_succeeded should detect purchase-completed for a one-time purchase');
  });

  test('a-coinbase-charge-detects-through-the-provider-fold', async () => {
    // Crypto's half of the same fold: every Coinbase Commerce event is about
    // a CHARGE, which is one purchase, so the provider categorizes all three
    // as one-time and the detector reads the provider's own event strings.
    const confirmed = coinbaseProvider.parseWebhook({
      body: {
        id: '_test-delivery',
        event: {
          id: '_test-evt-coinbase-confirmed',
          type: 'charge:confirmed',
          data: { id: 'ch_coinbase_confirmed', metadata: { uid: '_test-coinbase-fold', orderId: 'ord-1', productId: 'credits' } },
        },
      },
    });

    assert.strictEqual(confirmed.category, 'one-time', 'A confirmed crypto charge parses as one-time');
    assert.strictEqual(transitions.detectTransition(confirmed.category, null, { product: { id: 'credits' }, status: 'completed' }, confirmed.eventType), 'purchase-completed', 'charge:confirmed should detect purchase-completed: the crypto settled');
  });

  test('an-unsettled-or-expired-crypto-charge-detects-nothing', async () => {
    // Both write their order and neither may MAIL: charge:pending is money
    // seen on-chain but not confirmed, and charge:failed an expired hosted
    // page, the abandoned checkout population checkout-declined never mails
    // (an abandoned Stripe session sends nothing either).
    assert.strictEqual(transitions.detectOneTimeTransition('charge:pending'), null, 'Nothing is mailed for money that has not settled');
    assert.strictEqual(transitions.detectOneTimeTransition('charge:failed'), null, 'And nothing is mailed for a checkout nobody paid');
  });

  test('a-chargebee-renewal-charge-never-reaches-the-one-time-side', async () => {
    // With a subscription present, payment_succeeded is the renewal's charge
    // and `subscription_renewed` already carries it, so the provider gives it
    // no category, no doc is stored, and nothing double-fires.
    const parsed = chargebeeProvider.parseWebhook({
      body: {
        id: 'ev_cb_renewal_paid',
        event_type: 'payment_succeeded',
        content: {
          subscription: { id: 'sub_cb_renewal', meta_data: '{"uid":"_test-cb-renewal"}' },
          invoice: { id: 'inv_cb_renewal', subscription_id: 'sub_cb_renewal' },
        },
      },
    });

    assert.strictEqual(parsed.category, null, 'A Chargebee payment_succeeded carrying a subscription parses as null');
    assert.strictEqual(transitions.detectTransition(parsed.category, null, {}, parsed.eventType), null, 'No category → no transition');
  });

  test('an-unpaid-chargebee-invoice-detects-nothing', async () => {
    // `invoice_generated` still stores its one-time doc, but an invoice is
    // born UNPAID (the Chargebee library maps `payment_due`/`not_paid` →
    // failed), so it must stay transition-less: mapping it would email a
    // receipt for a purchase nobody paid for.
    const parsed = chargebeeProvider.parseWebhook({
      body: {
        id: 'ev_cb_invoice_generated',
        event_type: 'invoice_generated',
        content: {
          invoice: { id: 'inv_cb_unpaid' },
          customer: { id: 'cust_cb_onetime', meta_data: '{"uid":"_test-cb-unpaid"}' },
        },
      },
    });

    assert.strictEqual(parsed.category, 'one-time', 'A non-recurring invoice_generated still parses as one-time');

    const detected = transitions.detectTransition(parsed.category, null, { product: { id: 'credits' }, status: 'pending' }, parsed.eventType);

    assert.strictEqual(detected, null, 'invoice_generated is not a paid signal: no transition, no receipt');
  });

  test('a-redelivered-chargebee-purchase-dispatches-nothing', async () => {
    // The new arm is event-type-only like the rest of this side, so it needs
    // the same idempotency guard: one purchase, one receipt
    assert.strictEqual(transitions.detectOneTimeTransition('payment_succeeded', { previouslyCompleted: true }), null, 'A reprocessed Chargebee purchase should dispatch nothing');
    assert.strictEqual(transitions.detectOneTimeTransition('payment_succeeded', { previouslyCompleted: false }), 'purchase-completed', 'A first-pass Chargebee purchase should still dispatch');
  });

  // ─── Refund idempotency ───
  test('refund-fires-on-first-pass', async () => {
    const detected = transitions.detectSubscriptionTransition(
      paidSubscription(), paidSubscription(), 'charge.refunded', { previouslyCompleted: false },
    );

    assert.strictEqual(detected, 'payment-refunded', 'A first-pass refund should dispatch');
  });

  test('refund-suppressed-when-doc-already-completed', async () => {
    const detected = transitions.detectSubscriptionTransition(
      paidSubscription(), paidSubscription(), 'charge.refunded', { previouslyCompleted: true },
    );

    assert.strictEqual(detected, null, 'A reprocessed refund webhook should dispatch nothing (one refund, one email)');
  });

  test('a-redelivered-one-time-completion-dispatches-nothing', async () => {
    // The whole one-time side reads the event type alone, so a doc that
    // already completed once would re-dispatch its confirmation email on a
    // redelivery, the hole the subscription refund path closes too
    const detected = transitions.detectOneTimeTransition('checkout.session.completed', { previouslyCompleted: true });

    assert.strictEqual(detected, null, 'A reprocessed one-time completion should dispatch nothing (one purchase, one email)');
  });

  test('a-first-pass-one-time-completion-still-dispatches', async () => {
    const detected = transitions.detectOneTimeTransition('checkout.session.completed', { previouslyCompleted: false });

    assert.strictEqual(detected, 'purchase-completed', 'A first-pass one-time completion should still dispatch');
  });

  test('the-one-time-guard-reaches-detect-transition', async () => {
    // The path on-write actually calls: the options have to travel through it
    const detected = transitions.detectTransition('one-time', null, { product: { id: 'credits' }, status: 'completed' }, 'checkout.session.completed', { previouslyCompleted: true });

    assert.strictEqual(detected, null, 'A reprocessed one-time webhook should dispatch nothing through detectTransition');
  });

  test('reprocess-does-not-suppress-other-transitions', async () => {
    // The guard covers the refund path only: a reprocessed state change is
    // still detected from the before/after diff
    const before = paidSubscription();
    const after = paidSubscription();
    after.status = 'cancelled';

    const detected = transitions.detectSubscriptionTransition(
      before, after, 'customer.subscription.deleted', { previouslyCompleted: true },
    );

    assert.strictEqual(detected, 'subscription-cancelled', 'A cancellation should still be detected on a reprocess');
  });
});
