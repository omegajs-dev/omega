/**
 * `sessionUser(firebaseAuth)`: who is signed in, once Firebase has restored the session it
 * saved. Until then its `currentUser` reads null for a person who is signed in.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { stagedSession } = require('@omega.js/devkit/test/staged-session');

const { sessionUser } = require('../../src/index.js');

describe('session-user', () => {
  test('waits while Firebase restores a saved session, and answers its user', async () => {
    const ada = { uid: 'ada' };
    const session = stagedSession(ada, { restoring: true });

    const asked = sessionUser(session);
    await new Promise((turn) => { setImmediate(turn); });
    session.restored();

    assert.strictEqual(await asked, ada);
  });

  test('answers null when nobody is signed in, and when there is no Firebase', async () => {
    assert.strictEqual(await sessionUser(stagedSession(null)), null);
    assert.strictEqual(await sessionUser(null), null);
    assert.strictEqual(await sessionUser(undefined), null);
  });

  test('asked for a person while somebody else is signed in it says so and answers nobody, once the session is restored', async () => {
    const session = stagedSession({ uid: 'bob' }, { restoring: true });

    const asked = sessionUser(session, 'ada').catch((error) => error);
    session.restored();
    const { code, message } = await asked;

    assert.deepStrictEqual({ code, message }, {
      code: 'person-changed',
      message: 'Somebody else is signed in now, so nothing was sent. Check who is signed in and try again.',
    });
  });

  test('asked for the person who is signed in it answers them, and so it does for no person at all', async () => {
    const ada = { uid: 'ada' };

    for (const uid of ['ada', null, undefined]) assert.strictEqual(await sessionUser(stagedSession(ada), uid), ada, `asked for ${uid}`);
  });

  test('asked for a person while nobody is signed in it answers null', async () => {
    assert.strictEqual(await sessionUser(stagedSession(null), 'ada'), null);
    assert.strictEqual(await sessionUser(null, 'ada'), null);
  });
});
