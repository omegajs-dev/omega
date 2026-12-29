/**
 * Test: Payment Journey - Cancel via endpoint
 * Simulates: paid active → POST /payments/cancel → cancellation pending
 *
 * The test provider's cancelAtPeriodEnd writes a Stripe-shaped webhook doc directly
 * to payments-webhooks/{eventId}, triggering the full on-write pipeline automatically.
 * Product-agnostic: resolves the first paid product from config.payment.products
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');
describe('Payment journey: cancel endpoint → cancellation pending', () => {
  const state = {};
  const step = steps();

  test('setup-paid-subscription', step(async (t) => {
    const { http, accounts, firestore, config, payments } = await emulator();
    const uid = accounts['journey-payments-cancel-route'].uid;
    // Resolve first paid product from config. If the brand has none configured,
    // skip the entire journey: this is a config-gap, not a code failure.
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount);
    if (!paidProduct) {
      return t.skip('No paid product configured in this brand');
    }

    state.uid = uid;
    state.paidProductId = paidProduct.id;
    state.product = payments.products[paidProduct.id];
    // Create subscription via test intent, which auto-fires the webhook pipeline
    const response = await http.as('journey-payments-cancel-route').post('omega/payments/intent', {
      provider: 'test',
      productId: paidProduct.id,
      frequency: state.product.frequency,
    });
    assertSuccess(response, 'Intent should succeed');
    state.orderId = response.data.orderId;

    // Wait for subscription to activate
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${uid}`);
      assert.ok(userDoc?.subscription?.product?.id === paidProduct.id);
    }, { timeout: 15000, interval: 500 });

    const userDoc = await firestore.get(`users/${uid}`);
    assert.strictEqual(userDoc.subscription?.product?.id, paidProduct.id, `Should be ${paidProduct.id}`);
    assert.strictEqual(userDoc.subscription?.status, 'active', 'Should be active');
    assert.strictEqual(userDoc.subscription?.cancellation?.pending, false, 'Should not be pending cancellation');
  }));

  test('call-cancel-endpoint', step(async () => {
    const { http } = await emulator();
    // Test provider writes a payments-webhooks doc directly,
    // triggering the on-write pipeline automatically: no manual webhook needed.
    // skipGuards bypasses the 24-hour subscription-age guard.
    const response = await http.as('journey-payments-cancel-route').post('omega/payments/cancel', {
      confirmed: true,
      reason: 'Too expensive',
      feedback: 'Would return at a lower price',
      skipGuards: true,
    });

    assertSuccess(response, 'Cancel endpoint should succeed');
    assert.strictEqual(response.data.success, true, 'Should return { success: true }');
  }));

  test('verify-cancellation-pending', step(async (t) => {
    const { firestore } = await emulator();
    // Poll user doc until the on-write pipeline updates subscription state
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${state.uid}`);
      assert.ok(userDoc?.subscription?.cancellation?.pending === true);
    }, { timeout: 15000, interval: 500 });

    const userDoc = await firestore.get(`users/${state.uid}`);
    assert.strictEqual(userDoc.subscription.status, 'active', 'Status should still be active');
    assert.strictEqual(userDoc.subscription.cancellation.pending, true, 'Cancellation should be pending');
    assert.ok(userDoc.subscription.cancellation.date.timestampUNIX > 0, 'Cancellation date should be set');
  }));

  test('cancellation-request-stored', step(async () => {
    const { firestore } = await emulator();
    const orderDoc = await firestore.get(`payments-orders/${state.orderId}`);

    assert.ok(orderDoc, 'Order doc should exist');
    assert.ok(orderDoc.requests, 'requests field should exist');
    assert.ok(orderDoc.requests.cancellation, 'requests.cancellation should be populated');
    assert.strictEqual(orderDoc.requests.cancellation.reason, 'Too expensive', 'Cancellation reason should match');
    assert.strictEqual(orderDoc.requests.cancellation.feedback, 'Would return at a lower price', 'Cancellation feedback should match');
    assert.ok(orderDoc.requests.cancellation.date.timestampUNIX > 0, 'Cancellation date should be set');
    assert.strictEqual(orderDoc.requests.refund, null, 'requests.refund should still be null');
  }));
});
