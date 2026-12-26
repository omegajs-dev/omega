// lib/background-auth.js: a brand's own top-level key on the document a page pushes
// survives into the background's `auth.user`. The push is a real message from a real
// popup to the real worker, whose session alone is staged: a signed-in worker session
// needs the auth emulator, which the e2e-extension lane drives.

const assert = require('node:assert/strict');
const { describe, test, before, after } = require('@omega.js/extension/test');
const { chromeMissing } = require('../../../dist/vendor/devkit/test/browser.js');
const { omegaExtension } = require('../../lib/_omega-extension.js');

const IDENTITY = { uid: 'user-brand', email: 'brand@example.com', displayName: 'Brand', photoURL: null, emailVerified: true };
const DOCUMENT = { subscription: { product: { id: 'premium' }, status: 'active' }, notes: { created: 3 } };

describe('Background auth: a brand\'s own user keys', { skip: chromeMissing(__dirname) }, () => {
  let extension;
  before(async () => { extension = await omegaExtension(); });
  after(() => extension?.close());

  test('background auth.user keeps a brand key of the pushed document', async (t) => {
    const popup = await extension.openPage(t, 'popup');
    const signedOut = await extension.inWorker(({ uid, email }) => {
      omega.auth._firebaseAuth = stagedSession({ uid, email });
      return omega.auth.user.authenticated;
    }, IDENTITY);

    const answer = await popup.run((payload) => omega.messenger.send({ destination: 'background', command: 'omega:syncAuth', payload }), { ...IDENTITY, document: DOCUMENT });
    const { uid, plan, notes, document } = await extension.inWorker(() => {
      const { user } = omega.auth;
      return { uid: user.uid, plan: user.plan, notes: user.notes, document: user.toJSON() };
    });

    assert.strictEqual(signedOut, false);
    assert.deepStrictEqual(answer, { needsSync: false, signInWaiting: false });
    assert.strictEqual(uid, IDENTITY.uid);
    assert.deepStrictEqual(notes, { created: 3 });
    assert.strictEqual(document.notes.created, 3);
    assert.strictEqual(plan, 'premium', 'the framework keys still resolve beside it');
  });
});
