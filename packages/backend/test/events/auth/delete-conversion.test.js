/**
 * Test: auth:on-delete fires `user_delete` as a CANONICAL conversion.
 *
 * It goes through `deliverConversion`, so the consent gate and the catalog's
 * per-provider walk apply to it. The dedupe id is `user_delete.<uid>`: a
 * redelivered trigger reports the same event, not a second one. The consent
 * snapshot is read BEFORE the delete, which is the moment it stops existing; an
 * ABSENT one GRANTS, so an account predating the consent system still counts.
 *
 * Real handler, omega, ctx and Firestore delete. The doc is seeded directly and
 * the UserRecord is a plain object, so the emulator's own trigger never races it.
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const onDelete = loadHandler(require.resolve('../../../dist/omega/events/auth/on-delete.js'));
const assert = require('node:assert/strict');
const { describe, test, emulator, captureConsole } = require('@omega.js/backend/test');
const Context = require('../../../dist/omega/context.js');

const EVENT_CONTEXT = {
  eventType: 'providers/firebase.auth/eventTypes/user.delete',
  resource: { service: 'firebaseauth.googleapis.com' },
};

function testUid() {
  return `_test-delete-conversion-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

/** Seed a user doc, run the real handler against it in case `t`, hand back the delivery lines. */
async function runHandler(t, { omega, uid, doc }) {
  const ctx = new Context(omega, {}, { functionName: 'omega_authOnDelete' });
  const admin = omega.firebase.admin;

  await admin.firestore().doc(`users/${uid}`).set(doc);

  const calls = captureConsole(t, ['log', 'debug', 'error'], { raw: true });
  await onDelete({
    omega: omega,
    ctx: ctx,
    user: { uid: uid, email: `${uid}@test.invalid` },
    context: EVENT_CONTEXT,
  });

  const delivery = calls.log
    .map((args) => String(args[1]))
    .filter((line) => line.startsWith('deliverConversion: '));

  return { calls: calls, delivery: delivery };
}

describe('auth:on-delete fires the canonical user_delete conversion', () => {
  test('a-deleted-account-fires-user-delete-with-the-uid-derived-dedupe-id', async (t) => {
    const { firestore, omega } = await emulator();
    const uid = testUid();

    try {
      const { delivery } = await runHandler(t, {
        omega: omega,
        uid: uid,
        doc: { auth: { uid: uid, email: `${uid}@test.invalid` } },
      });

      assert.strictEqual(delivery.length, 1, `expected one conversion delivery, got ${delivery.length}: ${delivery.join(' | ')}`);
      assert.strictEqual(delivery[0].startsWith('deliverConversion: user_delete →'), true, delivery[0]);
      assert.strictEqual(delivery[0].includes(`(event_id=user_delete.${uid})`), true, `the uid is what the deletion is about: ${delivery[0]}`);

      // GA4 only: an account ending is nothing an ad platform maps.
      for (const provider of ['meta', 'tiktok']) {
        assert.strictEqual(delivery[0].includes(`${provider} skipped (no mapping)`), true, `${provider} has no mapping: ${delivery[0]}`);
      }

      // An account with no snapshot at all is still counted.
      assert.strictEqual(delivery[0].includes('google skipped (consent'), false, `an absent snapshot grants: ${delivery[0]}`);
      assert.strictEqual(await firestore.exists(`users/${uid}`), false, 'the handler still deletes the doc');
    } finally {
      await firestore.delete(`users/${uid}`);
    }
  });

  test('a-declined-snapshot-read-before-the-delete-blocks-the-fire', async (t) => {
    const { firestore, omega } = await emulator();
    const uid = testUid();

    try {
      const { delivery } = await runHandler(t, {
        omega: omega,
        uid: uid,
        doc: {
          auth: { uid: uid, email: `${uid}@test.invalid` },
          trackingConsent: { analytics: false, marketing: false, region: 'opt-in', version: 1 },
        },
      });

      assert.strictEqual(delivery.length, 1, delivery.join(' | '));
      assert.strictEqual(delivery[0].includes('google skipped (consent: analytics)'), true, `the snapshot the doc carried still gates the fire after the doc is gone: ${delivery[0]}`);
    } finally {
      await firestore.delete(`users/${uid}`);
    }
  });
});
