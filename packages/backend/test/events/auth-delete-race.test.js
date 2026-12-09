const uuid = require('uuid');
const assert = require('node:assert/strict');
const { describe, test, emulator, waitTimedOut } = require('@omega.js/backend/test');

/**
 * Test: auth:on-delete race condition
 *
 * Proves the emulator's async on-delete trigger clobbers freshly-recreated docs
 * when you don't wait for it to settle, and that waiting for it to settle works.
 *
 * The production fix uses the emulator's bulk-clear REST API in deleteTestUsers()
 * to avoid triggering on-delete at all during test setup.
 */

// How long, and how often, a case looks for on-create's write and for the
// doc's removal.
const READY_WAIT = { timeout: 15000, interval: 300 };
const GONE_WAIT = { timeout: 10000, interval: 200 };

/**
 * Pass once auth:on-create has written the user doc with its api keys.
 * @param {object} userRef - The user's doc
 * @param {string} why - The failure message
 */
async function assertReady(userRef, why) {
  const data = (await userRef.get()).data();
  assert.ok(data?.metadata?.tag === 'auth:on-create' && data.api?.clientId && data.api?.privateKey, why);
}

/**
 * Wait for the user doc to be gone. Only on-delete removes it here, so a doc
 * gone after an auth delete is that trigger's delete landed.
 * @param {object} t - The case
 * @param {object} userRef - The user's doc
 */
async function settleGone(t, userRef) {
  await t.waitFor(async () => assert.ok(!(await userRef.get()).exists, `${userRef.path} is gone`), GONE_WAIT);
}

describe('auth:on-delete race condition (create → delete → recreate)', () => {
  test('baseline-create-and-verify', async (t) => {
    const { omega } = await emulator();
    const admin = omega.firebase.admin;
    const testUid = '_test-race-baseline';
    const testEmail = '_test.race-baseline@test.com';
    const userRef = admin.firestore().doc(`users/${testUid}`);

    await admin.auth().deleteUser(testUid).catch(() => {});
    await settleGone(t, userRef);

    await admin.auth().createUser({
      uid: testUid,
      email: testEmail,
      password: uuid.v4(),
      emailVerified: true,
    });

    await t.waitFor(() => assertReady(userRef, 'on-create should complete and write api keys'), READY_WAIT);

    const doc = await userRef.get();
    assert.ok(doc.data()?.api?.clientId, 'doc should have api.clientId');
    assert.ok(doc.data()?.api?.privateKey, 'doc should have api.privateKey');

    await admin.auth().deleteUser(testUid).catch(() => {});
    await settleGone(t, userRef);
  });

  test('no-wait-gets-clobbered', async (t) => {
    const { omega } = await emulator();
    const admin = omega.firebase.admin;
    const testUid = '_test-race-no-wait';
    const testEmail = '_test.race-no-wait@test.com';
    const userRef = admin.firestore().doc(`users/${testUid}`);

    await admin.auth().deleteUser(testUid).catch(() => {});
    await settleGone(t, userRef);

    // Create and wait for doc to be fully ready
    await admin.auth().createUser({
      uid: testUid, email: testEmail,
      password: uuid.v4(), emailVerified: true,
    });
    await t.waitFor(() => assertReady(userRef, 'First create should produce api keys'), READY_WAIT);
    const firstKey = (await userRef.get()).data().api.privateKey;

    // Delete auth user (do NOT wait for doc to disappear), then recreate
    await admin.auth().deleteUser(testUid);
    await admin.auth().createUser({
      uid: testUid, email: testEmail,
      password: uuid.v4(), emailVerified: true,
    });

    // on-create writes a fresh doc only once on-delete has removed the first, so
    // a fresh key is the race settled without a clobber; none in on-create's
    // window means on-create kept the first doc and on-delete then removed it.
    const survived = await t.waitFor(async () => {
      const data = (await userRef.get()).data();
      assert.ok(data?.api?.privateKey && data.api.privateKey !== firstKey, 'the re-create wrote a fresh doc');
    }, READY_WAIT).then(() => true, (error) => {
      if (!waitTimedOut(error)) throw error;
      return false;
    });

    // The race resolves either way: an on-delete that finishes BEFORE the
    // re-create's onCreate never clobbers, by scheduler luck, not a fix.
    // Only the clobber outcome is assertable; the benign ordering skips.
    if (survived) {
      await admin.auth().deleteUser(testUid).catch(() => {});
      await settleGone(t, userRef);
      return t.skip('on-delete completed before the re-create this run, so the race did not manifest');
    }

    assert.strictEqual((await userRef.get()).exists, false, 'the late on-delete clobbered the re-created account\'s doc');

    await admin.auth().deleteUser(testUid).catch(() => {});
    await settleGone(t, userRef);
  });

  test('wait-for-gone-survives', async (t) => {
    const { omega } = await emulator();
    const admin = omega.firebase.admin;
    const testUid = '_test-race-wait-gone';
    const testEmail = '_test.race-wait-gone@test.com';
    const userRef = admin.firestore().doc(`users/${testUid}`);

    await admin.auth().deleteUser(testUid).catch(() => {});
    await settleGone(t, userRef);

    await admin.auth().createUser({
      uid: testUid, email: testEmail,
      password: uuid.v4(), emailVerified: true,
    });
    await t.waitFor(() => assertReady(userRef, 'First create should produce api keys'), READY_WAIT);

    // Delete and WAIT for doc to disappear before recreating
    await admin.auth().deleteUser(testUid);
    await settleGone(t, userRef);

    await admin.auth().createUser({
      uid: testUid, email: testEmail,
      password: uuid.v4(), emailVerified: true,
    });
    await t.waitFor(() => assertReady(userRef, 'Second create should produce api keys'), READY_WAIT);

    // The one on-delete already landed its delete before the re-create, so no
    // clobber is left to come: the doc on-create just wrote is the doc that stays.
    const doc = await userRef.get();
    assert.ok(doc.exists && doc.data().api.clientId, 'Doc should survive when we wait for on-delete to settle first');

    await admin.auth().deleteUser(testUid).catch(() => {});
    await settleGone(t, userRef);
  });
});
