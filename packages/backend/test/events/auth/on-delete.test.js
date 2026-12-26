/**
 * Test: events/auth/on-delete.js: the function of a deleted account ends only once the
 * account is gone everywhere. A function's machine may stop the moment it ends, so what it
 * did not wait for may never happen.
 *
 * The real handler over a project of the case's own on the emulator. The mailing lists are a
 * cloud, so their one call is answered here.
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const onDelete = loadHandler(require.resolve('../../../dist/omega/events/auth/on-delete.js'));
const assert = require('node:assert/strict');
const { describe, test, happensWithin } = require('@omega.js/backend/test');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');

const UID = 'deleted-ada';
const EMAIL = 'deleted-ada@example.com';
const DOCS = {
  'meta/stats': { users: { total: 1 } },
  [`users/${UID}`]: { auth: { uid: UID, email: EMAIL }, flags: { signupProcessed: true } },
  [`users-signups/${UID}`]: { id: UID, owner: UID, status: 'pending', done: {}, retryCount: 0 },
};

/** The handler over a project holding the account's record and job, its mailing lists answering through `remove`. */
async function deletion(remove) {
  const own = await ownFirestore({ docs: DOCS });
  const omega = ownOmega({ admin: own.admin });
  const { ctx, calls } = ownContext(omega);
  ctx.email.remove = remove;

  return {
    own,
    calls,
    run: () => onDelete({ ctx, omega, user: { uid: UID, email: EMAIL }, context: { eventType: 'providers/firebase.auth/eventTypes/user.delete' } }),
  };
}

/** What is left of the account. */
const left = async (own) => [...(await own.all()).keys()].filter((docPath) => docPath !== 'meta/stats');

describe('the function of a deleted account', () => {
  test('ends only after a slow mailing list has dropped the address', async (t) => {
    const asked = Promise.withResolvers();
    const dropped = Promise.withResolvers();
    const { own, run } = await deletion((address) => {
      asked.resolve(address);
      return dropped.promise;
    });
    let ended = false;

    const running = run().then(() => { ended = true; });
    assert.strictEqual(await asked.promise, EMAIL);
    const endedEarly = await happensWithin(t, () => assert.ok(ended), { timeout: 500, interval: 1 });
    dropped.resolve({});
    await running;

    assert.strictEqual(endedEarly, false, 'it waits for the lists');
    assert.deepStrictEqual(await left(own), [], 'its record and its job are gone');
  });

  test('a mailing list that fails costs the record nothing, and the error is in the log', async () => {
    const { own, calls, run } = await deletion(async () => { throw new Error('the mailing list is down'); });

    await run();

    assert.deepStrictEqual(await left(own), []);
    assert.ok(calls.some(({ level, line }) => level === 'error' && line.includes('the mailing list is down')), JSON.stringify(calls.map(({ level, line }) => `${level}: ${line}`)));
  });
});
