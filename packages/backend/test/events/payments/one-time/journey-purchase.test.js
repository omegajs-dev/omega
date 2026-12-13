/**
 * Test: Payment Journey - One-Time Purchase
 * Simulates: user → test intent (one-time product) → auto-webhook → purchase-completed
 *
 * Uses the test provider to exercise the full intent→webhook→trigger pipeline
 * for one-time payments. Unlike subscriptions, one-time payments only write to
 * payments-orders/{orderId} — they do NOT modify users/{uid}.subscription.
 *
 * Requires at least one product with type: 'one-time' in config.payment.products
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');
describe('Payment journey: one-time purchase via test intent → purchase-completed', () => {
  const state = {};
  const step = steps();

  test('resolve-one-time-product', step(async (t) => {
    const { accounts, firestore, config } = await emulator();
    const uid = accounts['journey-payments-one-time'].uid;
    const userDoc = await firestore.get(`users/${uid}`);

    assert.ok(userDoc, 'User doc should exist');

    // Resolve first one-time product from config. If the brand has none configured,
    // skip the entire journey: this is a config-gap, not a code failure.
    const oneTimeProduct = config.payment.products.find(p => p.type === 'one-time' && p.prices?.once);
    if (!oneTimeProduct) {
      return t.skip('No one-time product configured in this brand');
    }

    state.uid = uid;
    state.productId = oneTimeProduct.id;
    state.productName = oneTimeProduct.name;
    state.price = oneTimeProduct.prices.once;

    // Snapshot subscription before purchase: it should remain unchanged after
    state.subscriptionBefore = userDoc.subscription || null;
  }));

  test('create-one-time-intent', step(async () => {
    const { http } = await emulator();
    const response = await http.as('journey-payments-one-time').post('omega/payments/intent', {
      provider: 'test',
      productId: state.productId,
    });

    assertSuccess(response, 'Intent should succeed');
    assert.ok(response.data.id, 'Should return intent ID');
    assert.ok(response.data.orderId, 'Should return orderId');
    assert.match(response.data.orderId, /^\d{4}-\d{4}-\d{4}$/, 'orderId should be XXXX-XXXX-XXXX format');
    assert.ok(response.data.url, 'Should return URL');

    state.intentId = response.data.id;
    state.orderId = response.data.orderId;

    // Derive webhook event ID from intent ID (same timestamp)
    state.eventId = response.data.id.replace('_test-cs-', '_test-evt-');
  }));

  test('webhook-transition-purchase-completed', step(async (t) => {
    const { firestore } = await emulator();
    // Poll until the webhook is processed
    await t.waitFor(async () => {
      const doc = await firestore.get(`payments-webhooks/${state.eventId}`);
      assert.ok(doc?.status === 'completed');
    }, { timeout: 15000, interval: 500 });

    const webhookDoc = await firestore.get(`payments-webhooks/${state.eventId}`);
    assert.ok(webhookDoc, 'Webhook doc should exist');
    assert.strictEqual(webhookDoc.transition, 'purchase-completed', 'Transition should be purchase-completed');
    assert.strictEqual(webhookDoc.orderId, state.orderId, 'Webhook doc orderId should match intent');
    assert.strictEqual(webhookDoc.event?.category, 'one-time', 'Category should be one-time');
  }));

  test('order-doc-created', step(async () => {
    const { firestore } = await emulator();
    const orderDoc = await firestore.get(`payments-orders/${state.orderId}`);

    assert.ok(orderDoc, 'Order doc should exist');
    assert.strictEqual(orderDoc.id, state.orderId, 'ID should match orderId');
    assert.strictEqual(orderDoc.type, 'one-time', 'Type should be one-time');
    assert.strictEqual(orderDoc.owner, state.uid, 'Owner should match');
    assert.strictEqual(orderDoc.provider, 'test', 'Provider should be test');
    assert.strictEqual(orderDoc.unified.product.id, state.productId, `Product should be ${state.productId}`);
    assert.strictEqual(orderDoc.unified.payment.provider, 'test', 'Unified provider should be test');
    assert.strictEqual(orderDoc.unified.payment.orderId, state.orderId, 'Unified orderId should match');
    assert.notStrictEqual(orderDoc.requests, undefined, 'requests field should exist');
    assert.strictEqual(orderDoc.requests.cancellation, null, 'requests.cancellation should be null');
    assert.strictEqual(orderDoc.requests.refund, null, 'requests.refund should be null');
  }));

  test('subscription-unchanged', step(async () => {
    const { firestore } = await emulator();
    // One-time payments must NOT modify users/{uid}.subscription
    const userDoc = await firestore.get(`users/${state.uid}`);
    const subAfter = userDoc.subscription || null;

    assert.deepStrictEqual(subAfter?.product?.id, state.subscriptionBefore?.product?.id, 'Subscription product should be unchanged after one-time purchase');
    assert.deepStrictEqual(subAfter?.status, state.subscriptionBefore?.status, 'Subscription status should be unchanged after one-time purchase');
  }));

  test('webhook-without-metadata-resolves-from-the-order', step(async (t) => {
    const { http, firestore, config } = await emulator();
    // A redelivery that carries no metadata (no uid, no orderId): the shape a
    // provider sends when the checkout's metadata never made it onto the event.
    // The test provider answers it the way a real API would: from the order the
    // first webhook already wrote, matched on its resourceId.
    state.bareEventId = `_test-evt-one-time-bare-${Date.now()}`;

    const response = await http.as('none').post(`omega/payments/webhook?provider=test&key=${config.webhookKey}`, {
      id: state.bareEventId,
      type: 'checkout.session.completed',
      data: {
        object: {
          id: state.intentId,
          object: 'checkout.session',
          mode: 'payment',
          status: 'complete',
        },
      },
    });

    assertSuccess(response, 'Webhook should be accepted');

    await t.waitFor(async () => {
      const doc = await firestore.get(`payments-webhooks/${state.bareEventId}`);
      assert.ok(doc?.status === 'completed' || doc?.status === 'failed');
    }, { timeout: 15000, interval: 500 });

    const webhookDoc = await firestore.get(`payments-webhooks/${state.bareEventId}`);

    assert.strictEqual(webhookDoc.status, 'completed', `Webhook should complete (error: ${webhookDoc.error || 'none'})`);
    assert.strictEqual(webhookDoc.owner, state.uid, 'UID should be reconstructed from the order');
    assert.strictEqual(webhookDoc.orderId, state.orderId, 'Order ID should be reconstructed from the order');
  }));

  test('intent-doc-completed', step(async () => {
    const { firestore } = await emulator();
    const intentDoc = await firestore.get(`payments-intents/${state.orderId}`);

    assert.ok(intentDoc, 'Intent doc should exist');
    assert.strictEqual(intentDoc.id, state.orderId, 'ID should match orderId');
    assert.strictEqual(intentDoc.intentId, state.intentId, 'Intent ID should match provider session ID');
    assert.strictEqual(intentDoc.owner, state.uid, 'Owner should match');
    assert.strictEqual(intentDoc.provider, 'test', 'Provider should be test');
    assert.strictEqual(intentDoc.status, 'completed', 'Intent status should be completed after webhook processing');
    assert.strictEqual(intentDoc.productId, state.productId, `Product should be ${state.productId}`);
    assert.ok(intentDoc.metadata?.completed?.timestampUNIX > 0, 'Completed timestamp should be set');
  }));
});
