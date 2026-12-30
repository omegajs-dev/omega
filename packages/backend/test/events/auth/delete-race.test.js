/**
 * Test: an account that is deleted and made again under its id. Google tells the backend of the
 * deletion in its own time, so the word of it may come once the new account stands: that one
 * keeps its record. And one made after the deletion has settled starts with a record of its own.
 *
 * On the running stack, whose own functions make the records and run the deletion's job.
 */
const uuid = require('uuid');
const assert = require('node:assert/strict');
const { describe, test, emulator, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const Context = require('../../../dist/omega/context.js');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const { WAITING } = require('../../../dist/omega/libraries/person/deletion-job.js');
const onDelete = loadHandler(require.resolve('../../../dist/omega/events/auth/on-delete.js'));

const WAIT = { timeout: SPAWN_TIMEOUT, interval: 200 };

/** An account's record once auth:on-create has written it with its API key. */
function ready(t, userRef) {
  return t.waitFor(async () => {
    const data = (await userRef.get()).data();
    assert.ok(data?.metadata?.tag === 'auth:on-create' && data.api?.clientId && data.api?.privateKey, 'on-create writes the record');

    return data;
  }, WAIT);
}

/** Pass once a document is gone, which the deletion's job alone removes. */
const gone = (t, ref) => t.waitFor(async () => assert.ok(!(await ref.get()).exists, `${ref.path} is gone`), WAIT);

/** Pass once the deletion's job waits for its second look: until then a next deletion of the id finds it running. */
const settled = (t, ref) => t.waitFor(async () => assert.strictEqual((await ref.get()).data()?.status, WAITING, `${ref.path} waits`), WAIT);

/** An account of the case's own on the run's stack, which ends with it. */
async function ownAccount(t, uid) {
  const { omega } = await emulator();
  const admin = omega.firebase.admin;
  const userRef = admin.firestore().doc(`users/${uid}`);
  const email = `${uid.replace('-', '.')}@example.com`;
  t.after(async () => {
    await admin.auth().deleteUser(uid).catch(() => {});
    await gone(t, userRef);
  });

  return {
    omega,
    admin,
    userRef,
    email,
    create: () => admin.auth().createUser({ uid, email, password: uuid.v4(), emailVerified: true }),
  };
}

describe('an account that is deleted and made again under its id', () => {
  test('word of the deletion that comes late leaves the new account its record', async (t) => {
    const uid = '_test-race-late';
    const { omega, admin, userRef, email, create } = await ownAccount(t, uid);
    await create();
    const record = await ready(t, userRef);

    // The event of the account before it, on its way while this one was made
    await onDelete({
      ctx: new Context(omega, {}, { functionName: 'omega_authOnDelete' }),
      omega,
      user: { uid, email },
      context: { eventType: 'providers/firebase.auth/eventTypes/user.delete' },
    });
    await gone(t, admin.firestore().doc(`users-deletions/${uid}`));

    assert.deepStrictEqual((await userRef.get()).data(), record);
  });

  test('one made after the deletion has settled has a record of its own', async (t) => {
    const { admin, userRef, create } = await ownAccount(t, '_test-race-settled');
    const { uid } = await create();
    const first = await ready(t, userRef);

    await admin.auth().deleteUser(uid);
    await gone(t, userRef);
    await settled(t, admin.firestore().doc(`users-deletions/${uid}`));
    await create();
    const second = await ready(t, userRef);

    assert.notStrictEqual(second.api.privateKey, first.api.privateKey);
  });
});
