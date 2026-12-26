// Main-process test for lib/auth.js's desktop:auth:account-resolved intake: a
// brand's own top-level key on the pushed document survives into main's `auth.user`.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');
const { User } = require('../../../dist/vendor/account/index.js');
const { stagedSession } = require('../../../dist/vendor/devkit/test/staged-session.js');

describe('auth brand keys (main)', () => {
  inApp('main', ({ test, steps, omega }) => {
    const step = steps();

    test('account-resolved intake: a brand key on the pushed document lands on auth.user', step(async () => {
      const auth = omega.auth;
      const origAuth = auth._firebaseAuth;
      const origBroadcast = omega.ipc.broadcast;
      omega.ipc.broadcast = () => {};

      // What a signed-in renderer pushes: its stored document, here carrying a
      // key the framework does not own beside the ones it does
      const IDENTITY = { uid: 'u-brand', email: 'brand@y.z', displayName: 'B', photoURL: null, emailVerified: true };
      const DOCUMENT = {
        ...new User({ subscription: { product: { id: 'premium' }, status: 'active' } }, IDENTITY).toJSON(),
        notes: { created: 3 },
      };

      try {
        auth._firebaseAuth = stagedSession({ uid: 'u-brand', email: 'brand@y.z' });
        const res = await omega.ipc.invoke('desktop:auth:account-resolved', { uid: 'u-brand', document: DOCUMENT, identity: IDENTITY });

        return {
          accepted: res.accepted,
          notes: auth.user.notes,
          storedNotesCreated: auth.user.toJSON().notes.created,
          plan: auth.user.plan,
        };
      } finally {
        // A case that failed midway still leaves main signed out for the suites after it
        if (auth.user.authenticated) auth._handleAuthStateChange(null);
        auth._firebaseAuth = origAuth;
        omega.ipc.broadcast = origBroadcast;
      }
    }), ({ accepted, notes, storedNotesCreated, plan }) => {
      assert.strictEqual(accepted, true);
      assert.deepStrictEqual(notes, { created: 3 });
      assert.strictEqual(storedNotesCreated, 3);
      assert.strictEqual(plan, 'premium', 'the framework keys still resolve beside it');
    });
  });
});
