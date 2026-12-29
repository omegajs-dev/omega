/**
 * Test: Payment Journey - One-Time Purchase Refunded
 * Simulates: user → test intent (one-time product) → purchase-completed → POST /payments/refund
 *            → charge.refunded webhook → purchase-refunded
 *
 * The refund of a one-time purchase is its own path end to end: the subject is
 * the `payments-orders` doc (a one-time purchase never touches the user doc), the
 * provider refunds the payment behind that order, and the resulting
 * `charge.refunded` webhook carries no subscription: so it is categorized
 * one-time and fires purchase-refunded. Needs a 'one-time' product in config.
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');

describe('Payment journey: one-time purchase → refund endpoint → purchase-refunded', () => {
  const state = {};
  const step = steps();

  test('resolve-one-time-product', step(async (t) => {
    const { accounts, firestore, config } = await emulator();
    const uid = accounts['journey-payments-one-time-refund'].uid;
    const userDoc = await firestore.get(`users/${uid}`);

    assert.ok(userDoc, 'User doc should exist');

    // Resolve first one-time product from config. If the brand has none configured,
    // skip the entire journey: this is a config-gap, not a code failure.
    const oneTimeProduct = config.payment.products.find(p => p.type === 'one-time' && p.unitAmount?.once);
    if (!oneTimeProduct) {
      return t.skip('No one-time product configured in this brand');
    }

    state.uid = uid;
    state.productId = oneTimeProduct.id;
    state.unitAmount = oneTimeProduct.unitAmount.once;

    // Snapshot subscription before the purchase: a one-time refund must not touch it
    state.subscriptionBefore = userDoc.subscription || null;
  }));

  test('buy-the-one-time-product', step(async (t) => {
    const { http, firestore } = await emulator();
    const response = await http.as('journey-payments-one-time-refund').post('omega/payments/intent', {
      provider: 'test',
      productId: state.productId,
    });

    assertSuccess(response, 'Intent should succeed');

    state.orderId = response.data.orderId;
    state.purchaseEventId = response.data.id.replace('_test-cs-', '_test-evt-');

    await t.waitFor(async () => {
      const doc = await firestore.get(`payments-webhooks/${state.purchaseEventId}`);
      assert.ok(doc?.status === 'completed');
    }, { timeout: 15000, interval: 500 });

    const orderDoc = await firestore.get(`payments-orders/${state.orderId}`);

    assert.ok(orderDoc, 'Order doc should exist');
    assert.strictEqual(orderDoc.type, 'one-time', 'Type should be one-time');
    assert.strictEqual(orderDoc.requests.refund, null, 'The purchase should start un-refunded');

    // What the purchase IS, before any refund touches it: the refund updates
    // this record, it never redefines it
    state.purchase = {
      productId: orderDoc.productId,
      productName: orderDoc.unified?.product?.name,
      unitAmount: orderDoc.unified?.payment?.unitAmount,
      currency: orderDoc.unified?.payment?.currency,
      resourceId: orderDoc.resourceId,
      paymentResourceId: orderDoc.unified?.payment?.resourceId,
    };

    assert.strictEqual(state.purchase.productId, state.productId, 'The purchase should record the product bought');
    assert.deepStrictEqual([state.purchase.unitAmount, state.purchase.currency], [state.unitAmount, 'USD'], 'The purchase should record what it cost');
  }));

  test('refund-the-purchase', step(async () => {
    const { http } = await emulator();
    const response = await http.as('journey-payments-one-time-refund').post('omega/payments/refund', {
      confirmed: true,
      reason: 'Bought the wrong thing',
      feedback: 'Testing the one-time refund flow',
      orderId: state.orderId,
    });

    assertSuccess(response, 'Refund should succeed');
    assert.ok(response.data.success, 'Should return success: true');
    assert.ok(response.data.refund, 'Should return refund details');
    assert.deepStrictEqual([response.data.refund.unitAmount, response.data.refund.currency], [state.unitAmount, 'USD'], 'A one-time purchase refunds its full price');
    assert.strictEqual(response.data.refund.full, true, 'A one-time refund is always full: there is no period to prorate');
  }));

  test('refund-request-stored-on-the-order', step(async () => {
    const { firestore } = await emulator();
    const orderDoc = await firestore.get(`payments-orders/${state.orderId}`);

    assert.ok(orderDoc.requests?.refund, 'The refund request should be stored on the order');
    assert.strictEqual(orderDoc.requests.refund.reason, 'Bought the wrong thing', 'The reason should be stored');
    assert.strictEqual(orderDoc.requests.refund.feedback, 'Testing the one-time refund flow', 'The feedback should be stored');
    assert.strictEqual(orderDoc.requests.refund.full, true, 'The stored request should record a full refund');
    assert.deepStrictEqual([orderDoc.requests.refund.unitAmount, orderDoc.requests.refund.currency], [state.unitAmount, 'USD'], 'And what the provider gave back');
    assert.ok(orderDoc.requests.refund.date?.timestampUNIX > 0, 'The refund date should be stamped');
  }));

  test('refund-webhook-fires-purchase-refunded', step(async (t) => {
    const { firestore } = await emulator();
    // The test provider writes the synthetic charge.refunded doc itself, so its
    // event id is not knowable here: find it by owner + event type.
    const webhookDoc = await t.waitFor(async () => {
      const snapshot = await firestore.collection('payments-webhooks')
        .where('owner', '==', state.uid)
        .where('event.type', '==', 'charge.refunded')
        .get();

      const doc = snapshot.docs.map(d => ({ ...d.data(), eventId: d.id })).find(d => d.status === 'completed' || d.status === 'failed');
      assert.ok(doc, 'the charge.refunded webhook settles');
      return doc;
    }, { timeout: 15000, interval: 500 });

    state.refundEventId = webhookDoc.eventId;

    assert.strictEqual(webhookDoc.status, 'completed', `The refund webhook should complete (error: ${webhookDoc.error || 'none'})`);
    assert.strictEqual(webhookDoc.event.category, 'one-time', 'A refund with no subscription is a one-time event');
    assert.strictEqual(webhookDoc.transition, 'purchase-refunded', 'Transition should be purchase-refunded');
    assert.strictEqual(webhookDoc.orderId, state.orderId, 'The refund should resolve back to the order it refunded');
  }));

  test('the-purchase-record-survives-the-refund', step(async () => {
    const { firestore } = await emulator();
    // The refund event carries only the CHARGE, which names no product and no
    // price: the order must keep what the buyer bought, never be re-derived
    // from the charge (product=unknown, price=0, the charge id as resourceId).
    const orderDoc = await firestore.get(`payments-orders/${state.orderId}`);

    assert.strictEqual(orderDoc.productId, state.purchase.productId, 'The refunded order should still name the product bought');
    assert.strictEqual(orderDoc.unified.product.id, state.purchase.productId, 'The unified product should survive the refund');
    assert.strictEqual(orderDoc.unified.product.name, state.purchase.productName, 'The product name should survive the refund');
    assert.deepStrictEqual([orderDoc.unified.payment.unitAmount, orderDoc.unified.payment.currency], [state.purchase.unitAmount, state.purchase.currency], 'The price paid should survive the refund');
    assert.strictEqual(orderDoc.resourceId, state.purchase.resourceId, 'The order should still point at the checkout resource, not the charge');
    assert.strictEqual(orderDoc.unified.payment.resourceId, state.purchase.paymentResourceId, 'The unified payment resource should still be the checkout resource');

    // What the refund DOES change: the outcome
    assert.strictEqual(orderDoc.unified.status, 'refunded', 'The purchase should now read as refunded');
    assert.strictEqual(orderDoc.unified.payment.refund.unitAmount, state.unitAmount, 'The refunded amount should be recorded on the order');
    assert.strictEqual(orderDoc.unified.payment.refund.currency, 'USD', 'The refunded currency should be recorded');
    assert.ok(orderDoc.unified.payment.refund.date?.timestampUNIX > 0, 'The refund should be dated');
    assert.deepStrictEqual(orderDoc.unified.payment.updatedBy.event, { name: 'charge.refunded', id: state.refundEventId }, 'The order was last written by the refund event');

    // The endpoint's own record is untouched by the webhook that followed it
    assert.strictEqual(orderDoc.requests.refund.reason, 'Bought the wrong thing', 'The refund request should still be on the order');
  }));

  test('subscription-unchanged', step(async () => {
    const { firestore } = await emulator();
    // A one-time refund must NOT modify users/{uid}.subscription
    const userDoc = await firestore.get(`users/${state.uid}`);
    const subAfter = userDoc.subscription || null;

    assert.strictEqual(subAfter?.product?.id, state.subscriptionBefore?.product?.id, 'Subscription product should be unchanged after a one-time refund');
    assert.strictEqual(subAfter?.status, state.subscriptionBefore?.status, 'Subscription status should be unchanged after a one-time refund');
  }));
});
