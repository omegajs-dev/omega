/**
 * Test: DELETE /user/deletion, by which a person takes back the deletion of their own account.
 * The account is then as it was, and no later night ends it. Once the deletion has begun it is
 * too late. How an account comes to wait: delete.test.js, and what the night does with it:
 * test/events/waiting-deletions.test.js.
 *
 * Whole requests to a backend that is booted in full, over a project of each case's own on the
 * emulators.
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertError } = require('@omega.js/backend/test');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { User } = require('../../../dist/omega/helpers/account.js');
const { deletionLane, answerSessions, recordOf, DELETIONS } = require('../../lib/_deletion-lane.js');
const withoutTag = require('../../lib/_without-tag.js');

const KEEP = ['ada', { route: 'omega/user/deletion', method: 'DELETE', body: {} }];

const NOW = stamp().timestampUNIX;
const WAITS = { deletion: { asked: stamp(NOW - (3 * 86400)), held: null } };

/** Ada's record, her sign-up finished, with a plan that was given to her by hand. */
const adasRecord = (data = {}) => recordOf('ada', {
  flags: { signupProcessed: true }, personal: { name: { first: 'Ada', last: null } }, subscription: { product: { id: 'premium', name: 'Premium' }, status: 'active' }, ...data,
});

// What the wait may write on a record
const withoutTheWait = ({ deletion, metadata, ...record }) => record;

describe('DELETE /user/deletion', () => {
  test('a person keeps an account that waits: nothing but the wait has changed on their record, and no later night touches it', async (t) => {
    const signOuts = answerSessions(t);
    const lane = await deletionLane(t, { docs: { 'users/ada': adasRecord(WAITS), 'essays/a': { owner: 'ada' } } });

    const answers = await lane.requests([KEEP]);

    assert.deepStrictEqual(answers, [{ status: 200, body: { success: true } }]);
    const record = await lane.record('ada');
    assert.deepStrictEqual(withoutTheWait(record), withoutTheWait(adasRecord()));
    const { asked, held } = new User(record).deletion;
    assert.deepStrictEqual({ since: asked.timestampUNIX, held }, { since: 0, held: null });

    await lane.nightIn(40);

    assert.ok(await lane.admin.auth().getUser('ada'), 'the sign-in is there');
    assert.deepStrictEqual([signOuts(), await lane.deletion(), await lane.mails('ada'), await lane.left()], [0, undefined, [], ['essays/a', 'users/ada']]);
  });

  test('a person whose account waits for nothing is told the same, and nothing changes', async (t) => {
    const lane = await deletionLane(t, { docs: { 'users/ada': adasRecord() } });

    const answers = await lane.requests([KEEP]);

    assert.deepStrictEqual(answers, [{ status: 200, body: { success: true } }]);
    assert.deepStrictEqual(await lane.record('ada'), adasRecord());
  });

  test('a person whose deletion has begun is told that it is too late, and their request stays', async (t) => {
    const job = { id: 'ada', owner: 'ada', status: 'processing', goodbye: false, looked: false, retryCount: 0, error: null, deadLetter: false, metadata: { created: stamp(NOW), updated: stamp(NOW) } };
    const lane = await deletionLane(t, { docs: { 'users/ada': adasRecord(WAITS), [`${DELETIONS}/ada`]: job } });

    const [{ status, body }] = await lane.requests([KEEP]);

    assert.deepStrictEqual({ status, body: withoutTag(body) }, { status: 409, body: 'Your account is being deleted now. This cannot be taken back.' });
    assert.deepStrictEqual([await lane.record('ada'), await lane.deletion()], [adasRecord(WAITS), job]);
  });

  test('nobody signed in is a 401', async () => {
    const { http } = await emulator();

    assertError(await http.as('none').delete('omega/user/deletion', {}), 401);
  });
});
