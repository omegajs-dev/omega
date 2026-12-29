const { TEST_ACCOUNTS, STATIC_ACCOUNTS, GOOGLE_ACCOUNTS } = require('../../dist/test/test-accounts.js');
const { SIGNUP_ACCOUNTS } = require('../../dist/test/signup-accounts.js');
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');

/**
 * Test: the accounts the run's seed made, each the way a real one is made.
 *
 * Every test account goes through the backend's own code, so each user doc must hold what
 * the User helper writes, and say who it is for. A failure here means that code broke, and
 * every suite that signs in as a persona would fail for that one reason.
 */
describe('Seeded accounts carry the User structure a new account gets', () => {
  test('every-seeded-account-has-its-user-doc-fields', async () => {
    const { accounts, firestore } = await emulator();

    for (const accountId of Object.keys(TEST_ACCOUNTS)) {
      const account = accounts[accountId];
      assert.ok(account, `Account '${accountId}' is in the seeded accounts`);
      assert.ok(account.uid, `Account '${accountId}' has a uid`);

      const userDoc = await firestore.get(`users/${account.uid}`);
      assert.ok(userDoc, `The user doc for '${accountId}' exists`);

      // Each path is read with ?., so a missing parent fails with the account's name, not a bare TypeError.
      assert.ok(userDoc.auth?.uid, `Account '${accountId}' has auth.uid`);
      assert.ok(userDoc.auth?.email, `Account '${accountId}' has auth.email`);
      assert.ok(userDoc.api?.clientId, `Account '${accountId}' has api.clientId`);
      assert.ok(userDoc.api?.privateKey, `Account '${accountId}' has api.privateKey`);
      assert.strictEqual(account.privateKey, userDoc.api.privateKey, `Account '${accountId}' read its privateKey from Firestore`);
      assert.ok(userDoc.affiliate?.code, `Account '${accountId}' has affiliate.code`);
      assert.ok(userDoc.metadata?.created?.timestamp, `Account '${accountId}' has metadata.created.timestamp`);
      assert.ok(userDoc.metadata?.created?.timestampUNIX, `Account '${accountId}' has metadata.created.timestampUNIX`);
      assert.ok(userDoc.subscription?.product?.id, `Account '${accountId}' has subscription.product.id`);
      assert.ok(userDoc.subscription?.status, `Account '${accountId}' has subscription.status`);
    }
  });
});

describe('Seeded accounts say who they are for', () => {
  /** What an account's record says of the terms, and whether its sign-up is finished. */
  async function standing(uid) {
    const { firestore } = await emulator();
    const { consent, flags } = await firestore.get(`users/${uid}`);

    return { status: consent.legal.status, source: consent.legal.grantedAt.source, finished: flags.signupProcessed };
  }

  /** What each of these accounts says, by id. */
  const standings = async (table) => Object.fromEntries(await Promise.all(Object.entries(table).map(async ([id, { uid }]) => [id, await standing(uid)])));

  /** The same for every one of them. */
  const each = (table, wanted) => Object.fromEntries(Object.keys(table).map((id) => [id, wanted]));

  test('the standing accounts and the two of the Google picker signed up, and their work is done', async () => {
    const { firestore, accounts, config } = await emulator();
    const people = { ...STATIC_ACCOUNTS, ...GOOGLE_ACCOUNTS };

    assert.deepStrictEqual(await standings(people), each(people, { status: 'granted', source: 'signup', finished: true }));

    const jobs = await Promise.all(Object.values(people).map(async ({ uid }) => [uid, (await firestore.get(`users-signups/${uid}`))?.status]));
    assert.deepStrictEqual(jobs.filter(([, status]) => status !== 'completed'), []);

    // On top: a role, and a plan of the brand's own
    assert.strictEqual((await firestore.get(`users/${accounts.admin.uid}`)).roles.admin, true);
    const { status, product } = (await firestore.get(`users/${accounts['premium-active'].uid}`)).subscription;
    assert.strictEqual(status, 'active');
    assert.ok(config.payment.products.some(({ id, unitAmount }) => id === product.id && unitAmount), `a paid plan, not ${product.id}`);
  });

  // One that waited there would go out in an extended run, for real
  test('no mail to one of them waits in the queue', async () => {
    const { admin } = await emulator();
    const uids = Object.values({ ...STATIC_ACCOUNTS, ...GOOGLE_ACCOUNTS }).map(({ uid }) => uid);

    const { docs } = await admin.firestore().collection('emails-queue').get();
    assert.deepStrictEqual(docs.map((doc) => doc.data().settings.to).filter((to) => uids.includes(to)), []);
  });

  test('the sign-up suites\' accounts have not agreed, and have not finished', async () => {
    assert.deepStrictEqual(await standings(SIGNUP_ACCOUNTS), each(SIGNUP_ACCOUNTS, { status: 'revoked', source: null, finished: false }));
  });

  test('every other account, a project\'s own among them, is a service, and no work was made for it', async () => {
    const { accounts, admin } = await emulator();
    const people = { ...STATIC_ACCOUNTS, ...SIGNUP_ACCOUNTS, ...GOOGLE_ACCOUNTS };
    const services = Object.fromEntries(Object.entries(accounts).filter(([id]) => !people[id]));

    assert.deepStrictEqual(await standings(services), each(services, { status: 'granted', source: 'service', finished: true }));

    const { docs } = await admin.firestore().collection('users-signups').get();
    const uids = new Set(Object.values(services).map(({ uid }) => uid));
    assert.deepStrictEqual(docs.map(({ id }) => id).filter((id) => uids.has(id)), []);
  });
});
