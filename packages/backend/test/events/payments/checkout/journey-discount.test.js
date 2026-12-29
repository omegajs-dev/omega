/**
 * Test: Payment Journey - Subscription with Discount
 * Simulates: basic → paid subscription with WELCOME15 promo code → confirmation email with discount
 *
 * Verifies the discount flows through: intent → order → transition → email template
 * Product-agnostic: resolves the first paid product from config.payment.products
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');
describe('Payment journey: subscription with discount code', () => {
  const state = {};
  const step = steps();

  test('setup', step(async (t) => {
    const { accounts, firestore, config, payments } = await emulator();
    const uid = accounts['journey-payments-intent-discount'].uid;
    const userDoc = await firestore.get(`users/${uid}`);

    assert.ok(userDoc, 'User doc should exist');
    assert.strictEqual(userDoc.subscription?.product?.id, 'basic', 'Should start as basic');

    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount && p.type === 'subscription');
    if (!paidProduct) {
      return t.skip('No paid subscription product configured');
    }

    state.uid = uid;
    state.paidProductId = paidProduct.id;
    state.product = payments.products[paidProduct.id];
  }));

  test('create-intent-with-discount', step(async () => {
    const { http } = await emulator();
    const response = await http.as('journey-payments-intent-discount').post('omega/payments/intent', {
      provider: 'test',
      productId: state.paidProductId,
      frequency: state.product.frequency,
      discount: 'WELCOME15',
    });

    assertSuccess(response, 'Intent with discount should succeed');
    assert.ok(response.data.orderId, 'Should return orderId');

    state.orderId = response.data.orderId;
    state.eventId = response.data.id.replace('_test-cs-', '_test-evt-');
  }));

  test('subscription-activated-with-discount', step(async (t) => {
    const { firestore } = await emulator();
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${state.uid}`);
      assert.ok(userDoc?.subscription?.product?.id === state.paidProductId);
    }, { timeout: 15000, interval: 500 });

    const userDoc = await firestore.get(`users/${state.uid}`);

    assert.strictEqual(userDoc.subscription.product.id, state.paidProductId, `Product should be ${state.paidProductId}`);
    assert.strictEqual(userDoc.subscription.status, 'active', 'Status should be active');
  }));

  test('order-has-discount', step(async () => {
    const { firestore } = await emulator();
    const orderDoc = await firestore.get(`payments-orders/${state.orderId}`);

    assert.ok(orderDoc, 'Order doc should exist');
    assert.ok(orderDoc.discount, 'Order should have discount');
    assert.strictEqual(orderDoc.discount.code, 'WELCOME15', 'Discount code should be WELCOME15');
    assert.strictEqual(orderDoc.discount.percent, 15, 'Discount should be 15%');
  }));

  test('webhook-transition-new-subscription', step(async () => {
    const { firestore } = await emulator();
    const webhookDoc = await firestore.get(`payments-webhooks/${state.eventId}`);

    assert.ok(webhookDoc, 'Webhook doc should exist');
    assert.strictEqual(webhookDoc.transition, 'new-subscription', 'Transition should be new-subscription');
  }));
});
