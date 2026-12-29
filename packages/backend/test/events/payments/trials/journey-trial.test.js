/**
 * Test: Payment Journey - Trial
 * Simulates: basic user → trial activation via test intent → trial ends → active paid
 *
 * Uses the test provider for initial trial, then manual webhook for trial-to-active
 * Product-agnostic: resolves the first paid product from config.payment.products
 */

const { subscriptionItems } = require('../../../../dist/omega/libraries/payment/providers/test.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');
describe('Payment journey: basic → trial → active paid via test provider', () => {
  const state = {};
  const step = steps();

  test('verify-starts-as-basic', step(async (t) => {
    const { accounts, firestore, config, payments } = await emulator();
    const uid = accounts['journey-payments-trial'].uid;
    const userDoc = await firestore.get(`users/${uid}`);

    assert.ok(userDoc, 'User doc should exist');
    assert.strictEqual(userDoc.subscription?.product?.id, 'basic', 'Should start as basic');
    assert.strictEqual(userDoc.subscription?.trial?.claimed, false, 'Trial should not be claimed');

    // Resolve the first paid product WITH a trial. The test provider only
    // trials when product.trial.days > 0, so a brand with every trial at 0 has
    // nothing to exercise: skip the journey. A config-gap, not a code failure,
    // mirroring journey-cancel.test.js.
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount && p.trial?.days);
    if (!paidProduct) {
      return t.skip('No paid product with trial configured in this brand');
    }

    state.uid = uid;
    state.paidProductId = paidProduct.id;
    state.product = payments.products[paidProduct.id];
  }));

  test('create-trial-intent', step(async () => {
    const { http } = await emulator();
    const response = await http.as('journey-payments-trial').post('omega/payments/intent', {
      provider: 'test',
      productId: state.paidProductId,
      frequency: state.product.frequency,
      trial: true,
    });

    assertSuccess(response, 'Intent should succeed');
    assert.ok(response.data.id, 'Should return intent ID');
    assert.ok(response.data.orderId, 'Should return orderId');

    state.intentId = response.data.id;
    state.orderId = response.data.orderId;

    // Derive webhook event ID from intent ID (same timestamp)
    state.eventId = response.data.id.replace('_test-cs-', '_test-evt-');
  }));

  test('trial-activated', step(async (t) => {
    const { firestore } = await emulator();
    // Poll until trial subscription appears
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${state.uid}`);
      assert.ok(userDoc?.subscription?.trial?.claimed === true);
    }, { timeout: 15000, interval: 500 });

    const userDoc = await firestore.get(`users/${state.uid}`);

    assert.strictEqual(userDoc.subscription.product.id, state.paidProductId, `Product should be ${state.paidProductId}`);
    assert.strictEqual(userDoc.subscription.status, 'active', 'Status should be active');
    assert.strictEqual(userDoc.subscription.trial.claimed, true, 'Trial should be claimed');
    assert.strictEqual(userDoc.subscription.payment.orderId, state.orderId, 'Order ID should match intent');

    state.subscriptionId = userDoc.subscription.payment.resourceId;

    // Verify the auto-fired webhook triggered new-subscription (trial is a property, not a separate transition)
    const webhookDoc = await firestore.get(`payments-webhooks/${state.eventId}`);
    assert.ok(webhookDoc, 'Webhook doc should exist');
    assert.strictEqual(webhookDoc.transition, 'new-subscription', 'Transition should be new-subscription (trial detected inside handler)');
    assert.strictEqual(webhookDoc.orderId, state.orderId, 'Webhook doc orderId should match intent');
  }));

  test('intent-doc-completed', step(async () => {
    const { firestore } = await emulator();
    const intentDoc = await firestore.get(`payments-intents/${state.orderId}`);

    assert.ok(intentDoc, 'Intent doc should exist');
    assert.strictEqual(intentDoc.id, state.orderId, 'ID should match orderId');
    assert.strictEqual(intentDoc.status, 'completed', 'Intent status should be completed after webhook processing');
    assert.ok(intentDoc.metadata?.completed?.timestampUNIX > 0, 'Completed timestamp should be set');
  }));

  test('order-doc-created', step(async () => {
    const { firestore } = await emulator();
    const orderDoc = await firestore.get(`payments-orders/${state.orderId}`);

    assert.ok(orderDoc, 'Order doc should exist');
    assert.strictEqual(orderDoc.id, state.orderId, 'ID should match orderId');
    assert.strictEqual(orderDoc.type, 'subscription', 'Type should be subscription');
    assert.strictEqual(orderDoc.owner, state.uid, 'Owner should match');
    assert.strictEqual(orderDoc.unified.product.id, state.paidProductId, `Product should be ${state.paidProductId}`);
    assert.strictEqual(orderDoc.unified.trial.claimed, true, 'Trial should be claimed');
    assert.notStrictEqual(orderDoc.requests, undefined, 'requests field should exist');
    assert.strictEqual(orderDoc.requests.cancellation, null, 'requests.cancellation should be null');
    assert.strictEqual(orderDoc.requests.refund, null, 'requests.refund should be null');
  }));

  test('send-trial-to-active-webhook', step(async () => {
    const { http, config, payments } = await emulator();
    const futureDate = new Date();
    futureDate.setMonth(futureDate.getMonth() + 1);

    state.eventId2 = `_test-evt-journey-trial-active-${Date.now()}`;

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
          start_date: Math.floor(Date.now() / 1000) - 86400 * 14,
          trial_start: Math.floor(Date.now() / 1000) - 86400 * 14,
          trial_end: Math.floor(Date.now() / 1000),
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

  test('trial-transitioned-to-active', step(async (t) => {
    const { firestore } = await emulator();
    await t.waitFor(async () => {
      const doc = await firestore.get(`payments-webhooks/${state.eventId2}`);
      assert.ok(doc?.status === 'completed');
    }, { timeout: 15000, interval: 500 });

    // Trial → active paid is the same status/product, so no transition fires
    const webhookDoc = await firestore.get(`payments-webhooks/${state.eventId2}`);
    assert.strictEqual(webhookDoc.transition, null, 'No transition (same status/product, trial already claimed)');

    const userDoc = await firestore.get(`users/${state.uid}`);

    assert.strictEqual(userDoc.subscription.product.id, state.paidProductId, `Product should be ${state.paidProductId}`);
    assert.strictEqual(userDoc.subscription.status, 'active', 'Status should be active');
    assert.strictEqual(userDoc.subscription.trial.claimed, true, 'Trial should remain claimed (historical)');
    assert.strictEqual(userDoc.subscription.payment.frequency, state.product.frequency, `Frequency should be ${state.product.frequency}`);
  }));
});
