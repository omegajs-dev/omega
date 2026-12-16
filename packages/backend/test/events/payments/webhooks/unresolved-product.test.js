/**
 * Test: a webhook whose product matches no configured product is dead-lettered,
 * never written as the free plan.
 *
 * Every product a provider sells is configured from `payment.products` and our checkout
 * stamps it on every resource, so a product the config cannot match is a broken
 * invariant no retry can fix. The event fails on its first attempt and nothing about
 * the user or the order is written.
 *
 * The real trigger runs over a Firestore of the case's own (_webhook-harness.js); the
 * Stripe SDK is the one stand-in.
 */
const { runTrigger, subscriptionPayload, stripeAccount, withStripe, subscriberDocs } = require('../../../lib/_webhook-harness.js');
const TestLib = require('../../../../dist/omega/libraries/payment/providers/test.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-unresolved-product-uid';
const ORDER_ID = '5470-5470-5470';
const SUBSCRIPTION_ID = 'sub_test_unresolved_product';

/** The subscriber's documents: an active subscription on `productId`, with its order */
function subscriberOn({ provider, productId }) {
  const nowUNIX = Math.floor(Date.now() / 1000);
  const subscription = {
    product: { id: productId, name: productId },
    status: 'active',
    expires: { timestamp: new Date((nowUNIX + 86400 * 20) * 1000).toISOString(), timestampUNIX: nowUNIX + 86400 * 20 },
    payment: {
      provider: provider,
      resourceId: SUBSCRIPTION_ID,
      orderId: ORDER_ID,
      frequency: 'monthly',
      price: 4.99,
      startDate: { timestamp: new Date((nowUNIX - 86400 * 10) * 1000).toISOString(), timestampUNIX: nowUNIX - 86400 * 10 },
    },
  };

  return subscriberDocs({ uid: UID, orderId: ORDER_ID, resourceId: SUBSCRIPTION_ID, provider: provider, subscription: subscription });
}

/** What a dead-lettered unresolved product leaves: the event failed once, terminally, and nothing else moved */
function assertDeadLettered({ store, logs }, { eventId, seed }) {
  const event = store.get(`payments-webhooks/${eventId}`);
  const output = logs.join('\n');

  assert.strictEqual(event.status, 'failed', `the event fails, got ${event.status}: ${event.error || 'no error'}`);
  assert.strictEqual(event.deadLetter, true, 'on its first attempt: no retry can match a product the config does not hold');
  assert.strictEqual(event.retryCount, 1, 'the attempt that found it is the only one there will be');
  assert.ok(output.includes('PERMANENT FAILURE'), `the log says it is permanent:\n${output}`);
  assert.ok(output.includes('UNRESOLVED PRODUCT'), `the log says the product could not be resolved:\n${output}`);
  assert.deepStrictEqual(store.get(`users/${UID}`).subscription, seed[`users/${UID}`].subscription, 'the user keeps the subscription they had, never the free plan');
  assert.deepStrictEqual(store.get(`payments-orders/${ORDER_ID}`), seed[`payments-orders/${ORDER_ID}`], 'and the order is untouched');
}

describe('A webhook whose product matches no configured product', () => {
  test('a Stripe subscription naming an unconfigured product is dead-lettered and writes nothing', async () => {
    const eventId = '_test-unresolved-product-stripe-evt';
    const nowUNIX = Math.floor(Date.now() / 1000);
    const live = {
      ...subscriptionPayload({ uid: UID, orderId: ORDER_ID, resourceId: SUBSCRIPTION_ID }),
      items: TestLib.subscriptionItems({ product: 'prod_retired_plan', interval: 'month', periodStart: nowUNIX, periodEnd: nowUNIX + 86400 * 30 }),
    };
    const seed = subscriberOn({ provider: 'stripe', productId: 'premium' });

    const result = await withStripe(stripeAccount({ subscriptions: [live] }), () => runTrigger({
      uid: UID,
      orderId: ORDER_ID,
      resourceId: SUBSCRIPTION_ID,
      eventId: eventId,
      eventType: 'customer.subscription.updated',
      provider: 'stripe',
      payload: live,
      seed: seed,
    }));

    assertDeadLettered(result, { eventId, seed });
    assert.ok(result.logs.join('\n').includes('prod_retired_plan'), 'the line names the product nothing matched');
  });

  test('a test-provider event whose stored order names a retired product is dead-lettered, not moved to basic', async () => {
    // The event carries no uid, so the test provider answers from the stored order,
    // which names a product the config does not hold
    const eventId = '_test-unresolved-product-test-evt';
    const seed = subscriberOn({ provider: 'test', productId: 'retired-plan' });

    const result = await runTrigger({
      uid: UID,
      orderId: ORDER_ID,
      resourceId: SUBSCRIPTION_ID,
      eventId: eventId,
      eventType: 'invoice.payment_succeeded',
      payload: { id: 'in_test_unresolved_product', object: 'invoice', billing_reason: 'subscription_cycle', status: 'paid', metadata: {} },
      seed: seed,
    });

    assertDeadLettered(result, { eventId, seed });
    assert.notStrictEqual(result.store.get(`users/${UID}`).subscription.product.id, 'basic', 'a paying subscriber is never shown as Free');
  });
});
