/**
 * Test: POST /payments/refund
 * Tests rejection cases and a full end-to-end refund flow with the test provider.
 *
 * Refund requires the subscription to be cancelled or pending cancellation.
 * The test provider simulates refund by writing a customer.subscription.deleted
 * webhook which triggers the existing pipeline.
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
describe('Payment refund endpoint', () => {
  test('rejects-unauthenticated', async () => {
    const { http } = await emulator();
    const response = await http.as('none').post('omega/payments/refund', {
      confirmed: true,
      reason: 'Too expensive',
    });

    assertError(response, 401, 'Should reject unauthenticated request');
  });

  test('rejects-missing-confirmed', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/payments/refund', {
      reason: 'Too expensive',
    });

    assertError(response, 400, 'Should reject missing confirmed field');
  });

  test('rejects-missing-reason', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/payments/refund', {
      confirmed: true,
    });

    assertError(response, 400, 'Should reject missing reason field');
  });

  test('rejects-basic-user', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/payments/refund', {
      confirmed: true,
      reason: 'Too expensive',
    });

    assertError(response, 400, 'Should reject basic user with no paid subscription');
  });

  test('rejects-active-subscription-without-cancellation', async () => {
    const { http } = await emulator();
    // refund-active-no-cancel has an active subscription without pending cancellation
    const response = await http.as('refund-active-no-cancel').post('omega/payments/refund', {
      confirmed: true,
      reason: 'Too expensive',
    });

    assertError(response, 400, 'Should reject active subscription that is not cancelled or pending cancellation');
  });

  test('rejects-payment-older-than-6-months', async () => {
    const { http } = await emulator();
    // refund-expired-payment has a cancelled subscription with a payment older than 6 months
    const response = await http.as('refund-expired-payment').post('omega/payments/refund', {
      confirmed: true,
      reason: 'Too expensive',
    });

    assertError(response, 400, 'Should reject payment older than 6 months');
  });

  test('rejects-no-provider-or-resource-id', async () => {
    const { http } = await emulator();
    // refund-no-provider has a cancelled subscription but no provider
    const response = await http.as('refund-no-provider').post('omega/payments/refund', {
      confirmed: true,
      reason: 'Too expensive',
    });

    assertError(response, 400, 'Should reject when no provider or resourceId is set');
  });

  test('rejects-unknown-provider', async () => {
    const { http } = await emulator();
    // refund-unknown-provider has a cancelled subscription with unknown provider
    const response = await http.as('refund-unknown-provider').post('omega/payments/refund', {
      confirmed: true,
      reason: 'Too expensive',
    });

    assertError(response, 400, 'Should reject unknown provider');
  });

  test('succeeds-with-test-provider', async (t) => {
    const { http, accounts, firestore, config } = await emulator();
    const uid = accounts['route-refund-success'].uid;
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount?.monthly);
    if (!paidProduct) {
      return t.skip('No paid product with monthly price configured in this brand');
    }

    // Step 1: Create a test subscription intent to set up a proper paid subscription
    const intentResponse = await http.as('route-refund-success').post('omega/payments/intent', {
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

    // Step 2: Cancel the subscription first (refund requires cancellation).
    // skipGuards bypasses the 24-hour subscription-age guard on the cancel route.
    const cancelResponse = await http.as('route-refund-success').post('omega/payments/cancel', {
      confirmed: true,
      reason: 'Too expensive',
      skipGuards: true,
    });

    assertSuccess(cancelResponse, 'Cancel should succeed');

    // Wait for cancellation.pending to be set via the webhook pipeline
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${uid}`);
      assert.ok(userDoc?.subscription?.cancellation?.pending === true);
    }, { timeout: 15000, interval: 500 });

    // Step 3: Request a refund
    const refundResponse = await http.as('route-refund-success').post('omega/payments/refund', {
      confirmed: true,
      reason: 'Not satisfied with the service',
      feedback: 'Testing refund flow',
    });

    assertSuccess(refundResponse, 'Refund should succeed');
    assert.ok(refundResponse.data.success, 'Should return success: true');
    assert.ok(refundResponse.data.refund, 'Should return refund details');
    assert.strictEqual(refundResponse.data.refund.unitAmount, paidProduct.unitAmount.monthly, 'The whole month comes back');
    assert.strictEqual(refundResponse.data.refund.full, true, 'Should be a full refund (test provider)');

    // Step 4: Verify subscription is cancelled via the webhook pipeline
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${uid}`);
      assert.ok(userDoc?.subscription?.status === 'cancelled');
    }, { timeout: 15000, interval: 500 });

    const userDoc = await firestore.get(`users/${uid}`);
    assert.strictEqual(userDoc?.subscription?.status, 'cancelled', 'Subscription should be cancelled after refund');
  });
});
