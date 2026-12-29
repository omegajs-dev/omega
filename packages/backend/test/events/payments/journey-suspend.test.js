/**
 * Test: Payment Journey - Suspend & Recover
 * Simulates: paid active → payment fails → suspended → payment succeeds → active again
 *
 * Uses test intent for initial subscription, then manual webhooks for suspend/recover
 * Product-agnostic: resolves the first paid product from config.payment.products
 */

const { subscriptionItems } = require('../../../dist/omega/libraries/payment/providers/test.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');
describe('Payment journey: paid → suspended → recovered via test provider', () => {
  const state = {};
  const step = steps();

  test('setup-paid-subscription', step(async (t) => {
    const { http, accounts, firestore, config, payments } = await emulator();
    const uid = accounts['journey-payments-suspend'].uid;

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

    // Create subscription via test intent
    const response = await http.as('journey-payments-suspend').post('omega/payments/intent', {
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
    assert.strictEqual(userDoc.subscription?.product?.id, paidProduct.id, `Should start as ${paidProduct.id}`);
    assert.strictEqual(userDoc.subscription?.status, 'active', 'Should be active');
    assert.strictEqual(userDoc.subscription?.payment?.orderId, state.orderId, 'Order ID should match intent');

    state.subscriptionId = userDoc.subscription.payment.resourceId;
  }));

  test('send-past-due-webhook', step(async () => {
    const { http, config, payments } = await emulator();
    state.eventId1 = `_test-evt-journey-suspend-fail-${Date.now()}`;

    const response = await http.as('none').post(`omega/payments/webhook?provider=test&key=${config.webhookKey}`, {
      id: state.eventId1,
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: state.subscriptionId,
          object: 'subscription',
          status: 'past_due',
          metadata: { uid: state.uid, orderId: state.orderId },
          cancel_at_period_end: false,
          canceled_at: null,
          start_date: Math.floor(Date.now() / 1000) - 86400 * 60,
          trial_start: null,
          trial_end: null,
          items: subscriptionItems({
            product: payments.stripeProductIds[state.paidProductId],
            interval: state.product.interval,
            periodStart:Math.floor(Date.now() / 1000) - 86400 * 29,
            periodEnd:Math.floor(Date.now() / 1000) + 86400,
          }),
        },
      },
    });

    assertSuccess(response, 'Webhook should be accepted');
  }));

  test('subscription-suspended', step(async (t) => {
    const { firestore } = await emulator();
    await t.waitFor(async () => {
      const doc = await firestore.get(`payments-webhooks/${state.eventId1}`);
      assert.ok(doc?.status === 'completed');
    }, { timeout: 15000, interval: 500 });

    const webhookDoc = await firestore.get(`payments-webhooks/${state.eventId1}`);
    assert.strictEqual(webhookDoc.transition, 'payment-failed', 'Transition should be payment-failed');

    const userDoc = await firestore.get(`users/${state.uid}`);

    assert.strictEqual(userDoc.subscription.status, 'suspended', 'Status should be suspended');
    assert.strictEqual(userDoc.subscription.product.id, state.paidProductId, `Product should still be ${state.paidProductId}`);
  }));

  test('send-recovery-webhook', step(async () => {
    const { http, config, payments } = await emulator();
    const futureDate = new Date();
    futureDate.setMonth(futureDate.getMonth() + 1);

    state.eventId2 = `_test-evt-journey-suspend-recover-${Date.now()}`;

    const response = await http.as('none').post(`omega/payments/webhook?provider=test&key=${config.webhookKey}`, {
      id: state.eventId2,
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: state.subscriptionId,
          object: 'subscription',
          status: 'active',
          metadata: { uid: state.uid, orderId: state.orderId },
          cancel_at_period_end: false,
          canceled_at: null,
          start_date: Math.floor(Date.now() / 1000) - 86400 * 60,
          trial_start: null,
          trial_end: null,
          items: subscriptionItems({
            product: payments.stripeProductIds[state.paidProductId],
            interval: state.product.interval,
            periodStart:Math.floor(Date.now() / 1000),
            periodEnd:Math.floor(futureDate.getTime() / 1000),
          }),
        },
      },
    });

    assertSuccess(response, 'Webhook should be accepted');
  }));

  test('subscription-recovered', step(async (t) => {
    const { firestore } = await emulator();
    await t.waitFor(async () => {
      const doc = await firestore.get(`payments-webhooks/${state.eventId2}`);
      assert.ok(doc?.status === 'completed');
    }, { timeout: 15000, interval: 500 });

    const webhookDoc = await firestore.get(`payments-webhooks/${state.eventId2}`);
    assert.strictEqual(webhookDoc.transition, 'payment-recovered', 'Transition should be payment-recovered');

    const userDoc = await firestore.get(`users/${state.uid}`);

    assert.strictEqual(userDoc.subscription.status, 'active', 'Status should be active again');
    assert.strictEqual(userDoc.subscription.product.id, state.paidProductId, `Product should still be ${state.paidProductId}`);
  }));

  test('order-doc-verified', step(async () => {
    const { firestore } = await emulator();
    const orderDoc = await firestore.get(`payments-orders/${state.orderId}`);

    assert.ok(orderDoc, 'Order doc should exist');
    assert.strictEqual(orderDoc.type, 'subscription', 'Type should be subscription');
    assert.strictEqual(orderDoc.owner, state.uid, 'Owner should match');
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
