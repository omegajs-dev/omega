/**
 * Test: Payment Journey - Plan Change
 * Simulates: basic → paid product A → plan-changed webhook → paid product B
 *
 * Uses test intent for initial subscription, then manual webhook to change plans.
 * Requires at least two paid subscription products in config.
 */

const { subscriptionItems } = require('../../../../dist/omega/libraries/payment/providers/test.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');
describe('Payment journey: paid product A → plan-changed → paid product B', () => {
  const state = {};
  const step = steps();

  test('setup-paid-subscription', step(async (t) => {
    const { http, accounts, firestore, config, payments } = await emulator();
    const uid = accounts['journey-payments-plan-change'].uid;

    // Resolve two distinct paid subscription products from config. If the brand
    // has fewer than two, skip the journey: this is a config-gap, not a code failure.
    const paidProducts = config.payment.products.filter(p => p.id !== 'basic' && p.type === 'subscription' && p.unitAmount);
    if (paidProducts.length < 2) {
      return t.skip('Fewer than two paid subscription products configured in this brand');
    }

    const productA = paidProducts[0];
    const productB = paidProducts[1];

    state.uid = uid;
    state.productA = payments.products[productA.id];
    state.productB = payments.products[productB.id];

    // Create subscription via test intent (product A)
    const response = await http.as('journey-payments-plan-change').post('omega/payments/intent', {
      provider: 'test',
      productId: productA.id,
      frequency: state.productA.frequency,
    });
    assertSuccess(response, 'Intent should succeed');
    state.orderId = response.data.orderId;

    // Wait for subscription to activate
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${uid}`);
      assert.ok(userDoc?.subscription?.product?.id === productA.id);
    }, { timeout: 15000, interval: 500 });

    const userDoc = await firestore.get(`users/${uid}`);
    assert.strictEqual(userDoc.subscription?.product?.id, productA.id, `Should start as ${productA.id}`);
    assert.strictEqual(userDoc.subscription?.status, 'active', 'Should be active');

    state.subscriptionId = userDoc.subscription.payment.resourceId;
  }));

  test('send-plan-change-webhook', step(async () => {
    const { http, config, payments } = await emulator();
    const futureDate = new Date();
    futureDate.setMonth(futureDate.getMonth() + 1);

    state.eventId = `_test-evt-journey-plan-change-${Date.now()}`;

    // Send subscription.updated with product B's Stripe product ID (or test sentinel)
    const response = await http.as('none').post(`omega/payments/webhook?provider=test&key=${config.webhookKey}`, {
      id: state.eventId,
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: state.subscriptionId,
          object: 'subscription',
          status: 'active',
          metadata: { uid: state.uid, orderId: state.orderId },
          cancel_at_period_end: false,
          canceled_at: null,
          start_date: Math.floor(Date.now() / 1000) - 86400 * 30,
          trial_start: null,
          trial_end: null,
          items: subscriptionItems({
            product: payments.stripeProductIds[state.productB.id],
            interval: state.productB.interval,
            periodStart:Math.floor(Date.now() / 1000),
            periodEnd:Math.floor(futureDate.getTime() / 1000),
          }),
        },
      },
    });

    assertSuccess(response, 'Webhook should be accepted');
  }));

  test('plan-changed-transition-detected', step(async (t) => {
    const { firestore } = await emulator();
    await t.waitFor(async () => {
      const doc = await firestore.get(`payments-webhooks/${state.eventId}`);
      assert.ok(doc?.status === 'completed');
    }, { timeout: 15000, interval: 500 });

    const webhookDoc = await firestore.get(`payments-webhooks/${state.eventId}`);
    assert.ok(webhookDoc, 'Webhook doc should exist');
    assert.strictEqual(webhookDoc.transition, 'plan-changed', 'Transition should be plan-changed');
  }));

  test('subscription-updated-to-product-b', step(async () => {
    const { firestore } = await emulator();
    const userDoc = await firestore.get(`users/${state.uid}`);

    assert.strictEqual(userDoc.subscription.product.id, state.productB.id, `Product should be ${state.productB.id}`);
    assert.strictEqual(userDoc.subscription.product.name, state.productB.name, `Product name should be ${state.productB.name}`);
    assert.strictEqual(userDoc.subscription.status, 'active', 'Status should still be active');
    assert.strictEqual(userDoc.subscription.payment.provider, 'test', 'Provider should be test');
    assert.strictEqual(userDoc.subscription.payment.frequency, state.productB.frequency, `Frequency should be ${state.productB.frequency}`);
    assert.strictEqual(userDoc.subscription.payment.resourceId, state.subscriptionId, 'Resource ID should be the same subscription');
  }));

  test('order-doc-updated', step(async () => {
    const { firestore } = await emulator();
    const orderDoc = await firestore.get(`payments-orders/${state.orderId}`);

    assert.ok(orderDoc, 'Order doc should exist');
    assert.strictEqual(orderDoc.unified.product.id, state.productB.id, `Order product should be ${state.productB.id}`);
    assert.strictEqual(orderDoc.unified.status, 'active', 'Order status should be active');
    assert.notStrictEqual(orderDoc.requests, undefined, 'requests field should exist');
    assert.strictEqual(orderDoc.requests.cancellation, null, 'requests.cancellation should be null');
    assert.strictEqual(orderDoc.requests.refund, null, 'requests.refund should be null');
  }));

  test('intent-doc-completed', step(async () => {
    const { firestore } = await emulator();
    const intentDoc = await firestore.get(`payments-intents/${state.orderId}`);

    assert.ok(intentDoc, 'Intent doc should exist');
    assert.strictEqual(intentDoc.id, state.orderId, 'ID should match orderId');
    assert.strictEqual(intentDoc.status, 'completed', 'Intent status should be completed after webhook processing');
    assert.ok(intentDoc.metadata?.completed?.timestampUNIX > 0, 'Completed timestamp should be set');
  }));
});
