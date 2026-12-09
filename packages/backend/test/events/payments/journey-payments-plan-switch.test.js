/**
 * Test: Payment Journey - Plan switch via endpoint
 * Simulates: paid product A → POST /payments/plan → plan-changed → paid product B
 *
 * The twin of journey-payments-plan-change.test.js, driven by the OWNED route:
 * the test provider's switchPlan() writes a Stripe-shaped
 * `customer.subscription.updated` carrying the NEW product, and plan-changed
 * fires naturally. The caller is this suite's own seeded persona; everything
 * past the handler is the real pipeline. Needs two paid subscription products.
 */
const { buildUser, callHandler } = require('../../routes/payments/_route-harness.js');

const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../../dist/omega/routes/payments/plan/post.js'));
const assert = require('node:assert/strict');
const { describe, test, emulator, steps } = require('@omega.js/backend/test');

// The suite's own seeded persona ([#406](https://github.com/Omega-JS-Stack/omega/issues/406)):
// exclusive to this suite and declared in the seed roster, so the account it
// drives exists, auth user and doc in sync, before the run starts.
const PERSONA = 'journey-payments-plan-switch';
const RESOURCE_ID = 'sub_test_journey_plan_switch';
const ORDER_ID = 'TEST-PLAN-SWTCH';

describe('Payment journey: plan endpoint → plan-changed → paid product B', () => {
  const state = {};
  const step = steps();

  test('setup-paid-subscription', step(async (t) => {
    const { accounts, firestore, config } = await emulator();
    const paidProducts = (config.payment?.products || []).filter((p) => p.id !== 'basic' && p.type === 'subscription' && p.prices);

    if (paidProducts.length < 2) {
      return t.skip('Fewer than two paid subscription products configured in this brand');
    }

    const productA = paidProducts[0];
    const productB = paidProducts[1];
    const frequencyA = Object.keys(productA.prices)[0];
    const frequencyB = Object.keys(productB.prices)[0];

    const nowUNIX = Math.floor(Date.now() / 1000);
    const periodEndUNIX = nowUNIX + (30 * 86400);
    const startUNIX = nowUNIX - (365 * 86400);

    state.uid = accounts[PERSONA].uid;
    state.email = accounts[PERSONA].email;
    state.productA = { id: productA.id, name: productA.name || productA.id, frequency: frequencyA };
    state.productB = { id: productB.id, name: productB.name || productB.id, frequency: frequencyB };

    state.subscription = {
      product: { id: productA.id, name: state.productA.name },
      status: 'active',
      expires: { timestamp: new Date(periodEndUNIX * 1000).toISOString(), timestampUNIX: periodEndUNIX },
      trial: { claimed: false },
      cancellation: { pending: false },
      payment: {
        provider: 'test',
        orderId: ORDER_ID,
        resourceId: RESOURCE_ID,
        frequency: frequencyA,
        price: productA.prices[frequencyA],
        startDate: { timestamp: new Date(startUNIX * 1000).toISOString(), timestampUNIX: startUNIX },
      },
    };

    // The pipeline reads users/{uid} for its BEFORE state: plan-changed is
    // detected by comparing that product against the incoming one.
    await firestore.set(`users/${state.uid}`, {
      auth: { uid: state.uid, email: state.email },
      roles: {},
      subscription: state.subscription,
    }, { merge: true });

    // The order the checkout would have written, so the switch's effect on it
    // is observable the way journey-payments-plan-change.test.js observes it.
    await firestore.set(`payments-orders/${ORDER_ID}`, {
      id: ORDER_ID,
      type: 'subscription',
      owner: state.uid,
      productId: productA.id,
      provider: 'test',
      resourceId: RESOURCE_ID,
      unified: state.subscription,
      requests: { cancellation: null, refund: null },
    }, { merge: true });

    const userDoc = await firestore.get(`users/${state.uid}`);
    assert.strictEqual(userDoc.subscription.product.id, productA.id, `Should start as ${productA.id}`);
    assert.strictEqual(userDoc.subscription.status, 'active', 'Should be active');
  }));

  test('call-plan-endpoint', step(async () => {
    const { omega } = await emulator();
    const user = buildUser({
      auth: { uid: state.uid, email: state.email },
      roles: {},
      subscription: state.subscription,
    });

    const sent = await callHandler({
      omega,
      handler,
      functionName: 'payments-plan',
      user,
      data: {
        productId: state.productB.id,
        frequency: state.productB.frequency,
        confirmed: true,
      },
    });

    assert.strictEqual(sent.code, 200, `Plan switch should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(sent.body?.success, true, `Should return { success: true }, got ${JSON.stringify(sent.body)}`);
  }));

  test('plan-changed-transition-detected', step(async (t) => {
    const { firestore } = await emulator();
    const snapshot = await t.waitFor(async () => {
      const query = await firestore.collection('payments-webhooks')
        .where('owner', '==', state.uid)
        .where('status', '==', 'completed')
        .limit(1)
        .get();

      assert.ok(!query.empty, 'a completed webhook is written');
      return query;
    }, { timeout: 15000, interval: 500 });

    const webhookDoc = snapshot.docs[0].data();
    assert.strictEqual(webhookDoc.transition, 'plan-changed', `Transition should be plan-changed, got ${webhookDoc.transition}`);
  }));

  test('subscription-updated-to-product-b', step(async (t) => {
    const { firestore } = await emulator();
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${state.uid}`);
      assert.ok(userDoc?.subscription?.product?.id === state.productB.id);
    }, { timeout: 15000, interval: 500 });

    const userDoc = await firestore.get(`users/${state.uid}`);
    assert.strictEqual(userDoc.subscription.product.id, state.productB.id, `Product should be ${state.productB.id}`);
    assert.strictEqual(userDoc.subscription.product.name, state.productB.name, `Product name should be ${state.productB.name}`);
    assert.strictEqual(userDoc.subscription.status, 'active', 'Status should still be active');
    assert.strictEqual(userDoc.subscription.cancellation.pending, false, 'Switching plans must not schedule a cancellation');
    assert.strictEqual(userDoc.subscription.payment.provider, 'test', 'Provider should be test');
    assert.strictEqual(userDoc.subscription.payment.frequency, state.productB.frequency, `Frequency should be ${state.productB.frequency}`);
    assert.strictEqual(userDoc.subscription.payment.resourceId, RESOURCE_ID, 'Resource ID should be the same subscription');
  }));

  test('order-doc-updated', step(async (t) => {
    const { firestore } = await emulator();
    await t.waitFor(async () => {
      const orderDoc = await firestore.get(`payments-orders/${ORDER_ID}`);
      assert.ok(orderDoc?.unified?.product?.id === state.productB.id);
    }, { timeout: 15000, interval: 500 });

    const orderDoc = await firestore.get(`payments-orders/${ORDER_ID}`);
    assert.strictEqual(orderDoc.unified.product.id, state.productB.id, `Order product should be ${state.productB.id}`);
    assert.strictEqual(orderDoc.unified.status, 'active', 'Order status should be active');
    assert.strictEqual(orderDoc.requests.cancellation, null, 'requests.cancellation should still be null');
    assert.strictEqual(orderDoc.requests.refund, null, 'requests.refund should still be null');
  }));
});
