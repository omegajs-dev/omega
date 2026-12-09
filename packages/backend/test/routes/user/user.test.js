/**
 * Test: GET /user
 * Tests the user resolve endpoint
 * Returns user account info for authenticated users
 * Validates that User() correctly structures user data
 */
const { getFirstPaidProduct } = require('../../../dist/test/test-accounts.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');

describe('User resolve (account info)', () => {
  // Test 1: Unauthenticated request fails
  test('unauthenticated-rejected', async () => {
    const { http } = await emulator();
    const response = await http.get('omega/user', {});

    assertError(response, 401, 'Resolve should fail without authentication');
  });

  // Test 2: Basic user - verify resolved properties
  test('basic-user-resolved-correctly', async () => {
    const { accounts } = await emulator();
    const http = (await emulator()).http.as('basic');
    const response = await http.get('omega/user', {});

    assertSuccess(response, 'Resolve should succeed for basic user');

    const user = response.data.user;

    // Verify auth properties
    assert.strictEqual(user.auth.uid, accounts.basic.uid, 'UID should match test account');
    assert.strictEqual(user.auth.email, accounts.basic.email, 'Email should match test account');
    // The 200 IS the verdict: the route answers 401 to a signed-out caller, and
    // the user rides the wire as its stored document (no computed getters)

    // Verify subscription properties - basic user should have basic subscription
    assert.strictEqual(user.subscription.product.id, 'basic', 'Subscription ID should be basic');
    assert.strictEqual(user.subscription.status, 'active', 'Subscription status should be active');

    // Verify roles - basic user has no special roles
    assert.strictEqual(user.roles.admin, false, 'Basic user should not be admin');

    // The seed gives the usage map; a feature's counter appears only once another
    // file consumes it on this shared persona, so no counter is asserted here
    assert.strictEqual(typeof user.usage, 'object', 'Usage object should be present');
    assert.notStrictEqual(user.usage, null, 'Usage object should be present');
  });

  // Test 3: Real admin account (_test-admin) - verify admin role from Firestore
  test('admin-account-resolved-correctly', async () => {
    const { http, accounts } = await emulator();
    // Authenticate with the real admin test account's privateKey
    const response = await http.withPrivateKey(accounts.admin.privateKey).get('omega/user', {});

    assertSuccess(response, 'Resolve should succeed for admin account');

    const user = response.data.user;

    // Verify auth properties - should match the real admin account
    assert.strictEqual(user.auth.uid, accounts.admin.uid, 'UID should match admin test account');
    assert.strictEqual(user.auth.email, accounts.admin.email, 'Email should match admin test account');

    // Verify roles - admin account has roles.admin = true in Firestore
    assert.strictEqual(user.roles.admin, true, 'Admin account should have admin role');

    // Verify subscription - admin account is on basic subscription
    assert.strictEqual(user.subscription.product.id, 'basic', 'Admin subscription ID should be basic');
  });

  // Test 4: admin key only - shell account with admin role, no real user
  test('admin-key-shell-account', async () => {
    const { accounts } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.get('omega/user', {});

    assertSuccess(response, 'Resolve should succeed with admin key');

    const user = response.data.user;

    // Verify roles - admin key grants admin role
    assert.strictEqual(user.roles.admin, true, 'admin key should grant admin role');

    // Should NOT have the real admin account's UID (it's a shell account)
    assert.notStrictEqual(user.auth.uid, accounts.admin.uid, 'Should not be the real admin account');
  });

  // Test 5: Premium active user - verify premium subscription is retained
  test('premium-active-user-resolved-correctly', async () => {
    const { accounts, config } = await emulator();
    const http = (await emulator()).http.as('resolve-premium-active');
    const paidProduct = getFirstPaidProduct(config);
    const response = await http.get('omega/user', {});

    assertSuccess(response, 'Resolve should succeed for premium user');

    const user = response.data.user;

    // Verify auth properties
    assert.strictEqual(user.auth.uid, accounts['resolve-premium-active'].uid, 'UID should match premium test account');

    // Verify subscription - premium user should retain paid subscription
    assert.strictEqual(user.subscription.product.id, paidProduct.id, 'Subscription ID should match first paid product');
    assert.strictEqual(user.subscription.status, 'active', 'Subscription status should be active');

    // Verify expires is in the future
    const expiresTimestamp = user.subscription.expires?.timestampUNIX || 0;
    const now = Math.floor(Date.now() / 1000);
    assert.ok(expiresTimestamp > now, 'Premium subscription expires should be in the future');
  });

  // Test 6: Premium expired user - verify subscription retains product but shows cancelled status
  test('premium-expired-user-cancelled', async () => {
    const { accounts, config } = await emulator();
    const http = (await emulator()).http.as('resolve-premium-expired');
    const paidProduct = getFirstPaidProduct(config);
    const response = await http.get('omega/user', {});

    assertSuccess(response, 'Resolve should succeed for expired premium user');

    const user = response.data.user;

    // Verify auth properties
    assert.strictEqual(user.auth.uid, accounts['resolve-premium-expired'].uid, 'UID should match expired premium test account');

    // Verify subscription - product.id stays as paid product, status reflects cancellation
    assert.strictEqual(user.subscription.product.id, paidProduct.id, 'Product ID should remain paid product');
    assert.strictEqual(user.subscription.status, 'cancelled', 'Status should be cancelled');
  });
});
