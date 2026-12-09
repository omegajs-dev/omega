/**
 * Test: Payment Journey - Refund with no order doc ([#216](https://github.com/Omega-JS-Stack/omega/issues/216))
 * Simulates: paid, pending cancellation, WITHOUT an order doc → POST /payments/refund → cancelled, product intact
 *
 * The same hole #210 fixed in the cancel provider: the refund test provider
 * resolved the plan's product from the payments-orders doc only, so a paid user
 * with no order got a webhook carrying plan.product = null — the pipeline
 * resolved that to Basic and downgraded the user mid-refund instead of recording
 * a cancelled paid subscription. The product falls back to the subscription's own.
 *
 * The refund-no-order persona is seeded paid + pending cancellation on the test
 * provider with payment.orderId null. Product-agnostic: the persona's 'premium'
 * is remapped to the brand's first paid product at seed time, and the assertions
 * compare against whatever the user doc starts with.
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');
describe('Payment journey: refund with no order doc → cancelled, product intact', () => {
  const state = {};
  const step = steps();

  test('starts-paid-with-no-order', step(async () => {
    const { accounts, firestore } = await emulator();
    const uid = accounts['refund-no-order'].uid;
    state.uid = uid;

    const userDoc = await firestore.get(`users/${uid}`);

    assert.ok(userDoc, 'User doc should exist');
    assert.notStrictEqual(userDoc.subscription?.product?.id, 'basic', 'Persona should start on a paid product');
    assert.strictEqual(userDoc.subscription?.status, 'active', 'Should be active');
    assert.strictEqual(userDoc.subscription?.cancellation?.pending, true, 'Refund requires a pending cancellation');
    assert.strictEqual(userDoc.subscription?.payment?.provider, 'test', 'Should be on the test provider');
    assert.strictEqual(userDoc.subscription?.payment?.orderId, null, 'The bug scenario needs no order doc');

    state.paidProductId = userDoc.subscription.product.id;
  }));

  test('call-refund-endpoint', step(async () => {
    const { http } = await emulator();
    // The test provider writes a payments-webhooks doc directly, triggering the
    // on-write pipeline automatically: no manual webhook needed.
    const response = await http.as('refund-no-order').post('omega/payments/refund', {
      confirmed: true,
      reason: 'Not satisfied with the service',
    });

    assertSuccess(response, 'Refund endpoint should succeed');
    assert.strictEqual(response.data.success, true, 'Should return { success: true }');
  }));

  test('verify-cancelled-and-product-intact', step(async (t) => {
    const { firestore } = await emulator();
    // Wait for the pipeline to land either outcome: the cancellation (correct) or the
    // downgrade to Basic (the bug), so the regression fails on its assertion, not a timeout.
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${state.uid}`);
      assert.ok(userDoc?.subscription?.status === 'cancelled'
        || userDoc?.subscription?.product?.id === 'basic');
    }, { timeout: 15000, interval: 500 });

    const userDoc = await firestore.get(`users/${state.uid}`);

    assert.strictEqual(userDoc.subscription.product.id, state.paidProductId, `Product should stay ${state.paidProductId}, not fall back to Basic`);
    assert.strictEqual(userDoc.subscription.status, 'cancelled', 'The refund cancels the subscription immediately');
  }));
});
