/**
 * Test: Payment Journey - Uncancel
 * Simulates: paid active + cancellation pending → POST /payments/uncancel → cancellation cleared
 *
 * The test provider's uncancel() writes a Stripe-shaped `customer.subscription.updated`
 * doc directly to payments-webhooks/{eventId}, triggering the full on-write pipeline
 * automatically: the route itself writes no subscription state, exactly like cancel.
 * The caller is this suite's own seeded persona (declared in the seed roster),
 * and the starting state, a scheduled cancellation, is a SHAPE this suite writes
 * onto it. Everything downstream of the handler is the real pipeline.
 * Product-agnostic: resolves the first paid product from config.payment.products
 */
const { buildUser, callHandler } = require('../../routes/payments/_route-harness.js');

const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../../dist/omega/routes/payments/uncancel/post.js'));
const assert = require('node:assert/strict');
const { describe, test, emulator, steps } = require('@omega.js/backend/test');

// The suite's own seeded persona ([#406](https://github.com/Omega-JS-Stack/omega/issues/406)):
// exclusive to this suite and declared in the seed roster, so the account it
// drives exists, auth user and doc in sync, before the run starts.
const PERSONA = 'journey-payments-uncancel';
const RESOURCE_ID = 'sub_test_journey_uncancel';

describe('Payment journey: uncancel endpoint → cancellation cleared', () => {
  const state = {};
  const step = steps();

  test('setup-cancelled-pending-subscription', step(async (t) => {
    const { accounts, firestore, config } = await emulator();
    const paidProduct = (config.payment?.products || []).find((p) => p.id !== 'basic' && p.type === 'subscription' && p.prices);

    if (!paidProduct) {
      return t.skip('No paid product configured in this brand');
    }

    const frequency = Object.keys(paidProduct.prices)[0];
    const nowUNIX = Math.floor(Date.now() / 1000);
    const periodEndUNIX = nowUNIX + (30 * 86400);
    const startUNIX = nowUNIX - (365 * 86400);

    state.uid = accounts[PERSONA].uid;
    state.email = accounts[PERSONA].email;
    state.productId = paidProduct.id;
    state.productName = paidProduct.name || paidProduct.id;
    state.frequency = frequency;

    // The starting state: active, paid, and scheduled to cancel at period end:
    // the exact shape the cancel route's webhook leaves behind.
    state.subscription = {
      product: { id: paidProduct.id, name: state.productName },
      status: 'active',
      expires: { timestamp: new Date(periodEndUNIX * 1000).toISOString(), timestampUNIX: periodEndUNIX },
      trial: { claimed: false },
      cancellation: {
        pending: true,
        date: { timestamp: new Date(periodEndUNIX * 1000).toISOString(), timestampUNIX: periodEndUNIX },
      },
      payment: {
        provider: 'test',
        orderId: null,
        resourceId: RESOURCE_ID,
        frequency: frequency,
        startDate: { timestamp: new Date(startUNIX * 1000).toISOString(), timestampUNIX: startUNIX },
      },
    };

    // The pipeline reads users/{uid} for its BEFORE state, so the doc has to
    // be the real record the transition is detected against.
    await firestore.set(`users/${state.uid}`, {
      auth: { uid: state.uid, email: state.email },
      roles: {},
      subscription: state.subscription,
    }, { merge: true });

    const userDoc = await firestore.get(`users/${state.uid}`);
    assert.strictEqual(userDoc.subscription.status, 'active', 'Should start active');
    assert.strictEqual(userDoc.subscription.cancellation.pending, true, 'Should start pending cancellation');
  }));

  test('call-uncancel-endpoint', step(async () => {
    const { omega } = await emulator();
    const user = buildUser({
      auth: { uid: state.uid, email: state.email },
      roles: {},
      subscription: state.subscription,
    });

    const sent = await callHandler({
      omega,
      handler,
      functionName: 'payments-uncancel',
      user,
      data: { confirmed: true },
    });

    assert.strictEqual(sent.code, 200, `Uncancel should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(sent.body?.success, true, `Should return { success: true }, got ${JSON.stringify(sent.body)}`);
  }));

  test('verify-cancellation-cleared', step(async (t) => {
    const { firestore } = await emulator();
    // Poll the user doc until the on-write pipeline writes the resumed state
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${state.uid}`);
      assert.ok(userDoc?.subscription?.cancellation?.pending === false);
    }, { timeout: 15000, interval: 500 });

    const userDoc = await firestore.get(`users/${state.uid}`);
    assert.strictEqual(userDoc.subscription.cancellation.pending, false, 'Cancellation should no longer be pending');
    assert.strictEqual(userDoc.subscription.status, 'active', 'Status should still be active');
    assert.strictEqual(userDoc.subscription.product.id, state.productId, `Product should still be ${state.productId}`);
    assert.strictEqual(userDoc.subscription.payment.frequency, state.frequency, `Frequency should still be ${state.frequency}`);
    assert.strictEqual(userDoc.subscription.payment.resourceId, RESOURCE_ID, 'Resource ID should be the same subscription');
  }));

  test('webhook-completed-with-cancellation-removed', step(async (t) => {
    const { firestore } = await emulator();
    // The uncancel webhook reaches the pipeline and completes...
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
    assert.strictEqual(webhookDoc.status, 'completed', 'Webhook should complete');

    // ...and fires cancellation-removed, the withdrawal half of the pair whose
    // other half is cancellation-requested. Its handler is log-only: the order
    // template has no copy for a withdrawn cancellation, and its fallback would
    // tell this subscriber their subscription was just confirmed.
    assert.strictEqual(webhookDoc.transition, 'cancellation-removed', `Withdrawing a scheduled cancellation should detect cancellation-removed, got: ${webhookDoc.transition}`);
  }));
});
