/**
 * Test: accounts that code makes: `omega.createAccount()` in a brand's own backend, and
 * POST /admin/users over the web. Whoever makes one says whether it is a service or a person.
 *
 * The call runs over a project of the case's own on the emulators, where a case lands Google's
 * event of the new account before or after the call's own write. The route runs on the stack.
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const { signupLane, assertMailedOnce, TICKS } = require('../../../lib/_signup-lane.js');
const { aroundReads } = require('../../../lib/_firestore-faults.js');
const { ownContext } = require('../../../lib/_own-omega.js');
const { buildUser, recordingResponse } = require('../../../lib/_route-harness.js');

const create = loadHandler(require.resolve('../../../../dist/omega/routes/admin/users/post.js'));

const UID = 'robot';
const RECORD = `users/${UID}`;
const ACCOUNT = { uid: UID, email: `${UID}@example.com`, password: 'a-long-password' };
const ROUTE = 'omega/admin/users';

/** That the account is whole and agreed as a service, that its API key works, and that no work waits for it. */
async function assertService(lane, uid) {
  const record = await lane.record(uid);
  assert.deepStrictEqual([record.owner, record.auth.uid, record.auth.email], [uid, uid, ACCOUNT.email]);
  assert.deepStrictEqual([record.consent.legal.status, record.consent.legal.grantedAt.source], ['granted', 'service']);
  assert.strictEqual(record.consent.marketing.status, 'revoked', 'and on no list');
  assert.strictEqual(record.flags.signupProcessed, true);

  const [{ status }] = await lane.requests([[uid, { route: 'omega/user/subscription', method: 'GET', headers: { authorization: `Bearer ${record.api.privateKey}` } }]]);
  assert.strictEqual(status, 200, 'its API key works at once');
  assert.strictEqual(await lane.job(uid), undefined);
  assert.deepStrictEqual(await lane.mails(uid), []);
}

describe('omega.createAccount()', () => {
  test('a service whose event comes after the call is agreed, finished, and gets no mail', async (t) => {
    const lane = await signupLane(t, { people: [] });

    const { uid, doc } = await lane.omega.createAccount({ kind: 'service', ...ACCOUNT });
    await lane.created(uid);

    assert.strictEqual(uid, UID);
    assert.strictEqual(doc.api.privateKey, (await lane.record(uid)).api.privateKey, 'the call answers the record it made');
    await assertService(lane, uid);
  });

  test('a service whose event was faster than the call\'s own write is agreed and finished all the same', async (t) => {
    const lane = await signupLane(t, { people: [] });
    let landed = false;
    aroundReads(lane.admin, {
      before: async (docPath) => {
        if (docPath !== RECORD || landed) return;
        landed = true;
        await lane.created(UID);
      },
    });

    await lane.omega.createAccount({ kind: 'service', ...ACCOUNT });

    assert.strictEqual(landed, true, 'the event wrote a person\'s record first');
    await assertService(lane, UID);
  });

  test('a person has not agreed, and gets the welcome mail once, after agreeing', async (t) => {
    const lane = await signupLane(t, { people: [] });

    await lane.omega.createAccount({ kind: 'person', ...ACCOUNT });
    const made = await lane.record(UID);
    const before = { job: await lane.job(UID), mails: await lane.mails(UID) };
    await lane.browser(UID, { consent: { ...TICKS, source: 'agree' } });
    await lane.work(UID);

    assert.deepStrictEqual([made.consent.legal.status, made.flags.signupProcessed, made.metadata.tag], ['revoked', false, 'account:create']);
    assert.deepStrictEqual(before, { job: undefined, mails: [] });
    assert.deepStrictEqual([(await lane.record(UID)).consent.legal.grantedAt.source, (await lane.record(UID)).flags.signupProcessed], ['agree', true]);
    assertMailedOnce(await lane.mails(UID), lane);
  });

  for (const [named, kind] of [['no kind', undefined], ['another word', 'robot']]) {
    test(`${named} is refused, and no account is made`, async (t) => {
      const lane = await signupLane(t, { people: [] });

      await assert.rejects(lane.omega.createAccount({ kind, ...ACCOUNT }), /kind/);

      await assert.rejects(lane.admin.auth().getUser(UID), { code: 'auth/user-not-found' });
      assert.strictEqual(await lane.record(UID), undefined);
    });
  }
});

describe('POST /admin/users', () => {
  const body = { kind: 'person', email: '_test.admin-made@example.com', password: 'a-long-password' };

  test('counts the account as one that was made, beside the lists and the changes of the same event', async (t) => {
    const { omega } = await signupLane(t, { people: [] });
    const { ctx } = ownContext(omega, { req: { method: 'POST', headers: {}, query: {}, body }, res: recordingResponse() });
    const events = [];

    await create({ ctx, omega, user: buildUser({ auth: { uid: 'uid-admin' }, roles: { admin: true } }), data: body, analytics: { event: (...event) => events.push(event) } });

    assert.deepStrictEqual(events, [['admin/users', { action: 'create', kind: 'person' }]]);
  });

  test('makes the account and its record for an admin', async (t) => {
    const { http, admin, firestore } = await emulator();

    const response = await http.as('admin').post(ROUTE, body);
    assertSuccess(response);
    const { uid } = response.data;
    t.after(() => admin.auth().deleteUser(uid));

    assert.strictEqual((await admin.auth().getUser(uid)).email, body.email);
    assert.strictEqual((await firestore.get(`users/${uid}`)).consent.legal.status, 'revoked');
  });

  test('refuses a signed-in person who is no admin', async () => {
    const { http, admin } = await emulator();
    const email = '_test.never-made@example.com';

    assertError(await http.as('basic').post(ROUTE, { ...body, kind: 'service', email }), 403);

    await assert.rejects(admin.auth().getUserByEmail(email), { code: 'auth/user-not-found' });
  });

  test('refuses an address that has an account', async () => {
    const { http, accounts } = await emulator();

    assertError(await http.as('admin').post(ROUTE, { ...body, email: accounts.basic.email }), 409);
  });

  test('refuses a request that does not say who the account is for', async () => {
    const { http } = await emulator();

    assertError(await http.as('admin').post(ROUTE, { email: '_test.no-kind@example.com', password: body.password }), 400);
  });
});
