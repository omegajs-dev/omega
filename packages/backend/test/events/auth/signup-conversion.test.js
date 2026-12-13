/**
 * Test: auth:on-create fires NO conversion.
 *
 * An auth trigger has no HTTP request behind it, so it has no IP, user agent,
 * platform cookies or attribution to match on. The server half of `sign_up` fires
 * from `routes/user/signup` (analytics/signup-conversion.test.js), and a second
 * fire here would count one registration twice.
 *
 * No Auth user is created, so the emulator's own trigger never races this one;
 * the doc it writes is deleted afterwards.
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const onCreate = loadHandler(require.resolve('../../../dist/omega/events/auth/on-create.js'));
const assert = require('node:assert/strict');
const { describe, test, emulator, captureConsole } = require('@omega.js/backend/test');
const Context = require('../../../dist/omega/context.js');

const EVENT_CONTEXT = {
  eventType: 'providers/firebase.auth/eventTypes/user.create',
  resource: { service: 'firebaseauth.googleapis.com' },
};

// A brand-new account, in the UserRecord shape the 1st-gen trigger delivers.
function newUserRecord(providerId) {
  const uid = `_test-signup-conversion-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

  return {
    uid: uid,
    email: `${uid}@test.invalid`,
    displayName: 'Casey Buyer',
    metadata: { creationTime: new Date().toISOString() },
    providerData: [{ providerId: providerId, email: `${uid}@test.invalid`, displayName: 'Casey Buyer' }],
  };
}

/** Run the real handler for a brand-new user in case `t`; hand back any delivery lines. */
async function runHandler(t, { omega, user }) {
  const ctx = new Context(omega, {}, { functionName: 'omega_authOnCreate' });
  const admin = omega.firebase.admin;

  const calls = captureConsole(t, ['log', 'debug', 'error'], { raw: true });
  await onCreate({
    omega: omega,
    ctx: ctx,
    user: user,
    context: EVENT_CONTEXT,
  });

  const delivery = calls.log
    .map((args) => String(args[1]))
    .filter((line) => line.startsWith('deliverConversion: '));

  return { calls: calls, delivery: delivery };
}

describe('auth:on-create writes the doc and fires no conversion (the post-auth request owns sign_up)', () => {
  test('a-new-account-writes-its-doc-and-delivers-nothing', async (t) => {
    const { firestore, omega } = await emulator();
    const user = newUserRecord('password');

    try {
      const { delivery } = await runHandler(t, { omega: omega, user: user });

      assert.deepStrictEqual(delivery, [], `the trigger must fire no conversion, the post-auth request owns it: ${delivery.join(' | ')}`);

      // And the account it is about actually landed.
      assert.strictEqual(await firestore.exists(`users/${user.uid}`), true, 'the handler still writes the user doc');
    } finally {
      await firestore.delete(`users/${user.uid}`);
    }
  });

  test('a-provider-signup-delivers-nothing-either', async (t) => {
    const { firestore, omega } = await emulator();
    const user = newUserRecord('google.com');

    try {
      const { delivery } = await runHandler(t, { omega: omega, user: user });

      assert.deepStrictEqual(delivery, [], `no signup path fires from the trigger: ${delivery.join(' | ')}`);
    } finally {
      await firestore.delete(`users/${user.uid}`);
    }
  });

  test('an-existing-account-fires-nothing', async (t) => {
    const { accounts, firestore, omega } = await emulator();
    // A provider link or a re-fired trigger is not a registration. The
    // handler returns at its "already exists" branch, before any work.
    const existing = await omega.firebase.admin.auth().getUser(accounts.basic.uid);

    assert.strictEqual(await firestore.exists(`users/${existing.uid}`), true, 'precondition: the persona already has a doc');

    const { delivery } = await runHandler(t, { omega: omega, user: existing });

    assert.deepStrictEqual(delivery, [], `an existing account must fire no conversion: ${delivery.join(' | ')}`);
  });
});
