const uuid = require('uuid');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
const capture = require('../../../dist/test/utils/email-capture.js');

/**
 * Test: test/reset-account
 *
 * The dev-only reset: a journey mutates its persona, and this route puts
 * that persona back to the shape the seeder defines: user doc AND canonical
 * purchase record: for the CALLER's own account only.
 */
describe('Reset a seeded persona back to its seed (development/testing only)', () => {
  // Test 1: The route is authenticated: an anonymous caller cannot reset anything
  test('requires-auth', async () => {
    const { http } = await emulator();
    const response = await http.post('omega/test/reset-account');

    assertError(response, 401, 'An unauthenticated caller must be refused');
  });

  // Test 2: A mutated journey persona comes back to its seed: including the
  // order fixture the seeder itself never writes
  test('mutated-persona-returns-to-seed', async (t) => {
    const { accounts, firestore, config } = await emulator();
    const http = (await emulator()).http.as('journey-flows-cancel');
    const uid = accounts['journey-flows-cancel'].uid;
    const paidProduct = config.payment.products.find((product) => product.id !== 'basic' && product.unitAmount);
    const seededOrderId = '_test-order-journey-flows-cancel';
    const strayOrderId = '_test-order-journey-flows-cancel-stray';

    // The persona starts on the paid plan with its purchase record beside it
    await firestore.set(`payments-orders/${seededOrderId}`, {
      id: seededOrderId,
      type: 'subscription',
      owner: uid,
      unified: { product: { id: paidProduct.id, name: paidProduct.name }, status: 'active' },
    });

    // Mutate it the way a cancel journey would: a cancelling subscription,
    // a second order bought along the way, and a field the seed never had
    // (the one thing a MERGE could never clean up: it proves the account
    // was rebuilt rather than patched).
    await firestore.set(`users/${uid}`, {
      subscription: { status: 'cancelled', cancellation: { pending: true }, product: { id: 'basic' } },
      _resetProbe: 'journey-residue',
    }, { merge: true });
    await firestore.set(`payments-orders/${strayOrderId}`, {
      id: strayOrderId,
      type: 'subscription',
      owner: uid,
      unified: { product: { id: paidProduct.id, name: paidProduct.name }, status: 'active' },
    });
    await firestore.delete(`payments-orders/${seededOrderId}`);

    const response = await http.post('omega/test/reset-account');

    assertSuccess(response, 'A seeded persona should be resettable');
    assert.strictEqual(response.data.persona, 'journey-flows-cancel', 'The route should name the persona it reset');
    assert.strictEqual(response.data.uid, uid, 'It should reset the CALLER, not some other account');
    assert.strictEqual(response.data.orderId, seededOrderId, 'It should report the reseeded order fixture');

    // The user doc is back to the seeded shape
    await t.waitFor(async () => {
      const doc = await firestore.get(`users/${uid}`);
      assert.ok(doc?.subscription?.status === 'active');
    }, { timeout: 15000, interval: 250 });

    const user = await firestore.get(`users/${uid}`);
    assert.strictEqual(user.subscription.status, 'active', 'The seeded subscription is active again');
    assert.strictEqual(user.subscription.product.id, paidProduct.id, `The persona is back on ${paidProduct.id}`);
    assert.strictEqual(user.subscription.cancellation.pending, false, 'The journey\'s pending cancellation is gone');
    assert.strictEqual(user._resetProbe, undefined, 'The journey\'s residue is gone: the account was rebuilt');
    assert.ok(user.api?.privateKey, 'The rebuilt account carries fresh api keys');
    assert.strictEqual(user.flags?.signupProcessed, true, 'The persona is a settled user again (seeded flags merged)');

    // The purchase record is back, and the journey's stray order is not
    const order = await firestore.get(`payments-orders/${seededOrderId}`);
    assert.ok(order, 'The canonical order fixture is reseeded');
    assert.strictEqual(order.owner, uid, 'The order belongs to the persona');
    assert.strictEqual(order.unified.status, 'active', 'Its status mirrors the seeded subscription');
    assert.strictEqual(order.unified.product.id, paidProduct.id, 'It names the paid plan the persona subscribes to');
    assert.strictEqual(await firestore.exists(`payments-orders/${strayOrderId}`), false, 'Orders the journey bought are cleared');
  });

  // A standing account is a person who signed up, so putting it back is a
  // sign-up again: the terms, the finished record and its work, done.
  test('a-standing-account-is-again-what-the-seed-made', async () => {
    const { http, accounts, firestore } = await emulator();
    const { uid } = accounts['flows-signin'];
    // What stays the same from one seed to the next: no keys, codes or times
    const shapeOf = ({ auth, roles, flags, subscription, personal, consent, _resetProbe }) => ({
      email: auth.email, roles, flags, subscription, personal, _resetProbe, legal: [consent.legal.status, consent.legal.grantedAt.source], marketing: consent.marketing.status,
    });
    const seeded = await firestore.get(`users/${uid}`);
    await firestore.set(`users/${uid}`, {
      personal: { name: { first: 'Somebody' } }, roles: { admin: true }, consent: { legal: { status: 'revoked' } }, flags: { signupProcessed: false }, _resetProbe: 'residue',
    }, { merge: true });

    assertSuccess(await http.as('flows-signin').post('omega/test/reset-account'));

    assert.deepStrictEqual(shapeOf(await firestore.get(`users/${uid}`)), shapeOf(seeded));
    assert.strictEqual((await firestore.get(`users-signups/${uid}`)).status, 'completed', 'and its work is done');
  });

  // An extended run delivers what it mails, so a persona's sign-up mails nothing in any run:
  // here each mail made would be captured, or wait in the queue for a later run of the cron.
  test('a-standing-account-put-back-is-mailed-nothing-now-or-later', async () => {
    const { http, accounts, admin, firestore, omega } = await emulator();
    const { uid, email } = accounts['flows-signin'];
    // An account put back has a key of its own, so the seed's may be an old one by now
    const { api: { privateKey } } = await firestore.get(`users/${uid}`);
    // The store outlives a run
    capture.clearCaptured(omega);

    assertSuccess(await http.withPrivateKey(privateKey).post('omega/test/reset-account'));

    assert.deepStrictEqual(capture.readCaptured(omega).filter(({ to }) => to.includes(email)).map(({ subject }) => subject), []);
    const { docs } = await admin.firestore().collection('emails-queue').get();
    assert.deepStrictEqual(docs.map((doc) => doc.data().settings).filter(({ to }) => [uid, email].includes(to)).map(({ categories }) => categories), []);
  });

  // Test 3: An account the seeder does not define is never reset: resetting
  // deletes and recreates the account, which no real user may undergo
  test('non-seeded-account-rejected', async (t) => {
    const { http, accounts, firestore, omega } = await emulator();
    const admin = omega.firebase.admin;
    const domain = accounts.basic.email.split('@')[1];
    const uid = '_test-reset-outsider';
    const email = `_test.reset-outsider@${domain}`;

    // Not a seeded persona. The run's reset cleared the whole auth store, so the uid is free.
    await admin.auth().createUser({ uid, email, password: uuid.v4(), emailVerified: true });

    // auth:on-create materializes the doc and its api keys: the credential
    // this account authenticates with. A password provider is what makes it
    // a real account rather than an anonymous one on-create skips.
    const privateKey = await t.waitFor(async () => {
      const doc = await firestore.get(`users/${uid}`);
      assert.ok(doc?.api?.privateKey, 'auth:on-create writes the account its api key');
      return doc.api.privateKey;
    }, { timeout: 20000, interval: 250 });

    const response = await http.withPrivateKey(privateKey).post('omega/test/reset-account');

    assertError(response, 403, 'An account with no seed definition must not be resettable');

    await admin.auth().deleteUser(uid).catch(() => {});
  });
});
