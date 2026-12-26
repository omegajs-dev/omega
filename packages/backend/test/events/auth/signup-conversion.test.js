/**
 * Test: auth:on-create fires NO conversion.
 *
 * An auth trigger has no HTTP request behind it, so it has no IP, user agent,
 * platform cookies or attribution to match on. The server half of `sign_up` fires
 * from the sign-up's job (analytics/signup-conversion.test.js), and a second
 * fire here would count one registration twice.
 *
 * The real handler over a project of the case's own on the emulators, whose accounts are
 * imported, so no event of the run comes for them.
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const onCreate = loadHandler(require.resolve('../../../dist/omega/events/auth/on-create.js'));
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { person } = require('../../lib/_signup-lane.js');

const UID = 'casey';

/** Run the event of a new account; hand back its delivery lines and its record. */
async function runHandler(by) {
  const own = await ownFirestore({ docs: { 'meta/stats': { users: { total: 0 } } }, authUsers: [person(UID, { by })] });
  const omega = ownOmega({ admin: own.admin });
  const { ctx, logs } = ownContext(omega);

  await onCreate({ ctx, omega, user: await own.admin.auth().getUser(UID), context: { eventType: 'providers/firebase.auth/eventTypes/user.create' } });

  return { delivery: logs.filter((line) => line.startsWith('deliverConversion: ')), record: await own.read(`users/${UID}`) };
}

describe('auth:on-create writes the doc and fires no conversion (the sign-up\'s job owns sign_up)', () => {
  for (const by of ['password', 'google']) {
    test(`an account made with ${by} gets its record, and delivers nothing`, async () => {
      const { delivery, record } = await runHandler(by);

      assert.deepStrictEqual(delivery, []);
      assert.strictEqual(record.auth.uid, UID, 'the handler still writes the record');
    });
  }
});
