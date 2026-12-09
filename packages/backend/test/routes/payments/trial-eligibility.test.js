/**
 * Test: GET /payments/trial-eligibility
 * Tests trial eligibility check based on subscription order history
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
describe('Trial eligibility check', () => {
  test('rejects-unauthenticated', async () => {
    const { http } = await emulator();
    const response = await http.as('none').get('omega/payments/trial-eligibility');

    assertError(response, 401, 'Should reject unauthenticated request');
  });

  test('eligible-when-no-orders', async () => {
    const { http } = await emulator();
    // Basic user with no subscription history should be eligible
    const response = await http.as('basic').get('omega/payments/trial-eligibility');

    assertSuccess(response, 'Should succeed for authenticated user');
    assert.strictEqual(response.data.eligible, true, 'Should be eligible with no order history');
  });

  test('ineligible-when-has-subscription-history', async () => {
    const { http, accounts, firestore } = await emulator();
    const uid = accounts['basic'].uid;
    const orderDocPath = `payments-orders/_test-trial-eligibility-${uid}`;

    // Create fake subscription order history
    await firestore.set(orderDocPath, { owner: uid, type: 'subscription', provider: 'test', status: 'cancelled' });

    try {
      const response = await http.as('basic').get('omega/payments/trial-eligibility');

      assertSuccess(response, 'Should succeed for authenticated user');
      assert.strictEqual(response.data.eligible, false, 'Should be ineligible with subscription history');
    } finally {
      await firestore.delete(orderDocPath);
    }
  });

  test('eligible-when-only-non-subscription-orders', async () => {
    const { http, accounts, firestore } = await emulator();
    const uid = accounts['basic'].uid;
    const orderDocPath = `payments-orders/_test-trial-eligibility-onetime-${uid}`;

    // Create a non-subscription order (one-time purchase)
    await firestore.set(orderDocPath, { owner: uid, type: 'one-time', provider: 'test', status: 'completed' });

    try {
      const response = await http.as('basic').get('omega/payments/trial-eligibility');

      assertSuccess(response, 'Should succeed for authenticated user');
      assert.strictEqual(response.data.eligible, true, 'Should be eligible: only non-subscription orders');
    } finally {
      await firestore.delete(orderDocPath);
    }
  });
});
