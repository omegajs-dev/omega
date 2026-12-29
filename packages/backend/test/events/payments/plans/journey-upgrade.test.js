/**
 * Test: Payment Journey - Upgrade
 * Simulates: basic user → test intent → auto-webhook → paid active subscription
 *
 * Uses the test provider to exercise the full intent→webhook→trigger pipeline
 * Product-agnostic: resolves the first paid product from config.payment.products
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');
describe('Payment journey: basic → paid upgrade via test intent', () => {
  const state = {};
  const step = steps();

  test('verify-starts-as-basic', step(async (t) => {
    const { accounts, firestore, config, payments } = await emulator();
    const uid = accounts['journey-payments-upgrade'].uid;
    const userDoc = await firestore.get(`users/${uid}`);

    assert.ok(userDoc, 'User doc should exist');
    assert.strictEqual(userDoc.subscription?.product?.id, 'basic', 'Should start as basic');
    assert.strictEqual(userDoc.subscription?.status, 'active', 'Should be active');

    // Resolve first paid product from config. If the brand has none configured,
    // skip the entire journey: this is a config-gap, not a code failure.
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount);
    if (!paidProduct) {
      return t.skip('No paid product configured in this brand');
    }

    state.uid = uid;
    state.paidProductId = paidProduct.id;
    state.product = payments.products[paidProduct.id];

    state.paidProductName = paidProduct.name;
  }));

  test('create-test-intent', step(async () => {
    const { http } = await emulator();
    const response = await http.as('journey-payments-upgrade').post('omega/payments/intent', {
      provider: 'test',
      productId: state.paidProductId,
      frequency: state.product.frequency,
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

  test('subscription-activated', step(async (t) => {
    const { firestore } = await emulator();
    // Poll user doc until subscription changes from basic to paid
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${state.uid}`);
      assert.ok(userDoc?.subscription?.product?.id === state.paidProductId);
    }, { timeout: 15000, interval: 500 });

    const userDoc = await firestore.get(`users/${state.uid}`);

    assert.strictEqual(userDoc.subscription.product.id, state.paidProductId, `Product should be ${state.paidProductId}`);
    assert.strictEqual(userDoc.subscription.status, 'active', 'Status should be active');
    assert.strictEqual(userDoc.subscription.payment.provider, 'test', 'Provider should be test');
    assert.strictEqual(userDoc.subscription.payment.orderId, state.orderId, 'Order ID should match intent');
    assert.ok(userDoc.subscription.payment.resourceId, 'Resource ID should be set');
    assert.strictEqual(userDoc.subscription.payment.frequency, state.product.frequency, 'Frequency should be monthly');
    assert.strictEqual(userDoc.subscription.cancellation.pending, false, 'Should not be pending cancellation');

    state.subscriptionId = userDoc.subscription.payment.resourceId;
  }));

  test('order-doc-created', step(async () => {
    const { firestore } = await emulator();
    const orderDoc = await firestore.get(`payments-orders/${state.orderId}`);

    assert.ok(orderDoc, 'Order doc should exist');
    assert.strictEqual(orderDoc.id, state.orderId, 'ID should match orderId');
    assert.strictEqual(orderDoc.type, 'subscription', 'Type should be subscription');
    assert.strictEqual(orderDoc.owner, state.uid, 'Owner should match');
    assert.strictEqual(orderDoc.provider, 'test', 'Provider should be test');
    assert.strictEqual(orderDoc.resourceId, state.subscriptionId, 'Resource ID should match');
    assert.strictEqual(orderDoc.unified.product.id, state.paidProductId, `Product should be ${state.paidProductId}`);
    assert.strictEqual(orderDoc.unified.status, 'active', 'Status should be active');
    assert.notStrictEqual(orderDoc.requests, undefined, 'requests field should exist');
    assert.strictEqual(orderDoc.requests.cancellation, null, 'requests.cancellation should be null initially');
    assert.strictEqual(orderDoc.requests.refund, null, 'requests.refund should be null initially');
  }));

  test('webhook-transition-new-subscription', step(async (t) => {
    const { firestore } = await emulator();
    await t.waitFor(async () => {
      const doc = await firestore.get(`payments-webhooks/${state.eventId}`);
      assert.ok(doc?.status === 'completed');
    }, { timeout: 15000, interval: 500 });

    const webhookDoc = await firestore.get(`payments-webhooks/${state.eventId}`);
    assert.ok(webhookDoc, 'Webhook doc should exist');
    assert.strictEqual(webhookDoc.transition, 'new-subscription', 'Transition should be new-subscription');
    assert.strictEqual(webhookDoc.orderId, state.orderId, 'Webhook doc orderId should match intent');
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
    assert.strictEqual(intentDoc.productId, state.paidProductId, `Product should be ${state.paidProductId}`);
    assert.ok(intentDoc.metadata?.completed?.timestampUNIX > 0, 'Completed timestamp should be set');
  }));
});
