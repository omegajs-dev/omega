/**
 * The persona seed bounds its auth writes: the emulator spawns one runtime
 * worker per in-flight auth trigger, uncapped, so creates go through a pool of
 * SEED_CONCURRENCY, every persona still lands, and a dead auth:on-create
 * trigger aborts the whole seed loudly.
 *
 * The run's own emulator app from `emulator()`, its real auth calls counted in
 * flight by spies. Each case seeds personas under uids and emails of its own,
 * so the shared seeded personas every other suite signs in as are untouched.
 */
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { describe, test, emulator, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { fastPolls } = require('../../lib/_fast-polls.js');
const {
  createTestAccounts,
  TEST_ACCOUNTS,
  GOOGLE_ACCOUNTS,
  SEED_CONCURRENCY,
} = require('../../../dist/test/test-accounts.js');

/**
 * Every built-in persona, overridden by key onto a uid and email of this case's own.
 * @returns {{extra: object, uids: string[]}} The override `createTestAccounts` takes, and its uids
 */
function ownPersonas() {
  const run = crypto.randomBytes(3).toString('hex');
  const extra = Object.fromEntries(Object.entries(TEST_ACCOUNTS).map(([key, account]) => [key, {
    ...account,
    uid: `_test-seedc-${run}-${key}`,
    email: `_test.seedc-${run}-${key}@{domain}`,
  }]));
  return { extra, uids: Object.values(extra).map((account) => account.uid) };
}

/**
 * Spy on `auth[method]`, passing each call through to the real one and counting its in-flight peak.
 * @param {object} t - The case
 * @param {object} auth - The real app's Auth
 * @param {string} method - The method to count
 * @returns {{peak: number, calls: number, inFlight: number}} Read after the calls
 */
function countInFlight(t, auth, method) {
  const real = auth[method];
  const count = { peak: 0, calls: 0, inFlight: 0 };
  t.mock.method(auth, method, async (...args) => {
    count.calls += 1;
    count.inFlight += 1;
    count.peak = Math.max(count.peak, count.inFlight);
    try {
      return await real.apply(auth, args);
    } finally {
      count.inFlight -= 1;
    }
  });
  return count;
}

/**
 * Delete each uid's Auth user and user doc, at the case's end.
 * @param {object} admin - The run's firebase-admin
 * @param {string[]} uids - The case's own uids
 */
async function removeOwn(admin, uids) {
  await admin.auth().deleteUsers(uids);
  await Promise.all(uids.map((uid) => admin.firestore().doc(`users/${uid}`).delete()));
}

describe('The persona seed keeps its auth writes under SEED_CONCURRENCY', () => {
  test('create holds the pool and still creates every persona', async (t) => {
    const { admin, config } = await emulator();
    const auth = admin.auth();
    const { extra, uids } = ownPersonas();
    t.after(() => removeOwn(admin, uids));
    const created = countInFlight(t, auth, 'createUser');

    // The Google personas are import-only on fixed uids the run's own seed already imported, and
    // Auth refuses an import over an existing uid, so that call answers here instead.
    const googleUids = Object.values(GOOGLE_ACCOUNTS).map((account) => account.uid);
    t.mock.method(auth, 'importUsers', async () => ({ failureCount: 0, successCount: 1, errors: [] }));

    const result = await createTestAccounts(admin, config.domain, config, extra);

    assert.ok(created.peak <= SEED_CONCURRENCY, `createUser peaked at ${created.peak} in flight against SEED_CONCURRENCY ${SEED_CONCURRENCY}`);
    assert.deepStrictEqual(result.errors, [], 'No persona failed to seed');
    assert.strictEqual(result.created, uids.length + googleUids.length, 'Every persona and every Google persona is reported created');
    for (const uid of uids) assert.ok((await admin.firestore().doc(`users/${uid}`).get()).data()?.api?.privateKey, `${uid} is a complete account`);
  });

  test('a dead on-create trigger aborts the seed loudly', async (t) => {
    const { admin, config } = await emulator();
    const auth = admin.auth();
    const firestore = admin.firestore();
    const { extra, uids } = ownPersonas();
    const created = countInFlight(t, auth, 'createUser');

    // A dead trigger writes no user doc: each of this case's user docs is read from a path no trigger writes.
    const realDoc = firestore.doc;
    const deadPath = (path) => path.replace(/^users\//, 'seed-concurrency-dead/');
    let deadInFlight = 0;
    t.mock.method(firestore, 'doc', (path) => {
      if (!uids.some((uid) => path === `users/${uid}`)) return realDoc.call(firestore, path);
      const ref = realDoc.call(firestore, deadPath(path));
      for (const method of ['get', 'set', 'delete']) {
        const real = ref[method].bind(ref);
        ref[method] = async (...args) => {
          deadInFlight += 1;
          try { return await real(...args); } finally { deadInFlight -= 1; }
        };
      }
      return ref;
    });
    t.after(async () => {
      await removeOwn(admin, uids);
      await Promise.all(uids.map((uid) => realDoc.call(firestore, deadPath(`users/${uid}`)).delete()));
    });

    fastPolls(t);

    await assert.rejects(createTestAccounts(admin, config.domain, config, extra), { message: /^auth:on-create never completed for _test\.seedc-/ }, 'The seed rejects instead of reporting a dead persona created');

    // The pool's other first-wave personas are still polling when the first one aborts the seed;
    // each ends its one try before the case gives its timers back.
    await t.waitFor(() => {
      assert.strictEqual(created.calls, SEED_CONCURRENCY, 'every first-wave persona made its one try');
      assert.strictEqual(created.inFlight + deadInFlight, 0, 'and none is still mid-try');
    }, { timeout: SPAWN_TIMEOUT, interval: 100 });
  });
});
