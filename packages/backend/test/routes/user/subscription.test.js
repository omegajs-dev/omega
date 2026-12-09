/**
 * Test: GET /user/subscription
 * Tests the user get subscription info endpoint
 * Returns subscription details for authenticated users
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
describe('User get subscription info', () => {
  // Test 1: Basic user can get subscription info
  test('basic-user-succeeds', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.get('omega/user/subscription', {});

    assertSuccess(response, 'Get subscription info should succeed for authenticated user');
    assert.notStrictEqual(response.data.subscription, undefined, 'Response should contain subscription object');
    assert.notStrictEqual(response.data.subscription.product.id, undefined, 'Subscription should have id');
    assert.notStrictEqual(response.data.subscription.expires, undefined, 'Subscription should have expires');
    assert.notStrictEqual(response.data.subscription.trial, undefined, 'Subscription should have trial info');
    assert.notStrictEqual(response.data.subscription.payment, undefined, 'Subscription should have payment info');
  });

  // Test 2: Subscription has correct structure
  test('subscription-structure-valid', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.get('omega/user/subscription', {});

    assertSuccess(response, 'Get subscription info should succeed');

    const subscription = response.data.subscription;

    // Check expires structure
    assert.notStrictEqual(response.data.subscription.expires.timestamp, undefined, 'expires should have timestamp');
    assert.notStrictEqual(response.data.subscription.expires.timestampUNIX, undefined, 'expires should have timestampUNIX');

    // Check trial structure
    assert.strictEqual(typeof subscription.trial.claimed, 'boolean', 'trial.claimed should be boolean');

    // Check payment structure
    assert.notStrictEqual(response.data.subscription.payment, undefined, 'subscription should have payment');
  });

  // Test 3: Premium user has active subscription
  test('premium-user-has-active-subscription', async () => {
    const http = (await emulator()).http.as('premium-active');
    const response = await http.get('omega/user/subscription', {});

    assertSuccess(response, 'Get subscription info should succeed for premium user');
    assert.notStrictEqual(response.data.subscription.product.id, undefined, 'Premium user should have subscription id');
    assert.notStrictEqual(response.data.subscription.payment, undefined, 'Premium user should have payment info');
  });

  // Test 4: Expired premium user still gets info
  test('expired-premium-returns-info', async () => {
    const http = (await emulator()).http.as('premium-expired');
    const response = await http.get('omega/user/subscription', {});

    assertSuccess(response, 'Get subscription info should succeed for expired premium');
    assert.notStrictEqual(response.data.subscription.product.id, undefined, 'Should still have subscription id');
    assert.notStrictEqual(response.data.subscription.expires.timestampUNIX, undefined, 'Should have expires timestamp');
  });

  // Test 5: Unauthenticated request fails
  test('unauthenticated-rejected', async () => {
    const { http } = await emulator();
    const response = await http.get('omega/user/subscription', {});

    assertError(response, 401, 'Get subscription info should fail without authentication');
  });
});
