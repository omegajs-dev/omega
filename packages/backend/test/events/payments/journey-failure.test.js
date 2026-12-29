/**
 * Test: Payment Journey - Invoice Payment Failure
 * Simulates: basic → paid subscription → invoice.payment_failed → suspended
 *
 * Unlike journey-suspend.test.js (which uses customer.subscription.updated with past_due),
 * this test uses the invoice.payment_failed event with billing_reason: subscription_cycle.
 * This verifies the new parseWebhook routing that determines category from invoice data.
 *
 * Product-agnostic: resolves the first paid product from config.payment.products
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');
describe('Payment journey: paid → invoice.payment_failed → suspended', () => {
  const state = {};
  const step = steps();

  test('setup-paid-subscription', step(async (t) => {
    const { http, accounts, firestore, config, payments } = await emulator();
    const uid = accounts['journey-payments-failure'].uid;

    // Resolve first paid subscription product. If the brand has none configured,
    // skip the entire journey: this is a config-gap, not a code failure.
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.type === 'subscription' && p.unitAmount);
    if (!paidProduct) {
      return t.skip('No paid subscription product configured in this brand');
    }

    state.uid = uid;
    state.paidProductId = paidProduct.id;
    state.product = payments.products[paidProduct.id];

    state.paidProductName = paidProduct.name;

    // Create subscription via test intent
    const response = await http.as('journey-payments-failure').post('omega/payments/intent', {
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

  test('send-invoice-payment-failed', step(async () => {
    const { http, config } = await emulator();
    state.eventId = `_test-evt-journey-failure-${Date.now()}`;

    // Send invoice.payment_failed with subscription billing reason
    // This tests the new parseWebhook routing: billing_reason=subscription_cycle → subscription category
    const response = await http.as('none').post(`omega/payments/webhook?provider=test&key=${config.webhookKey}`, {
      id: state.eventId,
      type: 'invoice.payment_failed',
      data: {
        object: {
          id: `in_test_failure_${Date.now()}`,
          object: 'invoice',
          billing_reason: 'subscription_cycle',
          amount_due: 999,
          amount_paid: 0,
          status: 'open',
          parent: {
            subscription_details: {
              subscription: state.subscriptionId,
              metadata: { uid: state.uid, orderId: state.orderId },
            },
            type: 'subscription_details',
          },
        },
      },
    });

    assertSuccess(response, 'Webhook should be accepted');
  }));

  test('verify-webhook-categorized-as-subscription', step(async (t) => {
    const { firestore } = await emulator();
    // Wait for webhook doc to be saved
    await t.waitFor(async () => {
      const doc = await firestore.get(`payments-webhooks/${state.eventId}`);
      assert.ok(doc?.status === 'completed' || doc?.status === 'failed');
    }, { timeout: 15000, interval: 500 });

    const webhookDoc = await firestore.get(`payments-webhooks/${state.eventId}`);
    assert.ok(webhookDoc, 'Webhook doc should exist');
    assert.strictEqual(webhookDoc.event?.category, 'subscription', 'Category should be subscription');
    assert.strictEqual(webhookDoc.event?.resourceType, 'subscription', 'Resource type should be subscription');
    assert.strictEqual(webhookDoc.event?.resourceId, state.subscriptionId, 'Resource ID should be subscription ID');
    assert.strictEqual(webhookDoc.transition, 'payment-failed', 'Transition should be payment-failed');
  }));

  test('subscription-suspended', step(async () => {
    const { firestore } = await emulator();
    const userDoc = await firestore.get(`users/${state.uid}`);

    assert.strictEqual(userDoc.subscription.status, 'suspended', 'Status should be suspended after payment failure');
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
    assert.strictEqual(intentDoc.status, 'completed', 'Intent status should be completed after initial webhook processing');
    assert.ok(intentDoc.metadata?.completed?.timestampUNIX > 0, 'Completed timestamp should be set');
  }));
});
