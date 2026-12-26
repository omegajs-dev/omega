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
});
