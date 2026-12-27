/**
 * Where a query of `omega.firestore` begins and ends: its cursors, over the real Firebase SDK and a
 * Firestore emulator of the suite's own.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, needs } = require('../lib/door.js');
const { startFirebase, AUTH_MODULES: modules } = require('../lib/emulator.js');

describe('firestore-queries', { skip: needs('firebase', 'java') }, () => {
  let firebase;

  before(async () => { firebase = await startFirebase('queries'); });
  after(() => firebase?.stop());

  test('startAt() begins a query at its value, startAfter() at the next one, and endAt() ends it at its value', async () => {
    const account = await firebase.account();
    await Promise.all(['a', 'b', 'c', 'd'].map((id, index) => firebase.seed(`notifications/${id}`, { place: index + 1 })));
    const { call } = await firebase.page({ modules });

    const read = await call(async ({ omega, auth }, given) => {
      await auth.signIn(omega, given);
      const idsOf = async (query) => (await query.get()).docs.map(({ id }) => id);
      const byPlace = () => omega.firestore.collection('notifications').orderBy('place').limit(2);
      const byId = () => omega.firestore.collection('notifications').orderBy('__name__');
      return {
        startAt: await idsOf(byPlace().startAt(2)),
        startAfter: await idsOf(byPlace().startAfter(2)),
        startAfterId: await idsOf(byId().startAfter('b')),
        endAt: await idsOf(byPlace().endAt(1)),
      };
    }, account);

    assert.deepStrictEqual(read, { startAt: ['b', 'c'], startAfter: ['c', 'd'], startAfterId: ['c', 'd'], endAt: ['a'] });
  });
});
