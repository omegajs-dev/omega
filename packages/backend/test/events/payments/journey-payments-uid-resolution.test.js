/**
 * Test: Payment Journey - UID Resolution Fallback
 * Simulates: paid active subscription → webhook with uid OMITTED from metadata
 *
 * Verifies Fix 1: when a webhook event doesn't carry uid in metadata (like PayPal's
 * PAYMENT.SALE events), the pipeline resolves uid from the fetched resource using
 * library.getUid() and persists it on the webhook doc.
 *
 * Flow:
 * 1. Set up paid subscription via test intent (establishes payments-orders doc with resourceId)
 * 2. Send customer.subscription.updated webhook WITHOUT uid in metadata
 * 3. Verify: webhook completes (not fails), uid resolved, subscription updated
 *
 * Product-agnostic: resolves the first paid product from config.payment.products
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');
describe('Payment journey: webhook without uid → UID resolved from fetched resource', () => {
  const state = {};
  const step = steps();

  test('setup-paid-subscription', step(async (t) => {
    const { http, accounts, firestore, config, payments } = await emulator();
    const uid = accounts['journey-payments-uid-resolution'].uid;

    // Resolve a paid product with a monthly price. If the brand has none configured,
    // skip the entire journey: this is a config-gap, not a code failure.
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.prices?.monthly);
    if (!paidProduct) {
      return t.skip('No paid product with monthly price configured in this brand');
    }

    state.uid = uid;
    state.paidProductId = paidProduct.id;
    state.product = payments.products[paidProduct.id];
    // Create subscription via test intent
    const response = await http.as('journey-payments-uid-resolution').post('omega/payments/intent', {
      provider: 'test',
      productId: paidProduct.id,
      frequency: state.product.frequency,
    });
    assertSuccess(response, 'Intent should succeed');
    state.orderId = response.data.orderId;

    // Wait for subscription to activate
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${uid}`);
      assert.ok(userDoc?.subscription?.product?.id === paidProduct.id
        && userDoc?.subscription?.status === 'active');
    }, { timeout: 15000, interval: 500 });

    const userDoc = await firestore.get(`users/${uid}`);
    state.subscriptionId = userDoc.subscription.payment.resourceId;

    assert.ok(state.subscriptionId, 'Subscription resource ID should exist');
  }));

  test('send-webhook-without-uid', step(async () => {
    const { http, config, payments } = await emulator();
    // Send a subscription update webhook WITHOUT uid in metadata
    // The test provider's fetchResource() will look up payments-orders by resourceId
    // and reconstruct a Stripe-shaped subscription that includes metadata.uid
    // Then library.getUid() extracts uid from the fetched resource
    const futureDate = new Date();
    futureDate.setMonth(futureDate.getMonth() + 1);

    state.noUidEventId = `_test-evt-journey-uid-resolve-${Date.now()}`;

    const response = await http.as('none').post(`omega/payments/webhook?provider=test&key=${config.webhookKey}`, {
      id: state.noUidEventId,
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: state.subscriptionId,
          object: 'subscription',
          status: 'active',
          // NO metadata.uid: this is the key part of the test
          metadata: {},
          cancel_at_period_end: true,
          cancel_at: Math.floor(futureDate.getTime() / 1000),
          canceled_at: null,
          current_period_end: Math.floor(futureDate.getTime() / 1000),
          current_period_start: Math.floor(Date.now() / 1000),
          start_date: Math.floor(Date.now() / 1000) - 86400 * 30,
          trial_start: null,
          trial_end: null,
          plan: { product: payments.stripeProductIds[state.paidProductId], interval: state.product.interval },
        },
      },
    });

    assertSuccess(response, 'Webhook should be accepted (even without uid)');
  }));

  test('uid-resolved-and-webhook-completed', step(async (t) => {
    const { firestore } = await emulator();
    // Wait for the webhook to be processed
    await t.waitFor(async () => {
      const doc = await firestore.get(`payments-webhooks/${state.noUidEventId}`);
      assert.ok(doc?.status === 'completed' || doc?.status === 'failed');
    }, { timeout: 15000, interval: 500 });

    const webhookDoc = await firestore.get(`payments-webhooks/${state.noUidEventId}`);

    // Core assertions: UID was resolved from the fetched resource
    assert.strictEqual(webhookDoc.status, 'completed', 'Webhook should complete (not fail due to missing UID)');
    assert.strictEqual(webhookDoc.owner, state.uid, 'Owner should be resolved to the correct UID');
    assert.strictEqual(webhookDoc.orderId, state.orderId, 'Order ID should match');

    // Transition should be cancellation-requested (we sent cancel_at_period_end: true)
    assert.strictEqual(webhookDoc.transition, 'cancellation-requested', 'Transition should be cancellation-requested');
  }));

  test('subscription-updated-correctly', step(async () => {
    const { firestore } = await emulator();
    const userDoc = await firestore.get(`users/${state.uid}`);

    // The webhook should have updated the user doc even though uid wasn't in the webhook metadata
    assert.strictEqual(userDoc.subscription.status, 'active', 'Status should still be active');
    assert.strictEqual(userDoc.subscription.cancellation.pending, true, 'Cancellation should be pending');
    assert.strictEqual(userDoc.subscription.product.id, state.paidProductId, `Product should be ${state.paidProductId}`);
  }));
});
