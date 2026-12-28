/**
 * Test: POST /user/api-keys
 * Tests the user regenerate API keys endpoint
 * This is a suite because we need to track state and restore original keys
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError, steps } = require('@omega.js/backend/test');
const { ADMIN, ownBackend } = require('../../lib/_request-lines.js');

test('an admin who names an account nobody has gets a 404, and no record is made for it', async (t) => {
  const { ask, changed } = await ownBackend(t, { docs: ADMIN.docs });

  for (const uid of ['nobody', 'nobody/below/another']) {
    const { status, text } = await ask({ method: 'POST', path: '/omega/user/api-keys', key: ADMIN.key, body: { uid } });

    assert.strictEqual(status, 404, `${uid}: ${text}`);
    assert.match(text, /^User not found/);
  }

  assert.deepStrictEqual(await changed(), []);
});

describe('User regenerate API keys', () => {
  const state = {};
  const step = steps();

  // Test 1: Store original keys
  test('store-original-keys', step(async () => {
    const { accounts, firestore } = await emulator();
    // Get the basic account's current keys to restore later
    const userDoc = await firestore.get(`users/${accounts.basic.uid}`);

    assert.ok(userDoc, 'User doc should exist');
    assert.notStrictEqual(userDoc.api.clientId, undefined, 'User should have clientId');
    assert.notStrictEqual(userDoc.api.privateKey, undefined, 'User should have privateKey');

    state.originalClientId = userDoc.api.clientId;
    state.originalPrivateKey = userDoc.api.privateKey;

    assert.ok(state.originalClientId, 'Original clientId should exist');
    assert.ok(state.originalPrivateKey, 'Original privateKey should exist');
  }));

  // Test 2: Regenerate both keys (default)
  test('regenerate-both-keys', step(async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/user/api-keys', {});

    assertSuccess(response, 'Regenerate API keys should succeed');
    assert.notStrictEqual(response.data.clientId, undefined, 'Response should contain new clientId');
    assert.notStrictEqual(response.data.privateKey, undefined, 'Response should contain new privateKey');

    // Keys should be different from original
    assert.notStrictEqual(response.data.clientId, state.originalClientId, 'New clientId should be different from original');
    assert.notStrictEqual(response.data.privateKey, state.originalPrivateKey, 'New privateKey should be different from original');

    // Store new keys for verification
    state.newClientId = response.data.clientId;
    state.newPrivateKey = response.data.privateKey;
  }));

  // Test 3: Verify keys are persisted in Firestore
  test('verify-keys-persisted', step(async () => {
    const { accounts, firestore } = await emulator();
    const userDoc = await firestore.get(`users/${accounts.basic.uid}`);

    assert.strictEqual(userDoc.api.clientId, state.newClientId, 'Persisted clientId should match returned value');
    assert.strictEqual(userDoc.api.privateKey, state.newPrivateKey, 'Persisted privateKey should match returned value');
  }));

  // Test 4: Regenerate only clientId
  // Note: After test 2, the privateKey changed so we need to use the new one
  test('regenerate-only-clientId', step(async () => {
    const { http } = await emulator();
    // Use the new privateKey from test 2 since old one is invalid
    const response = await http.withPrivateKey(state.newPrivateKey).post('omega/user/api-keys', {
      keys: ['clientId'],
    });

    assertSuccess(response, 'Regenerate clientId only should succeed');
    assert.notStrictEqual(response.data.clientId, undefined, 'Response should contain new clientId');
    assert.ok(!response.data.privateKey, 'Response should NOT contain privateKey when only clientId requested');
    assert.notStrictEqual(response.data.clientId, state.newClientId, 'New clientId should be different from previous');
  }));

  // Test 5: Regenerate only privateKey
  test('regenerate-only-privateKey', step(async () => {
    const { http, accounts, firestore } = await emulator();
    // Get current clientId to verify it stays the same
    const beforeDoc = await firestore.get(`users/${accounts.basic.uid}`);
    const currentClientId = beforeDoc.api.clientId;

    // Still use newPrivateKey since test 4 didn't change it
    const response = await http.withPrivateKey(state.newPrivateKey).post('omega/user/api-keys', {
      keys: ['privateKey'],
    });

    assertSuccess(response, 'Regenerate privateKey only should succeed');
    assert.notStrictEqual(response.data.privateKey, undefined, 'Response should contain new privateKey');
    assert.ok(!response.data.clientId, 'Response should NOT contain clientId when only privateKey requested');

    // Verify clientId stayed the same
    const afterDoc = await firestore.get(`users/${accounts.basic.uid}`);
    assert.strictEqual(afterDoc.api.clientId, currentClientId, 'clientId should remain unchanged when only privateKey regenerated');
  }));

  // Test 6: Unauthenticated request fails
  test('unauthenticated-rejected', step(async () => {
    const { http } = await emulator();
    const response = await http.as('none').post('omega/user/api-keys', {});

    assertError(response, 401, 'Regenerate API keys should fail without authentication');
  }));

  // Test 7: Restore original keys
  test('restore-original-keys', step(async () => {
    const { accounts, firestore } = await emulator();
    // Restore original keys so other tests aren't affected
    await firestore.set(`users/${accounts.basic.uid}`, {
      api: {
        clientId: state.originalClientId,
        privateKey: state.originalPrivateKey,
      },
    }, { merge: true });
  }));
});
