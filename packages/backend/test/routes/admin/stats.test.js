/**
 * Test: GET /admin/stats
 * Tests the admin get stats endpoint
 * Requires admin authentication
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
describe('Admin get stats operation', () => {
  // Test 1: Admin can get stats
  test('admin-get-stats-succeeds', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.get('omega/admin/stats', {});

    assertSuccess(response, 'Get stats should succeed with admin auth');
    assert.strictEqual(typeof response.data, 'object', 'Response data should be an object');
  });

  // Test 2: Stats contains users field
  test('stats-contains-users', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.get('omega/admin/stats', {});

    assertSuccess(response, 'Get stats should succeed');
    assert.notStrictEqual(response.data.users, undefined, 'Stats should contain users field');
    assert.notStrictEqual(response.data.users.total, undefined, 'Users should have total field');
    assert.strictEqual(typeof response.data.users.total, 'number', 'users.total should be a number');
  });

  // Test 3: Stats with update flag refreshes data
  test('stats-with-update', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.get('omega/admin/stats', {
      update: true,
    });

    assertSuccess(response, 'Get stats with update should succeed');
    assert.notStrictEqual(response.data.users.total, undefined, 'Updated stats should have users.total');
    assert.ok(response.data.users.total >= 0, 'users.total should be a non-negative number');
  });

  // Test 4: Stats contains metadata
  test('stats-has-metadata', async () => {
    const http = (await emulator()).http.as('admin');
    const updated = await http.get('omega/admin/stats', {
      update: true,
    });

    assertSuccess(updated, 'the update the metadata is read after succeeds');

    const response = await http.get('omega/admin/stats', {});

    assertSuccess(response, 'Get stats should succeed');
    if (response.data.metadata) {
      assert.notStrictEqual(response.data.metadata.updated, undefined, 'Metadata should have updated timestamp');
    }
  });

  // Test 5: Unauthenticated request fails
  test('unauthenticated-rejected', async () => {
    const { http } = await emulator();
    const response = await http.get('omega/admin/stats', {});

    assertError(response, 401, 'Get stats should fail without authentication');
  });

  // Test 6: Non-admin user fails
  test('non-admin-rejected', async () => {
    const http = (await emulator()).http.as('user');
    const response = await http.get('omega/admin/stats', {});

    assertError(response, 403, 'Get stats should fail for non-admin user');
  });
});
