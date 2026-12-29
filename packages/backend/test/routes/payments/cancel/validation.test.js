/**
 * Test: POST /payments/cancel - Validation errors
 * Tests rejection cases before any provider call is made, and what a cancel leaves of an order that is gone.
 * See test/events/payments/cancel/journey-cancel-endpoint.test.js for the full end-to-end journey.
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownOmega } = require('../../../lib/_own-omega.js');
const { buildUser, callHandler } = require('../../../lib/_route-harness.js');

const cancel = loadHandler(require.resolve('../../../../dist/omega/routes/payments/cancel/post.js'));

describe('Payment cancel endpoint: an order that is gone', () => {
  test('the-reason-is-kept-on-a-record-that-names-its-person', async () => {
    const own = await ownFirestore({ authUids: ['ada'] });
    const user = buildUser({
      auth: { uid: 'ada', email: 'ada@example.com' },
      subscription: { product: { id: 'premium', name: 'Premium' }, status: 'active', payment: { provider: 'test', resourceId: 'sub_1', orderId: 'order-gone' } },
    });

    const sent = await callHandler({
      omega: ownOmega({ admin: own.admin }),
      handler: cancel,
      functionName: 'payments-cancel',
      user,
      data: { confirmed: true, skipGuards: true, reason: 'Too expensive', feedback: null },
    });

    assert.strictEqual(sent.code, 200, `${JSON.stringify(sent.body)}`);
    const { owner, requests } = await own.read('payments-orders/order-gone');
    assert.deepStrictEqual([owner, requests.cancellation.reason], ['ada', 'Too expensive']);
  });
});

describe('Payment cancel endpoint: validation errors', () => {
  test('rejects-unauthenticated', async () => {
    const { http } = await emulator();
    const response = await http.as('none').post('omega/payments/cancel', {
      confirmed: true,
    });

    assertError(response, 401, 'Should reject unauthenticated request');
  });

  test('rejects-missing-confirmed', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/payments/cancel', {
      reason: 'Too expensive',
    });

    assertError(response, 400, 'Should reject missing confirmed field');
  });

  test('rejects-basic-user', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/payments/cancel', {
      confirmed: true,
    });

    assertError(response, 400, 'Should reject basic user with no paid subscription');
  });

  test('rejects-no-provider-or-resource-id', async () => {
    const { http } = await emulator();
    // cancel-no-provider starts with payment.provider=null
    const response = await http.as('cancel-no-provider').post('omega/payments/cancel', {
      confirmed: true,
    });

    assertError(response, 400, 'Should reject when no provider or resourceId is set');
  });

  test('rejects-already-pending-cancellation', async () => {
    const { http } = await emulator();
    // cancel-already-pending starts with cancellation.pending=true
    const response = await http.as('cancel-already-pending').post('omega/payments/cancel', {
      confirmed: true,
    });

    assertError(response, 400, 'Should reject when cancellation already pending');
  });

  test('rejects-subscription-younger-than-24-hours', async () => {
    const { http } = await emulator();
    // cancel-too-young starts with startDate set to now (< 24 hours old)
    const response = await http.as('cancel-too-young').post('omega/payments/cancel', {
      confirmed: true,
    });

    assertError(response, 400, 'Should reject subscription younger than 24 hours');
  });

  test('rejects-unknown-provider', async () => {
    const { http } = await emulator();
    // cancel-unknown-provider starts with provider='unknown-provider'
    const response = await http.as('cancel-unknown-provider').post('omega/payments/cancel', {
      confirmed: true,
    });

    assertError(response, 400, 'Should reject unknown provider');
  });

  test('allows-suspended-subscription', async (t) => {
    const { http, accounts, firestore, config } = await emulator();
    const uid = accounts['cancel-suspended'].uid;

    const response = await http.as('cancel-suspended').post('omega/payments/cancel', {
      confirmed: true,
      reason: 'Subscription was suspended',
      skipGuards: true,
    });

    assertSuccess(response, 'Should allow cancelling a suspended subscription');
    assert.strictEqual(response.data.success, true, 'Should return success: true');

    // Verify the subscription was reset to cancelled (via fallback or webhook)
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${uid}`);
      assert.ok(userDoc?.subscription?.status === 'cancelled'
        || userDoc?.subscription?.cancellation?.pending === true);
    }, { timeout: 15000, interval: 500 });
  });

  test('succeeds-with-test-provider', async (t) => {
    const { http, accounts, firestore, config } = await emulator();
    const uid = accounts['route-cancel-success'].uid;
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount?.monthly);
    if (!paidProduct) {
      return t.skip('No paid product with monthly price configured in this brand');
    }

    // Step 1: Create a test subscription intent to set up a proper paid subscription
    const intentResponse = await http.as('route-cancel-success').post('omega/payments/intent', {
      provider: 'test',
      productId: paidProduct.id,
      frequency: 'monthly',
    });

    assertSuccess(intentResponse, 'Intent should succeed');

    // Wait for the auto-webhook to activate the subscription
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${uid}`);
      assert.ok(userDoc?.subscription?.payment?.provider === 'test'
        && userDoc?.subscription?.payment?.resourceId
        && userDoc?.subscription?.status === 'active');
    }, { timeout: 15000, interval: 500 });

    // Step 2: Call the cancel endpoint (skipGuards bypasses the 24-hour age guard)
    const cancelResponse = await http.as('route-cancel-success').post('omega/payments/cancel', {
      confirmed: true,
      reason: 'Too expensive',
      skipGuards: true,
    });

    assertSuccess(cancelResponse, 'Cancel should succeed');
    assert.strictEqual(cancelResponse.data.success, true, 'Should return success: true');

    // Step 3: Verify cancellation.pending was set via the webhook pipeline
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${uid}`);
      assert.ok(userDoc?.subscription?.cancellation?.pending === true);
    }, { timeout: 15000, interval: 500 });

    const userDoc = await firestore.get(`users/${uid}`);
    assert.strictEqual(userDoc?.subscription?.cancellation?.pending, true, 'Cancellation should be pending');
  });
});
