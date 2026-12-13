// Build-layer test for lib/background-auth.js: a brand's own top-level key on
// the document a page pushes survives into the background's `auth.user`.
//
// Loaded for real the way omega.test.js loads the background: src/omega.js and
// lib/background-auth.js, with `chrome.runtime` present while they load
// (utils/chrome-runtime.js).

const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/extension/test');
const { withRuntime, importWithRuntime } = require('../../../dist/test/utils/chrome-runtime.js');

const IDENTITY = { uid: 'user-brand', email: 'brand@example.com', displayName: 'Brand', photoURL: null, emailVerified: true };
const DOCUMENT = { subscription: { product: { id: 'premium' }, status: 'active' }, notes: { created: 3 } };

describe('Background auth: a brand\'s own user keys', () => {
  const step = steps();

  test('background auth.user keeps a brand key of the pushed document', step(async () => {
    const { Omega } = await importWithRuntime('omega.js');
    const { BackgroundAuth } = await importWithRuntime('lib', 'background-auth.js');

    const auth = new BackgroundAuth(withRuntime(() => new Omega('background')));

    // The worker's session, signed in as the page's uid. The one seam: a real
    // signed-in worker session needs the auth emulator, which the
    // e2e-extension lane drives.
    auth._firebaseAuth = { currentUser: { uid: IDENTITY.uid, email: IDENTITY.email } };

    assert.deepStrictEqual(await auth.handleSyncAuth({ ...IDENTITY, document: DOCUMENT }), { needsSync: false });
    assert.strictEqual(auth.user.constructor.name, 'User');
    assert.deepStrictEqual(auth.user.notes, { created: 3 });
    assert.strictEqual(auth.user.toJSON().notes.created, 3);
    assert.strictEqual(auth.user.plan, 'premium', 'the framework keys still resolve beside it');

    auth.handleAuthStateChange(null);
  }));
});
