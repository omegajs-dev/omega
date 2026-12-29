/**
 * Test: Payment Journey - One-Time Payment Failure
 * Simulates: invoice.payment_failed for a non-subscription invoice → purchase-failed transition
 *
 * This verifies the webhook routing for one-time invoice failures:
 * invoice.payment_failed with no subscription billing_reason → category: 'one-time'
 *
 * Uses the journey-payments-one-time account (one-time events don't modify subscription state)
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');
describe('Payment journey: one-time invoice.payment_failed → purchase-failed', () => {
  const state = {};
  const step = steps();

  test('resolve-one-time-product', step(async (t) => {
    const { accounts, config } = await emulator();
    const uid = accounts['journey-payments-one-time'].uid;

    // Resolve first one-time product from config. If none configured, skip the
    // entire journey: this is a config-gap, not a code failure.
    const oneTimeProduct = config.payment.products.find(p => p.type === 'one-time' && p.unitAmount?.once);
    if (!oneTimeProduct) {
      return t.skip('No one-time product configured in this brand');
    }

    state.uid = uid;
    state.productId = oneTimeProduct.id;
  }));

  test('send-one-time-payment-failed', step(async () => {
    const { http, config } = await emulator();
    state.eventId = `_test-evt-journey-onetime-fail-${Date.now()}`;
    state.invoiceId = `_test-inv-onetime-fail-${Date.now()}`;
    state.orderId = `0000-0000-0000`; // Fake orderId for test

    // Send invoice.payment_failed with a non-subscription billing reason
    // This routes to category: 'one-time' in the webhook parser
    const response = await http.as('none').post(`omega/payments/webhook?provider=test&key=${config.webhookKey}`, {
      id: state.eventId,
      type: 'invoice.payment_failed',
      data: {
        object: {
          id: state.invoiceId,
          object: 'invoice',
          billing_reason: 'manual',
          amount_due: 999,
          amount_paid: 0,
          status: 'open',
          metadata: {
            uid: state.uid,
            orderId: state.orderId,
            productId: state.productId,
          },
        },
      },
    });

    assertSuccess(response, 'Webhook should be accepted');
  }));

  test('webhook-categorized-as-one-time', step(async (t) => {
    const { firestore } = await emulator();
    await t.waitFor(async () => {
      const doc = await firestore.get(`payments-webhooks/${state.eventId}`);
      assert.ok(doc?.status === 'completed' || doc?.status === 'failed');
    }, { timeout: 15000, interval: 500 });

    const webhookDoc = await firestore.get(`payments-webhooks/${state.eventId}`);
    assert.ok(webhookDoc, 'Webhook doc should exist');
    assert.strictEqual(webhookDoc.event?.category, 'one-time', 'Category should be one-time');
    assert.strictEqual(webhookDoc.event?.resourceType, 'invoice', 'Resource type should be invoice');
    assert.strictEqual(webhookDoc.transition, 'purchase-failed', 'Transition should be purchase-failed');
  }));

  test('order-doc-created-with-failure', step(async () => {
    const { firestore } = await emulator();
    const orderDoc = await firestore.get(`payments-orders/${state.orderId}`);

    assert.ok(orderDoc, 'Order doc should exist');
    assert.strictEqual(orderDoc.type, 'one-time', 'Type should be one-time');
    assert.strictEqual(orderDoc.owner, state.uid, 'Owner should match');
    assert.strictEqual(orderDoc.provider, 'test', 'Provider should be test');
    assert.notStrictEqual(orderDoc.requests, undefined, 'requests field should exist');
    assert.strictEqual(orderDoc.requests.cancellation, null, 'requests.cancellation should be null');
    assert.strictEqual(orderDoc.requests.refund, null, 'requests.refund should be null');
  }));

  test('subscription-unchanged', step(async () => {
    const { firestore } = await emulator();
    // One-time payment failures must NOT modify subscription state
    const userDoc = await firestore.get(`users/${state.uid}`);

    assert.strictEqual(userDoc.subscription?.product?.id, 'basic', 'Subscription should remain basic after one-time failure');
  }));
});
