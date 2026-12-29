/**
 * Test: POST /payments/portal - Validation errors
 * Tests rejection cases before any provider call is made.
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
describe('Payment portal endpoint: validation errors', () => {
  test('rejects-unauthenticated', async () => {
    const { http } = await emulator();
    const response = await http.as('none').post('omega/payments/portal', {
      returnUrl: 'https://example.com/account',
    });

    assertError(response, 401, 'Should reject unauthenticated request');
  });

  test('rejects-basic-user', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/payments/portal', {
      returnUrl: 'https://example.com/account',
    });

    assertError(response, 400, 'Should reject basic user with no paid subscription');
  });

  test('rejects-no-provider', async () => {
    const { http } = await emulator();
    // portal-no-provider starts with payment.provider=null
    const response = await http.as('portal-no-provider').post('omega/payments/portal', {
      returnUrl: 'https://example.com/account',
    });

    assertError(response, 400, 'Should reject when no provider is set');
  });

  test('rejects-unknown-provider', async () => {
    const { http } = await emulator();
    // portal-unknown-provider starts with provider='unknown-provider'
    const response = await http.as('portal-unknown-provider').post('omega/payments/portal', {
      returnUrl: 'https://example.com/account',
    });

    assertError(response, 400, 'Should reject unknown provider');
  });

  test('succeeds-with-test-provider', async (t) => {
    const { http, accounts, firestore, config } = await emulator();
    const uid = accounts['journey-payments-portal-route'].uid;
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount?.monthly);
    if (!paidProduct) {
      return t.skip('No paid product with monthly price configured in this brand');
    }

    // Set up a paid subscription with the test provider
    const intentResponse = await http.as('journey-payments-portal-route').post('omega/payments/intent', {
      provider: 'test',
      productId: paidProduct.id,
      frequency: 'monthly',
    });

    assertSuccess(intentResponse, 'Intent should succeed');

    // Wait for the auto-webhook to activate the subscription
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${uid}`);
      assert.ok(userDoc?.subscription?.payment?.provider === 'test'
        && userDoc?.subscription?.status === 'active');
    }, { timeout: 15000, interval: 500 });

    // Call the portal endpoint
    const portalResponse = await http.as('journey-payments-portal-route').post('omega/payments/portal', {
      returnUrl: 'https://example.com/account',
    });

    assertSuccess(portalResponse, 'Portal should succeed');
    assert.ok(portalResponse.data.url, 'Should return a URL');
  });
});
