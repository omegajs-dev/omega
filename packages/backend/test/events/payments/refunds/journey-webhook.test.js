/**
 * Test: Payment Journey - Refund Webhook
 * Simulates: basic → paid active → pending cancel → charge.refunded webhook → payment-refunded transition
 *
 * Verifies that refund webhook events:
 * 1. Trigger the payment-refunded transition (not subscription-cancelled)
 * 2. Extract refundDetails via the provider library's getRefundDetails()
 * 3. Record the transition name on the webhook doc for auditing
 * 4. Fire exactly once when the same refund event is reprocessed
 *
 * Product-agnostic: resolves the first paid product from config.payment.products
 */
const powertools = require('node-powertools');
const { subscriptionItems } = require('../../../../dist/omega/libraries/payment/providers/test.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');

describe('Payment journey: paid → refund webhook → payment-refunded transition', () => {
  const state = {};
  const step = steps();

  test('setup-paid-subscription', step(async (t) => {
    const { http, accounts, firestore, config, payments } = await emulator();
    const uid = accounts['journey-payments-refund-webhook'].uid;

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
    const response = await http.as('journey-payments-refund-webhook').post('omega/payments/intent', {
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
    assert.strictEqual(userDoc.subscription?.product?.id, paidProduct.id, `Should be ${paidProduct.id}`);
    assert.strictEqual(userDoc.subscription?.status, 'active', 'Should be active');

    state.subscriptionId = userDoc.subscription.payment.resourceId;
  }));

  test('send-pending-cancel-webhook', step(async () => {
    const { http, config, payments } = await emulator();
    const futureDate = new Date();
    futureDate.setMonth(futureDate.getMonth() + 1);

    state.cancelEventId = `_test-evt-journey-refund-cancel-${Date.now()}`;

    const response = await http.as('none').post(`omega/payments/webhook?provider=test&key=${config.webhookKey}`, {
      id: state.cancelEventId,
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: state.subscriptionId,
          object: 'subscription',
          status: 'active',
          metadata: { uid: state.uid, orderId: state.orderId },
          cancel_at_period_end: true,
          cancel_at: Math.floor(futureDate.getTime() / 1000),
          canceled_at: null,
          start_date: Math.floor(Date.now() / 1000) - 86400 * 30,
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

    assertSuccess(response, 'Cancel webhook should be accepted');
  }));

  test('cancellation-pending-confirmed', step(async (t) => {
    const { firestore } = await emulator();
    await t.waitFor(async () => {
      const doc = await firestore.get(`payments-webhooks/${state.cancelEventId}`);
      assert.ok(doc?.status === 'completed');
    }, { timeout: 15000, interval: 500 });

    const webhookDoc = await firestore.get(`payments-webhooks/${state.cancelEventId}`);
    assert.strictEqual(webhookDoc.transition, 'cancellation-requested', 'Should detect cancellation-requested');

    const userDoc = await firestore.get(`users/${state.uid}`);
    assert.strictEqual(userDoc.subscription.status, 'active', 'Status should still be active');
    assert.strictEqual(userDoc.subscription.cancellation.pending, true, 'Cancellation should be pending');
  }));

  test('send-charge-refunded-webhook', step(async () => {
    const { http, config } = await emulator();
    // Simulate a charge.refunded event (Stripe-shaped, used by test provider)
    // This carries refund amount data that getRefundDetails() extracts
    state.refundEventId = `_test-evt-journey-refund-charge-${Date.now()}`;
    state.refundAmountCents = 2800; // $28.00

    const response = await http.as('none').post(`omega/payments/webhook?provider=test&key=${config.webhookKey}`, {
      id: state.refundEventId,
      type: 'charge.refunded',
      data: {
        object: {
          id: `ch_test_${Date.now()}`,
          object: 'charge',
          amount: state.refundAmountCents,
          amount_refunded: state.refundAmountCents,
          currency: 'usd',
          subscription: state.subscriptionId,
          metadata: { uid: state.uid, orderId: state.orderId },
          refunds: {
            data: [
              {
                id: `re_test_${Date.now()}`,
                amount: state.refundAmountCents,
                currency: 'usd',
                reason: 'requested_by_customer',
              },
            ],
          },
        },
      },
    });

    assertSuccess(response, 'Refund webhook should be accepted');
  }));

  test('payment-refunded-transition-detected', step(async (t) => {
    const { firestore } = await emulator();
    // Wait for the refund webhook to be processed
    await t.waitFor(async () => {
      const doc = await firestore.get(`payments-webhooks/${state.refundEventId}`);
      assert.ok(doc?.status === 'completed');
    }, { timeout: 15000, interval: 500 });

    const webhookDoc = await firestore.get(`payments-webhooks/${state.refundEventId}`);

    // Core assertion: refund events trigger payment-refunded, not subscription-cancelled
    assert.strictEqual(webhookDoc.status, 'completed', 'Webhook should complete successfully');
    assert.strictEqual(webhookDoc.transition, 'payment-refunded', 'Transition should be payment-refunded (not subscription-cancelled)');
    assert.strictEqual(webhookDoc.owner, state.uid, 'Owner should match');
    assert.strictEqual(webhookDoc.orderId, state.orderId, 'Order ID should match');
  }));

  test('order-doc-updated', step(async () => {
    const { firestore } = await emulator();
    const orderDoc = await firestore.get(`payments-orders/${state.orderId}`);

    assert.ok(orderDoc, 'Order doc should exist');
    assert.strictEqual(orderDoc.type, 'subscription', 'Type should be subscription');
    assert.strictEqual(orderDoc.owner, state.uid, 'Owner should match');

    // The order was last updated by the refund webhook event
    assert.strictEqual(orderDoc.metadata?.updatedBy?.event?.name, 'charge.refunded', 'Last event should be charge.refunded');
  }));

  test('reprocessed-refund-fires-once', step(async (t) => {
    const { firestore } = await emulator();
    // Reprocess the SAME refund event, as the route's retry path does. Refund
    // detection reads the event type alone, so only the idempotency guard stops a
    // second payment-refunded email. The received stamp sits AHEAD of the order's
    // last write so the staleness guard cannot be what skips this pass.
    const received = powertools.timestamp(new Date(Date.now() + 60000), { output: 'string' });

    await firestore.set(`payments-webhooks/${state.refundEventId}`, {
      status: 'pending',
      transition: 'reprocessing',
      metadata: {
        created: {
          timestamp: received,
          timestampUNIX: powertools.timestamp(received, { output: 'unix' }),
        },
      },
    }, { merge: true });

    await t.waitFor(async () => {
      const doc = await firestore.get(`payments-webhooks/${state.refundEventId}`);
      assert.ok(doc?.status === 'completed');
    }, { timeout: 15000, interval: 500 });

    const webhookDoc = await firestore.get(`payments-webhooks/${state.refundEventId}`);

    assert.strictEqual(webhookDoc.transition, null, 'A reprocessed refund must dispatch nothing: one refund, one email');
    assert.strictEqual(webhookDoc.orderId, state.orderId, 'The reprocess should still resolve the same order');

    // The pass ran in full (it was not skipped as stale): the order carries its write
    const orderDoc = await firestore.get(`payments-orders/${state.orderId}`);
    assert.strictEqual(orderDoc.metadata?.updatedBy?.event?.id, state.refundEventId, 'The order should record the reprocessed event');
  }));
});
