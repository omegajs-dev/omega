/**
 * Test: Payment Journey - Declined win-back
 * Simulates: fully cancelled paid subscriber → checkout with simulate: 'decline'
 *            → suspended
 *
 * A full cancellation leaves the PAID product id on the user doc, so a returning
 * subscriber whose payment DECLINES arrives as cancelled paid → suspended, which
 * must still detect a transition. The caller is this suite's own seeded persona,
 * its cancelled subscription a SHAPE this suite writes onto it; everything past
 * the handler is the real pipeline. Product-agnostic: the first paid product.
 */
const { buildUser, callHandler } = require('../../routes/payments/_route-harness.js');

const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../../dist/omega/routes/payments/intent/post.js'));
const assert = require('node:assert/strict');
const { describe, test, emulator, steps } = require('@omega.js/backend/test');

// The suite's own seeded persona ([#406](https://github.com/Omega-JS-Stack/omega/issues/406)):
// exclusive to this suite and declared in the seed roster, so the account it
// drives exists, auth user and doc in sync, before the run starts.
const PERSONA = 'journey-payments-winback-decline';
const RESOURCE_ID = 'sub_test_journey_winback_decline_cancelled';

describe('Payment journey: cancelled subscriber resubscribes and is declined → checkout-declined', () => {
  const state = {};
  const step = steps();

  test('setup-cancelled-subscriber', step(async (t) => {
    const { accounts, firestore, config } = await emulator();
    const paidProduct = (config.payment?.products || []).find((p) => p.id !== 'basic' && p.type === 'subscription' && p.prices);

    if (!paidProduct) {
      return t.skip('No paid subscription product configured in this brand');
    }

    const frequency = Object.keys(paidProduct.prices)[0];
    const nowUNIX = Math.floor(Date.now() / 1000);
    const cancelledUNIX = nowUNIX - (7 * 86400);
    const startUNIX = nowUNIX - (365 * 86400);

    state.uid = accounts[PERSONA].uid;
    state.email = accounts[PERSONA].email;
    state.productId = paidProduct.id;
    state.frequency = frequency;

    // The starting state: cancelled outright a week ago, still carrying the paid
    // product id: what subscription-cancelled leaves behind.
    state.subscription = {
      product: { id: paidProduct.id, name: paidProduct.name || paidProduct.id },
      status: 'cancelled',
      expires: { timestamp: new Date(cancelledUNIX * 1000).toISOString(), timestampUNIX: cancelledUNIX },
      trial: { claimed: false },
      cancellation: {
        pending: false,
        date: { timestamp: new Date(cancelledUNIX * 1000).toISOString(), timestampUNIX: cancelledUNIX },
      },
      payment: {
        provider: 'test',
        orderId: null,
        resourceId: RESOURCE_ID,
        frequency: frequency,
        price: paidProduct.prices[frequency],
        startDate: { timestamp: new Date(startUNIX * 1000).toISOString(), timestampUNIX: startUNIX },
      },
    };

    // The pipeline reads users/{uid} for its BEFORE state, so the doc has to be
    // the real record the transition is detected against.
    await firestore.set(`users/${state.uid}`, {
      auth: { uid: state.uid, email: state.email },
      roles: {},
      subscription: state.subscription,
    }, { merge: true });

    const userDoc = await firestore.get(`users/${state.uid}`);
    assert.strictEqual(userDoc.subscription.status, 'cancelled', 'Should start cancelled');
    assert.strictEqual(userDoc.subscription.product.id, state.productId, 'Should still carry the paid product id');
  }));

  test('resubscribe-through-a-declining-checkout', step(async () => {
    const { omega } = await emulator();
    const user = buildUser({
      auth: { uid: state.uid, email: state.email },
      roles: {},
      subscription: state.subscription,
    });

    const sent = await callHandler({
      omega,
      handler,
      functionName: 'payments-intent',
      user,
      data: {
        provider: 'test',
        productId: state.productId,
        frequency: state.frequency,
        trial: false,
        verification: {},
        attribution: {},
        trackingConsent: null,
        discount: null,
        supplemental: {},
        simulate: 'decline',
      },
    });

    assert.strictEqual(sent.code, 200, `The checkout starts: the payment is what fails, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.ok(sent.body?.orderId, `Checkout should return an orderId, got ${JSON.stringify(sent.body)}`);

    state.orderId = sent.body.orderId;
  }));

  test('the-declined-win-back-suspends-the-subscriber', step(async (t) => {
    const { firestore } = await emulator();
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${state.uid}`);
      assert.ok(userDoc?.subscription?.status === 'suspended');
    }, { timeout: 20000, interval: 500 });

    const userDoc = await firestore.get(`users/${state.uid}`);

    assert.strictEqual(userDoc.subscription.status, 'suspended', 'Status should be suspended after the declined win-back');
    assert.strictEqual(userDoc.subscription.product.id, state.productId, 'Product should be the ATTEMPTED product');
    assert.strictEqual(userDoc.subscription.payment.orderId, state.orderId, 'Order ID should match the intent');
  }));

  test('checkout-declined-transition-detected', step(async (t) => {
    const { firestore } = await emulator();
    const snapshot = await t.waitFor(async () => {
      const query = await firestore.collection('payments-webhooks')
        .where('owner', '==', state.uid)
        .where('event.type', '==', 'customer.subscription.created')
        .limit(1)
        .get();

      assert.ok(!query.empty, 'the webhook doc is written');

      const status = query.docs[0].data().status;
      assert.ok(status === 'completed' || status === 'failed', `the webhook settles, got ${status}`);
      return query;
    }, { timeout: 30000, interval: 500 });

    const webhookDoc = snapshot.docs[0].data();

    assert.strictEqual(webhookDoc.status, 'completed', 'The declined win-back webhook should process cleanly');
    assert.strictEqual(webhookDoc.transition, 'checkout-declined', 'Transition should be checkout-declined: the user is at the checkout watching it fail, not a subscriber being dunned');
  }));
});
