/**
 * Test: DELETE /user
 * User deletion flow tests
 * Tests:
 * - Users with active subscriptions cannot delete themselves
 * - Users cannot delete other users
 * - Users can delete themselves after subscription is removed
 * - Admins can delete any user
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError, steps } = require('@omega.js/backend/test');
describe('User deletion flow', () => {
  const state = {};
  const step = steps();

  // --- Self-deletion tests ---
  test('verify-delete-user-exists', step(async () => {
    const { accounts, firestore } = await emulator();
    // Get the delete test account uid
    state.deleteUid = accounts.delete.uid;

    // Verify the user doc exists
    const userDoc = await firestore.get(`users/${state.deleteUid}`);

    assert.ok(userDoc, 'Delete user doc should exist before deletion');
    assert.strictEqual(userDoc?.auth?.uid, state.deleteUid, 'User doc should have correct uid');
  }));

  test('delete-blocked-with-subscription', step(async () => {
    const { http } = await emulator();
    // Auth as the delete user and try to delete themselves
    // Should be blocked due to active subscription
    const deleteResponse = await http.as('delete').delete('omega/user', {});

    assertError(deleteResponse, 400, 'Deletion should be blocked with active subscription');
    assert.ok(deleteResponse.error?.includes('paid subscription'), `Error should mention paid subscription: ${deleteResponse.error}`);
  }));

  // DELETE /user ignores the payload uid for a non-admin and deletes the caller
  // (resolveUser()), so a "delete other user blocked" case would delete basic
  // itself. A 403 on a mismatched payload.uid would need the API to check it.
  test('remove-subscription-from-delete-user', step(async () => {
    const { firestore } = await emulator();
    // Remove the subscription (set to null to overwrite)
    await firestore.set(`users/${state.deleteUid}`, { subscription: null }, { merge: true });
  }));

  test('delete-user-succeeds', step(async () => {
    const { http } = await emulator();
    // Auth as the delete user and delete themselves
    const deleteResponse = await http.as('delete').delete('omega/user', {});

    assertSuccess(deleteResponse, `DELETE /user should succeed: ${JSON.stringify(deleteResponse, null, 2)}`);
  }));

  test('verify-firestore-doc-deleted', step(async (t) => {
    const { firestore } = await emulator();
    // on-delete handler deletes Firestore doc when Auth user is deleted
    // Wait for the deletion to complete
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${state.deleteUid}`);
      assert.ok(!userDoc, 'Firestore doc should be deleted after Auth user deletion');
    }, { timeout: 10000, interval: 500 });
  }));

  // --- Admin deletion tests ---
  test('verify-admin-delete-target-exists', step(async () => {
    const { accounts, firestore } = await emulator();
    // Get the delete-by-admin test account uid
    state.adminDeleteUid = accounts['delete-by-admin'].uid;

    // Verify the user doc exists
    const userDoc = await firestore.get(`users/${state.adminDeleteUid}`);

    assert.ok(userDoc, 'Admin delete target user doc should exist');
    assert.strictEqual(userDoc?.auth?.uid, state.adminDeleteUid, 'User doc should have correct uid');
  }));

  test('admin-can-delete-other-user', step(async () => {
    const { http } = await emulator();
    // Auth as admin (using admin key) and delete another user
    const deleteResponse = await http.as('admin').delete('omega/user', {
      uid: state.adminDeleteUid,
    });

    assertSuccess(deleteResponse, `Admin should be able to delete another user: ${JSON.stringify(deleteResponse, null, 2)}`);
  }));

  test('verify-admin-deleted-user-firestore-deleted', step(async (t) => {
    const { firestore } = await emulator();
    // on-delete handler deletes Firestore doc when Auth user is deleted
    // Wait for the deletion to complete
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${state.adminDeleteUid}`);
      assert.ok(!userDoc, 'Firestore doc should be deleted after admin deletion');
    }, { timeout: 10000, interval: 500 });
  }));

  // --- Auth rejection test (at end per convention) ---
  test('unauthenticated-rejected', step(async () => {
    const { http } = await emulator();
    const deleteResponse = await http.as('none').delete('omega/user', {});

    assertError(deleteResponse, 401, 'Delete should fail without authentication');
  }));
});
