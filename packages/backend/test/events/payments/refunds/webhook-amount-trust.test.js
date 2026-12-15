/**
 * Test: what a refund moved is the PROVIDER's number, never the payload's
 *
 * The amount, the currency and the reason come from a lookup: on Stripe the
 * one-time path's fetched resource IS the charge, and the subscription path reads
 * the charge back by the id the payload names. A lookup that misses is refused,
 * never filled in from the envelope.
 *
 * The real trigger runs on the emulator (_webhook-harness.js): Stripe's answers are
 * the ONE stand-in, in the shape of the stated API version, so a charge lists its
 * refunds only when asked to.
 */
const { runTrigger, stripeAccount, withStripe, subscriptionPayload } = require('../../../lib/_webhook-harness.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-refund-amount-uid';
const ORDER_ID = '5100-5100-5100';
const CHARGE_ID = 'ch_test_refund_amount';
const INTENT_ID = 'pi_test_refund_amount';
const INVOICE_ID = 'in_test_refund_amount';
const CHECKOUT_ID = 'cs_test_refund_amount';
const SUBSCRIPTION_ID = 'sub_test_refund_amount';
const EVENT_ID = '_test-refund-amount-evt';

// What the caller claims came back, and what Stripe's own record says did
const CLAIMED_CENTS = 99999;
const ACTUAL_CENTS = 999;

/** A Stripe charge, refunded for `amountCents`, its refunds the list Stripe keeps */
function charge({ amountCents, reason }) {
  return {
    id: CHARGE_ID,
    object: 'charge',
    status: 'succeeded',
    amount_refunded: amountCents,
    currency: 'usd',
    payment_intent: INTENT_ID,
    metadata: { uid: UID, orderId: ORDER_ID, productId: 'premium' },
    refunds: [{ id: 're_test_refund_amount', amount: amountCents, currency: 'usd', reason: reason }],
  };
}

/** The same charge as an event payload carries it, claiming `amountCents` */
function payload({ amountCents, reason }) {
  const { refunds, ...rest } = charge({ amountCents, reason });

  return { ...rest, refunds: { object: 'list', data: refunds } };
}

/** The order the completed purchase already wrote: a refund updates it, never defines it */
function existingOrder() {
  return {
    id: ORDER_ID,
    type: 'one-time',
    owner: UID,
    productId: 'premium',
    provider: 'stripe',
    resourceId: CHECKOUT_ID,
    unified: {
      product: { id: 'premium', name: 'Premium' },
      status: 'completed',
      payment: { provider: 'stripe', orderId: ORDER_ID, resourceId: CHECKOUT_ID, price: 9.99 },
    },
    metadata: {
      created: { timestamp: '2026-08-01T00:00:00.000Z', timestampUNIX: 1785196800 },
      updated: { timestamp: '2026-08-01T00:00:00.000Z', timestampUNIX: 1785196800 },
    },
  };
}

/** The event as the webhook route stores a refund: the charge is its resource */
function runRefund({ stripe, seed = {} }) {
  return withStripe(stripe, () => runTrigger({
    uid: UID,
    orderId: ORDER_ID,
    resourceId: CHARGE_ID,
    eventId: EVENT_ID,
    eventType: 'charge.refunded',
    resourceType: 'charge',
    category: 'one-time',
    provider: 'stripe',
    payload: payload({ amountCents: CLAIMED_CENTS, reason: 'fraudulent' }),
    seed: seed,
  }));
}

/** The one-time refund: Stripe holds the charge, and no invoice it paid */
function runOneTimeRefund() {
  return runRefund({
    stripe: stripeAccount({ charges: [charge({ amountCents: ACTUAL_CENTS, reason: 'requested_by_customer' })] }),
    seed: { [`payments-orders/${ORDER_ID}`]: existingOrder() },
  });
}

/** A subscriber's account, whose invoice the refunded charge paid; `charges` is what Stripe holds of the charge */
function subscriptionAccount(charges) {
  return stripeAccount({
    subscriptions: [subscriptionPayload({ uid: UID, orderId: ORDER_ID, resourceId: SUBSCRIPTION_ID })],
    invoices: [{
      id: INVOICE_ID,
      billing_reason: 'subscription_cycle',
      parent: { type: 'subscription_details', subscription_details: { subscription: SUBSCRIPTION_ID, metadata: { uid: UID, orderId: ORDER_ID } } },
      payments: [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: INTENT_ID } }],
    }],
    charges: charges,
  });
}

describe('A refund is recorded with the amount the provider says came back, never the one its payload claimed', () => {
  test('an inflated payload amount never reaches the order, the provider\'s does', async () => {
    const { store } = await runOneTimeRefund();
    const refund = store.get(`payments-orders/${ORDER_ID}`)?.unified?.payment?.refund;

    assert.strictEqual(refund.amount, '9.99', 'the amount is the one Stripe\'s record of the charge carries');
    assert.notStrictEqual(refund.amount, '999.99', 'the number the caller posted is never the one booked');
    assert.strictEqual(refund.currency, 'USD', 'the currency comes off the same record');
    assert.strictEqual(refund.reason, 'requested_by_customer', 'and so does the reason, off the refunds Stripe was asked to list');
  });

  test('the refund marks the purchase refunded, its product and resource kept', async () => {
    const { store } = await runOneTimeRefund();
    const order = store.get(`payments-orders/${ORDER_ID}`);

    assert.strictEqual(order.unified.status, 'refunded', 'the purchase reads as refunded');
    assert.strictEqual(order.unified.product.id, 'premium', 'the purchase keeps its product');
    assert.strictEqual(order.resourceId, CHECKOUT_ID, 'the purchase keeps the resource it was bought through');
    assert.strictEqual(store.get(`payments-webhooks/${EVENT_ID}`)?.status, 'completed', 'the event completes');
  });

  test('a subscription refund reads the charge back from Stripe instead of the envelope', async () => {
    // The event resolves to the SUBSCRIPTION, which carries no refund fields at
    // all: the envelope's charge was the only thing ever read for them.
    const stripe = subscriptionAccount([charge({ amountCents: ACTUAL_CENTS, reason: 'requested_by_customer' })]);

    await runRefund({ stripe });

    assert.ok(stripe.called('subscriptions.retrieve').some((call) => call.args[0] === SUBSCRIPTION_ID), 'the subscription the charge belongs to is fetched');
    assert.ok(stripe.called('charges.retrieve').some((call) => call.args[0] === CHARGE_ID), 'and the charge the refund moved is read back by its id');
  });

  test('a refund whose charge Stripe does not have is refused, not filled in from the payload', async () => {
    const { store } = await runRefund({ stripe: subscriptionAccount([]) });
    const event = store.get(`payments-webhooks/${EVENT_ID}`);

    assert.strictEqual(event.refusal?.reason, 'resource-not-found', 'a missed refund lookup is refused like any other missed lookup');
    assert.strictEqual(event.refusal?.resourceType, 'charge', 'the stamp names the lookup that actually missed');
    assert.strictEqual(event.refusal?.resourceId, CHARGE_ID, 'and the id it missed on');
    assert.strictEqual(event.status, 'completed', 'a resource the provider does not have is a decision, not a retry');
    assert.ok(!store.get(`users/${UID}`), 'nothing is written off an event whose numbers could not be verified');
  });
});
