/**
 * Test: a Stripe refund is placed by Stripe's record, never by its payload.
 *
 * `charge.refunded` arrives as its charge. Whether that charge paid a subscription's
 * invoice is asked of Stripe (invoiceOfCharge), so the version a webhook endpoint was
 * made in, which decides whether the payload names an invoice at all, never decides
 * where the refund lands. A lookup Stripe cannot answer defers the event.
 *
 * The real trigger runs over a Firestore of the case's own (_webhook-harness.js), fed
 * the document the webhook route writes; Stripe's answers are the one stand-in.
 */
const { runTrigger, stripeAccount, withStripe } = require('../../../lib/_webhook-harness.js');
const { subscriptionItems } = require('../../../../dist/omega/libraries/payment/providers/test.js');
const stripeWebhook = require('../../../../dist/omega/routes/payments/webhook/providers/stripe.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-stripe-placement-uid';
const ORDER_ID = '5450-5450-5450';
const SUBSCRIPTION_ID = 'sub_test_stripe_placement';
const INVOICE_ID = 'in_test_stripe_placement';
const CHARGE_ID = 'ch_test_stripe_placement';
const INTENT_ID = 'pi_test_stripe_placement';
const CHECKOUT_ID = 'cs_test_stripe_placement';
const EVENT_ID = '_test-stripe-placement-evt';

/** The refunded charge as Stripe holds it: its metadata is the PaymentIntent's, empty on a subscription's charge */
function refundedCharge(metadata) {
  return {
    id: CHARGE_ID,
    amount: 499,
    amount_refunded: 499,
    currency: 'usd',
    payment_intent: INTENT_ID,
    metadata: metadata,
    refunds: [{ id: 're_test_stripe_placement', amount: 499, currency: 'usd', reason: 'requested_by_customer' }],
  };
}

/** A subscriber's account: the subscription, and its invoice paid by the refunded charge's PaymentIntent */
function subscriptionAccount(options = {}) {
  const nowUNIX = Math.floor(Date.now() / 1000);

  return stripeAccount({
    subscriptions: [{
      id: SUBSCRIPTION_ID,
      status: 'active',
      metadata: { uid: UID, orderId: ORDER_ID },
      cancel_at_period_end: false,
      start_date: nowUNIX - 86400,
      latest_invoice: INVOICE_ID,
      items: subscriptionItems({ product: '_test_premium', interval: 'month', periodStart: nowUNIX - 86400, periodEnd: nowUNIX + 29 * 86400 }),
    }],
    invoices: [{
      id: INVOICE_ID,
      status: 'paid',
      billing_reason: 'subscription_create',
      amount_paid: 499,
      parent: { type: 'subscription_details', subscription_details: { subscription: SUBSCRIPTION_ID, metadata: { uid: UID, orderId: ORDER_ID } } },
      payments: [{ status: 'paid', amount_paid: 499, payment: { type: 'payment_intent', payment_intent: INTENT_ID } }],
    }],
    charges: [refundedCharge({})],
    ...options,
  });
}

/** What the subscriber's documents hold before the refund */
function subscriberDocs() {
  const subscription = {
    product: { id: 'premium', name: 'Premium' },
    status: 'active',
    payment: { provider: 'stripe', resourceId: SUBSCRIPTION_ID, orderId: ORDER_ID, frequency: 'monthly', price: 4.99 },
  };

  return {
    [`users/${UID}`]: { auth: { uid: UID }, subscription: subscription },
    [`payments-orders/${ORDER_ID}`]: { id: ORDER_ID, type: 'subscription', owner: UID, provider: 'stripe', resourceId: SUBSCRIPTION_ID, unified: subscription },
  };
}

/** The order a one-time purchase already wrote */
function oneTimeOrder() {
  return {
    [`payments-orders/${ORDER_ID}`]: {
      id: ORDER_ID,
      type: 'one-time',
      owner: UID,
      productId: 'premium',
      provider: 'stripe',
      resourceId: CHECKOUT_ID,
      unified: { product: { id: 'premium', name: 'Premium' }, status: 'completed', payment: { provider: 'stripe', orderId: ORDER_ID, resourceId: CHECKOUT_ID, price: 4.99 } },
    },
  };
}

/** Deliver `payload` as `charge.refunded` the way the webhook route stores it, Stripe answering from `stripe` */
function deliver({ stripe, payload, seed, owner }) {
  const envelope = { id: EVENT_ID, type: 'charge.refunded', data: { object: payload } };
  const parsed = stripeWebhook.parseWebhook({ body: envelope });

  return withStripe(stripe, () => runTrigger({
    uid: owner || parsed.uid,
    orderId: ORDER_ID,
    resourceId: parsed.resourceId,
    eventId: EVENT_ID,
    eventType: parsed.eventType,
    resourceType: parsed.resourceType,
    category: parsed.category,
    refundId: parsed.refundId || null,
    chargeId: parsed.chargeId || null,
    provider: 'stripe',
    raw: envelope,
    seed: seed,
    authUids: [UID],
  }));
}

/** The payload a charge.refunded carries, without what the stated version dropped */
function payloadOf(charge) {
  const { refunds, ...rest } = charge;

  return { object: 'charge', ...rest, refunds: { object: 'list', data: refunds } };
}

describe('A Stripe refund lands where Stripe\'s record says the charge belongs', () => {
  for (const [name, extra] of [['names no invoice', {}], ['still names the old invoice and subscription', { invoice: 'in_test_payload_says', subscription: 'sub_test_payload_says' }]]) {
    test(`a subscription's charge whose payload ${name} is that subscription's refund`, async () => {
      const { store } = await deliver({ stripe: subscriptionAccount(), payload: { ...payloadOf(refundedCharge({})), ...extra }, seed: subscriberDocs() });
      const event = store.get(`payments-webhooks/${EVENT_ID}`);

      assert.strictEqual(event.status, 'completed', `the event completes, got ${event.status}: ${event.error || 'no error'}`);
      assert.strictEqual(event.event.category, 'subscription', 'the refund is a subscription\'s');
      assert.strictEqual(event.event.resourceType, 'subscription', 'its resource is the subscription');
      assert.strictEqual(event.event.resourceId, SUBSCRIPTION_ID, 'the one the charge\'s invoice names');
      assert.strictEqual(event.event.chargeId, INVOICE_ID, 'and the invoice is the charge it reverses');
      assert.strictEqual(event.transition, 'payment-refunded', 'so the subscription\'s refund is what is detected');
    });
  }

  test('a one-time purchase\'s charge stays a one-time refund', async () => {
    const stripe = stripeAccount({ charges: [refundedCharge({ uid: UID, orderId: ORDER_ID, productId: 'premium' })] });
    const { store } = await deliver({ stripe, payload: payloadOf(refundedCharge({ uid: UID, orderId: ORDER_ID, productId: 'premium' })), seed: oneTimeOrder() });
    const event = store.get(`payments-webhooks/${EVENT_ID}`);

    assert.strictEqual(event.status, 'completed', `the event completes, got ${event.status}: ${event.error || 'no error'}`);
    assert.strictEqual(event.event.category, 'one-time', 'no invoice was paid by it');
    assert.strictEqual(event.event.resourceType, 'charge', 'so the charge stays its resource');
    assert.strictEqual(event.transition, 'purchase-refunded', 'and the purchase\'s refund is detected');
    assert.strictEqual(store.get(`payments-orders/${ORDER_ID}`).unified.status, 'refunded', 'on the purchase it reverses');
  });

  test('a Stripe that cannot be reached for the lookup defers the event to the retry sweep', async () => {
    // The owner is known, so nothing but the unanswered lookup can fail the event
    const { store } = await deliver({
      stripe: subscriptionAccount({ unreachable: ['invoicePayments.list', 'invoices.list', 'invoices.retrieve'] }),
      payload: payloadOf(refundedCharge({ uid: UID })),
      seed: subscriberDocs(),
      owner: UID,
    });
    const event = store.get(`payments-webhooks/${EVENT_ID}`);

    assert.strictEqual(event.status, 'failed', 'an unanswered lookup is never a one-time purchase');
    assert.match(event.error || '', /invoice/i, `the failure names the lookup of the charge's invoice, got: ${event.error}`);
    assert.notStrictEqual(event.deadLetter, true, 'and never terminal: the retry sweep puts it back');
    assert.strictEqual(event.retryCount, 1, 'this attempt is counted toward the ladder');
    assert.strictEqual(store.get(`users/${UID}`).subscription.status, 'active', 'nothing is written meanwhile');
  });
});
