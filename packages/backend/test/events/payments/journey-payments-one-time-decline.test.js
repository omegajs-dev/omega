/**
 * Test: Payment Journey - Declined Checkout (one-time)
 * Simulates: POST /payments/intent { simulate: 'decline' } on a one-time product
 *            → invoice.payment_failed (billing_reason: manual) → purchase-failed
 *
 * Unlike journey-payments-one-time-failure (which posts the failed invoice straight
 * to the webhook route), this journey reaches the decline THROUGH checkout.
 *
 * A one-time decline touches NO subscription state: the only residue is the failed
 * purchase's own order + intent docs.
 *
 * Uses the journey-payments-one-time account (one-time events don't modify
 * subscription state, so the one-time journeys share it).
 */
const { User } = require('../../../dist/omega/helpers/account.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');

describe('Payment journey: declined one-time checkout → purchase-failed, user untouched', () => {
  const state = {};
  const step = steps();

  test('declined-checkout-accepted', step(async (t) => {
    const { http, accounts, firestore, config } = await emulator();
    const uid = accounts['journey-payments-one-time'].uid;

    // Resolve first one-time product from config. If none configured, skip the
    // entire journey: this is a config-gap, not a code failure.
    const oneTimeProduct = config.payment.products.find(p => p.type === 'one-time' && p.prices?.once);
    if (!oneTimeProduct) {
      return t.skip('No one-time product configured in this brand');
    }

    state.uid = uid;
    state.productId = oneTimeProduct.id;

    // Snapshot the subscription so the "untouched" assertion compares against
    // whatever this shared account looked like going in
    const before = await firestore.get(`users/${uid}`);
    state.subscriptionBefore = before?.subscription || null;

    const response = await http.as('journey-payments-one-time').post('omega/payments/intent', {
      provider: 'test',
      productId: oneTimeProduct.id,
      simulate: 'decline',
    });

    assertSuccess(response, 'Intent should succeed: the checkout starts, the payment is what fails');
    state.orderId = response.data.orderId;
  }));

  test('purchase-failed-transition-detected', step(async (t) => {
    const { firestore } = await emulator();
    const snapshot = await t.waitFor(async () => {
      const query = await firestore.collection('payments-webhooks')
        .where('orderId', '==', state.orderId)
        .limit(1)
        .get();

      assert.ok(!query.empty, 'the webhook doc is written');

      const status = query.docs[0].data().status;
      assert.ok(status === 'completed' || status === 'failed', `the webhook settles, got ${status}`);
      return query;
    }, { timeout: 20000, interval: 500 });

    const webhookDoc = snapshot.docs[0].data();

    assert.strictEqual(webhookDoc.status, 'completed', 'Failed-invoice webhook should process cleanly');
    assert.strictEqual(webhookDoc.event.type, 'invoice.payment_failed', 'A declined one-time checkout fires the failed invoice');
    assert.strictEqual(webhookDoc.event.category, 'one-time', 'Category should be one-time');
    assert.strictEqual(webhookDoc.event.resourceType, 'invoice', 'Resource type should be invoice');
    assert.strictEqual(webhookDoc.transition, 'purchase-failed', 'Transition should be purchase-failed');
  }));

  test('order-doc-records-the-failed-purchase', step(async () => {
    const { firestore } = await emulator();
    const orderDoc = await firestore.get(`payments-orders/${state.orderId}`);

    assert.ok(orderDoc, 'Order doc should exist');
    assert.strictEqual(orderDoc.type, 'one-time', 'Type should be one-time');
    assert.strictEqual(orderDoc.owner, state.uid, 'Owner should match');
    assert.strictEqual(orderDoc.provider, 'test', 'Provider should be test');
    assert.strictEqual(orderDoc.productId, state.productId, 'Order should name the attempted product');
    assert.notStrictEqual(orderDoc.unified.status, 'completed', 'The purchase must not read as completed');
  }));

  test('intent-doc-reflects-webhook-outcome', step(async () => {
    const { firestore } = await emulator();
    const intentDoc = await firestore.get(`payments-intents/${state.orderId}`);

    assert.ok(intentDoc, 'Intent doc should exist');
    assert.strictEqual(intentDoc.type, 'one-time', 'Type should be one-time');

    // 'completed' means the PIPELINE completed, not that the payment succeeded:
    // the intent sync is outcome-blind.
    assert.strictEqual(intentDoc.status, 'completed', 'Intent status tracks webhook processing, not payment outcome');
    assert.strictEqual(intentDoc.simulate, undefined, 'simulate is request-only: never persisted');
  }));

  test('user-untouched', step(async () => {
    const { firestore } = await emulator();
    const userDoc = await firestore.get(`users/${state.uid}`);

    assert.deepStrictEqual(userDoc.subscription, state.subscriptionBefore, 'A one-time decline must leave subscription state exactly as it was');

    const resolved = new User(userDoc);
    assert.strictEqual(resolved.active, false, 'The account keeps its (free) access level');
  }));
});
