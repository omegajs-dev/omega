/**
 * Test: POST /payments/intent refuses a purchaser this project does not have.
 *
 * A checkout for a uid with no auth user, or no user doc behind it, would end as
 * a webhook with nowhere to write, so the route refuses before the provider is
 * called: no session, no intent doc, no half-written account.
 *
 * Direct handler calls against the REAL emulator (the _route-harness technique):
 * the auth store and the user doc are the actual ones, and a uid with only half
 * the pair is a state no persona can be seeded into.
 */
const { buildUser, callHandler } = require('../../../lib/_route-harness.js');
const { TEST_ACCOUNT_PASSWORD } = require('../../../../dist/test/test-accounts.js');

const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../../../dist/omega/routes/payments/intent/post.js'));
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');

const NO_AUTH_UID = '_test-intent-no-auth-user';
const NO_DOC_UID = '_test-intent-no-user-doc';

/** A checkout request for a paid product, as a signed-in caller sends it */
function checkout(omega, uid, { productId }) {
  const doc = uid === null
    // The omega-admin-key lane: authenticated, carrying no user at all
    ? { roles: { admin: true } }
    : { auth: { uid: uid, email: `${uid}@example.com` } };

  return callHandler({
    omega,
    handler,
    functionName: 'payments-intent',
    user: buildUser(doc),
    data: {
      provider: 'test',
      productId: productId,
      frequency: 'monthly',
    },
  });
}

/** The brand's first paid product: the one a real checkout would name */
function paidProductId(t, config) {
  const product = (config.payment?.products || []).find(p => p.id !== 'basic' && p.unitAmount);

  if (!product) {
    t.skip('No paid product configured in this brand');
    return null;
  }

  return product.id;
}

describe('Payment intent refuses a purchaser without both an auth user and a user doc', () => {
  test('refuses a purchaser with no auth user', async (t) => {
    const { firestore, omega, config } = await emulator();
    const productId = paidProductId(t, config);
    if (!productId) return;

    const sent = await checkout(omega, NO_AUTH_UID, { productId });

    assert.strictEqual(sent.code, 403, `A uid this project has no auth user for must be refused, got ${sent.code}: ${sent.body}`);
    assert.strictEqual(await firestore.exists(`users/${NO_AUTH_UID}`), false, 'The refusal writes nothing: no user doc is created by a checkout');
  });

  test('refuses an authenticated caller carrying no uid at all', async (t) => {
    const { omega, config } = await emulator();
    // The admin-key lane authenticates without a user token, so the uid the
    // guard looks up is empty: a lookup that THROWS, and a 500 is not a
    // refusal. It has to come back as the same loud 403.
    const productId = paidProductId(t, config);
    if (!productId) return;

    const sent = await checkout(omega, null, { productId });

    assert.strictEqual(sent.code, 403, `A caller with no uid must be refused, got ${sent.code}: ${sent.body}`);
  });

  test('refuses a purchaser whose user doc is missing', async (t) => {
    const { firestore, omega, config } = await emulator();
    const productId = paidProductId(t, config);
    if (!productId) return;
    const admin = omega.firebase.admin;

    await admin.auth().deleteUser(NO_DOC_UID).catch(() => null);
    // Seeding's own createUser shape, password included ON PURPOSE: a
    // passwordless record carries no providerData, which auth:on-create reads
    // as anonymous and skips: and the wait below would then never come back
    await admin.auth().createUser({
      uid: NO_DOC_UID,
      email: `${NO_DOC_UID}@example.com`,
      password: TEST_ACCOUNT_PASSWORD,
      emailVerified: true,
    });

    try {
      // auth:on-create writes the doc: wait for it, THEN remove it, so nothing
      // lands behind the delete and the handler reads a genuinely absent doc
      await t.waitFor(async () => {
        const created = await firestore.exists(`users/${NO_DOC_UID}`);
        assert.ok(created);
      }, { timeout: 20000, interval: 250 });
      await firestore.delete(`users/${NO_DOC_UID}`);

      const sent = await checkout(omega, NO_DOC_UID, { productId: productId });

      assert.strictEqual(sent.code, 403, `An auth user with no user doc must be refused, got ${sent.code}: ${sent.body}`);
      assert.strictEqual(await firestore.exists(`users/${NO_DOC_UID}`), false, 'The refusal writes nothing: the doc a signup owns is not created here');
    } finally {
      await admin.auth().deleteUser(NO_DOC_UID).catch(() => null);
      await firestore.delete(`users/${NO_DOC_UID}`).catch(() => null);
    }
  });

  test('a real account gets past the guard', async () => {
    const { accounts, omega } = await emulator();
    // A product the brand does not sell: the 400 it earns proves the request
    // reached the route's own validation, and no provider is ever called
    const sent = await checkout(omega, accounts['basic'].uid, { productId: '_test-nonexistent-product' });

    assert.strictEqual(sent.code, 400, `A seeded persona has both halves and must get past the guard, got ${sent.code}: ${sent.body}`);
    assert.match(`${sent.body}`, /not found/i, 'The rejection should be the product lookup, not the purchaser guard');
  });
});
