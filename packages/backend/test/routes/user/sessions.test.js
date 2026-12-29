/**
 * Test: GET /user/sessions and DELETE /user/sessions
 * Tests the user sessions endpoints
 * GET returns sessions for authenticated users from Realtime Database
 * DELETE signs out all sessions (revokes refresh tokens and clears session data)
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
describe('User sessions (get and sign-out)', () => {
  // --- GET /user/sessions tests ---
  // Test 1: Authenticated user can get sessions
  test('get-authenticated-user-succeeds', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.get('omega/user/sessions', {});

    assertSuccess(response, 'Get active sessions should succeed for authenticated user');
    assert.strictEqual(typeof response.data, 'object', 'Response data should be an object');
  });

  // Test 2: Default session id is 'app'
  test('get-default-session-is-app', async () => {
    const http = (await emulator()).http.as('basic');
    // With no id specified, should query sessions/app
    const response = await http.get('omega/user/sessions', {});

    assertSuccess(response, 'Get active sessions should succeed');
    // Response is an object (may be empty if no sessions)
    assert.notStrictEqual(response.data, undefined, 'Response should have data');
  });

  // Test 3: Custom session id
  test('get-custom-session-id', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.get('omega/user/sessions', {
      id: 'custom-session-type',
    });

    assertSuccess(response, 'Get active sessions with custom id should succeed');
    assert.strictEqual(typeof response.data, 'object', 'Response data should be an object');
  });

  // Test 4: Empty sessions returns empty object
  test('get-no-sessions-returns-empty', async () => {
    const http = (await emulator()).http.as('basic');
    // Query a session type that definitely doesn't exist
    const response = await http.get('omega/user/sessions', {
      id: 'nonexistent-session-type-12345',
    });

    assertSuccess(response, 'Get sessions for empty type should succeed');
    assert.strictEqual(Object.keys(response.data).length, 0, 'Empty session type should return empty object');
  });

  // Test 5: The seeded persona's own devices come back
  test('get-returns-the-personas-seeded-sessions', async () => {
    const { accounts } = await emulator();
    const http = (await emulator()).http.as('premium-active');
    const response = await http.get('omega/user/sessions', {});

    assertSuccess(response, 'Get active sessions should succeed');

    // The boot seed writes these into the Realtime Database from OUTSIDE the
    // functions runtime, so this is also the proof it wrote the namespace
    // this route reads (src/test/session-fixtures.js sessionsDatabase).
    const sessions = response.data || {};
    const ids = Object.keys(sessions).filter((id) => id.startsWith('_test-session-premium-active-'));

    assert.ok(ids.length >= 2, `The Premium persona is seeded as signed in on several devices, so its sessions must come back (got ${Object.keys(sessions).length} session(s))`);

    for (const id of ids) {
      assert.strictEqual(sessions[id].owner, accounts['premium-active'].uid, `Session ${id} should belong to the persona`);
      assert.ok(sessions[id].platform, `Session ${id} should name its platform`);
      assert.ok(sessions[id].timestampUNIX > 0, `Session ${id} should record its last check-in`);
    }
  });

  // Test 6: Admin can get sessions
  test('get-admin-succeeds', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.get('omega/user/sessions', {});

    assertSuccess(response, 'Get active sessions should succeed for admin');
  });

  // Test 7: Unauthenticated GET request fails
  test('get-unauthenticated-rejected', async () => {
    const { http } = await emulator();
    const response = await http.get('omega/user/sessions', {});

    assertError(response, 401, 'Get active sessions should fail without authentication');
  });

  // --- DELETE /user/sessions tests ---
  // Test 8: Authenticated user can sign out all sessions
  test('delete-authenticated-user-succeeds', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.delete('omega/user/sessions', {});

    assertSuccess(response, 'Sign out all sessions should succeed for authenticated user');
    assert.notStrictEqual(response.data.sessions, undefined, 'Response should contain sessions count');
    assert.notStrictEqual(response.data.message, undefined, 'Response should contain message');
    assert.strictEqual(typeof response.data.sessions, 'number', 'sessions should be a number');
    assert.ok(response.data.sessions >= 0, 'sessions count should be non-negative');
  });

  // Test 9: Custom session id for delete
  test('delete-custom-session-id', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.delete('omega/user/sessions', {
      id: 'custom-session-type',
    });

    assertSuccess(response, 'Sign out with custom session id should succeed');
    assert.notStrictEqual(response.data.sessions, undefined, 'Response should contain sessions count');
  });

  // Test 10: Premium user can sign out all sessions
  // Note: admin key admin doesn't have auth.uid, so we test with premium user instead
  test('delete-premium-user-succeeds', async () => {
    const http = (await emulator()).http.as('premium-active');
    const response = await http.delete('omega/user/sessions', {});

    assertSuccess(response, 'Sign out all sessions should succeed for premium user');
    assert.notStrictEqual(response.data.sessions, undefined, 'Response should contain sessions count');
  });

  // Test 10.5: Both devices of one person, and nobody else's
  test('two-sessions-of-a-person-come-back-and-a-sign-out-ends-both', async (t) => {
    const { http, admin, accounts } = await emulator();
    const id = '_test-two-devices';
    const room = admin.database().ref(`sessions/${id}`);
    t.after(() => room.remove());
    const device = (owner, platform) => ({ owner, platform, timestampUNIX: 1787000000 });
    const both = { laptop: device(accounts.basic.uid, 'macos'), phone: device(accounts.basic.uid, 'ios') };
    const another = { tablet: device(accounts.admin.uid, 'ios') };
    await room.set({ ...both, ...another });

    const listed = await http.as('basic').get('omega/user/sessions', { id });
    const ended = await http.as('basic').delete('omega/user/sessions', { id });

    assert.deepStrictEqual(listed.data, both);
    assertSuccess(ended, 'Sign out of both devices should succeed');
    assert.strictEqual(ended.data.sessions, 2);
    assert.deepStrictEqual((await room.get()).val(), another);
  });

  // Test 11: Multiple calls are idempotent
  test('delete-idempotent-operation', async () => {
    const http = (await emulator()).http.as('basic');
    // Call twice in a row - both should succeed
    const response1 = await http.delete('omega/user/sessions', {});
    const response2 = await http.delete('omega/user/sessions', {});

    assertSuccess(response1, 'First sign out should succeed');
    assertSuccess(response2, 'Second sign out should succeed (idempotent)');
  });

  // Test 12: Unauthenticated DELETE request fails
  test('delete-unauthenticated-rejected', async () => {
    const { http } = await emulator();
    const response = await http.delete('omega/user/sessions', {});

    assertError(response, 401, 'Sign out all sessions should fail without authentication');
  });
});
