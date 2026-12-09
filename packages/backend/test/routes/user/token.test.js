/**
 * Test: POST /user/token
 * Tests the user create custom token endpoint
 * Requires user authentication (uses Api.resolveUser with adminRequired: true which means user must be authenticated)
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
describe('User create custom token', () => {
  // Test 1: Authenticated user can create custom token
  test('authenticated-user-succeeds', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.post('omega/user/token', {});

    assertSuccess(response, 'Create custom token should succeed for authenticated user');
    assert.notStrictEqual(response.data.token, undefined, 'Response should contain token');
    assert.ok(typeof response.data.token === 'string' && response.data.token.length > 0, 'Token should be a non-empty string');
  });

  // Test 2: Token has valid JWT format
  test('token-is-valid-jwt', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.post('omega/user/token', {});

    assertSuccess(response, 'Create custom token should succeed');

    // JWT tokens have 3 parts separated by dots
    const parts = response.data.token.split('.');
    assert.strictEqual(parts.length, 3, 'Token should be a valid JWT with 3 parts');
  });

  // Test 3: Premium user can create custom token
  // Note: Admin via admin key can't create tokens without a UID since it's not a real user
  test('premium-user-succeeds', async () => {
    const http = (await emulator()).http.as('premium-active');
    const response = await http.post('omega/user/token', {});

    assertSuccess(response, 'Create custom token should succeed for premium user');
    assert.notStrictEqual(response.data.token, undefined, 'Response should contain token');
  });

  // Test 4: Unauthenticated request fails
  test('unauthenticated-rejected', async () => {
    const { http } = await emulator();
    const response = await http.post('omega/user/token', {});

    assertError(response, 401, 'Create custom token should fail without authentication');
  });

  // Test 5: The wire shape both token callers speak: `{ token }` at the TOP
  // level, no `response` envelope. Pinned here as a single-package HTTP
  // contract; the auth-token e2e lane keeps only the cross-boundary round trip.
  test('wire-shape-is-token-at-top-level', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.post('omega/user/token', {});

    assertSuccess(response, 'Create custom token should succeed');
    assert.strictEqual(typeof response.data.token, 'string', 'Token should be at the TOP level of the body');
    assert.strictEqual(response.data.response, undefined, 'The legacy response envelope must not exist');
  });

  // Test 6: The retired legacy command lane must not mint tokens: a POST to
  // the API root with a `command` body is not dispatched.
  test('legacy-command-lane-does-not-mint', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.post('omega', {
      command: 'user:create-custom-token',
      payload: {},
    });

    assertError(response, undefined, 'Legacy command dispatch must not succeed');
  });
});
