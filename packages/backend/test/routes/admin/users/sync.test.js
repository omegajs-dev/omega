/**
 * Test: POST /admin/users/sync writes a user doc for every Auth account that has none,
 * and tops up the ones that exist without losing a stored value.
 *
 * The real handler over a project of the case's own on the emulators, so it walks the
 * case's accounts and no persona. They are imported, so each carries its creation time.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const sync = loadHandler(require.resolve('../../../../dist/omega/routes/admin/users/sync/post.js'));
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../../lib/_own-omega.js');
const { recordingResponse } = require('../../../lib/_route-harness.js');

const CREATED = { timestamp: '2024-01-15T10:20:30.000Z', timestampUNIX: 1705314030 };
const ANONYMOUS = 'uid-anonymous';

/** An imported email account, created at CREATED. */
const account = (uid) => ({
  uid,
  email: `${uid}@example.com`,
  metadata: { creationTime: new Date(CREATED.timestamp).toUTCString(), lastSignInTime: new Date('2024-06-01T00:00:00Z').toUTCString() },
  providerData: [{ uid: `${uid}@example.com`, email: `${uid}@example.com`, providerId: 'google.com' }],
});

/** Sync a project holding `docs`, the accounts `uids` and one anonymous account, as an admin. */
async function runSync({ docs = {}, uids }) {
  const { admin, read } = await ownFirestore({ docs, authUids: [ANONYMOUS] });
  const { errors } = await admin.auth().importUsers(uids.map(account));
  assert.deepStrictEqual(errors, [], 'every account of the case is imported');

  const omega = ownOmega({ admin });
  const res = recordingResponse();
  const req = { method: 'POST', headers: {}, query: {}, body: {}, path: '/omega/admin/users/sync' };
  const { ctx } = ownContext(omega, { req, res }, { user: { auth: { uid: 'uid-admin' }, roles: { admin: true } } });

  await sync({ ctx, omega, user: ctx.user, data: {}, analytics: ctx.analytics });

  return { answer: res.sent, read };
}

describe('routes/admin/users/sync', () => {
  test('an-account-with-no-doc-gets-one-created-when-the-account-was', async () => {
    const { answer, read } = await runSync({ uids: ['uid-new'] });
    const doc = await read('users/uid-new');

    assert.deepStrictEqual(answer.body, { processed: 1 });
    assert.deepStrictEqual(doc.metadata.created, CREATED);
    assert.strictEqual(doc.metadata.tag, 'admin/users/sync');
    assert.deepStrictEqual([doc.owner, doc.auth.uid, doc.auth.email], ['uid-new', 'uid-new', 'uid-new@example.com']);
    assert.strictEqual(doc.subscription.product.id, 'basic', 'the whole account shape is there');
    assert.deepStrictEqual([doc.consent.legal.status, doc.flags.signupProcessed], ['revoked', true], 'nobody agreed for them, and an account this old is no new sign-up');
    assert.strictEqual(await read(`users/${ANONYMOUS}`), undefined, 'an anonymous account gets no doc');
  });

  test('an-account-with-a-doc-keeps-every-stored-value-and-gains-what-it-lacks', async () => {
    const stored = {
      auth: { uid: 'uid-old', email: 'kept@example.com' },
      affiliate: { code: 'KEPT123' },
      roles: { admin: true },
      metadata: { created: { timestamp: '2020-05-05T05:05:05.000Z', timestampUNIX: 1588655105 }, updated: CREATED, tag: 'user/activity' },
    };
    const { read } = await runSync({ docs: { 'users/uid-old': stored }, uids: ['uid-old'] });
    const doc = await read('users/uid-old');

    assert.deepStrictEqual(doc.metadata.created, stored.metadata.created);
    assert.strictEqual(doc.metadata.tag, 'admin/users/sync', 'the write is stamped as this route\'s');
    assert.ok(doc.metadata.updated.timestampUNIX > CREATED.timestampUNIX, 'and as of now');
    assert.deepStrictEqual([doc.auth.email, doc.affiliate.code, doc.roles.admin], ['kept@example.com', 'KEPT123', true]);
    assert.strictEqual(doc.subscription.product.id, 'basic', 'a field it lacked is filled in');
  });

  test('a-doc-that-says-nothing-about-the-terms-or-the-mails-still-says-nothing', async () => {
    const stored = { auth: { uid: 'uid-silent', email: 'uid-silent@example.com' }, subscription: { product: { id: 'premium', name: 'Premium' }, status: 'active' } };
    const { answer, read } = await runSync({ docs: { 'users/uid-silent': stored }, uids: ['uid-silent'] });
    const { consent } = await read('users/uid-silent');

    assert.deepStrictEqual(answer.body, { processed: 1 });
    // An answer nobody gave would stay for good: the users migration writes over none
    assert.deepStrictEqual([consent?.legal?.status ?? null, consent?.marketing?.status ?? null], [null, null]);
  });
});
