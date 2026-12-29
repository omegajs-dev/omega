/**
 * Test: an account that is turned off lets nobody in, by its key or by its sign-in.
 *
 * The record holds the mark `auth.disabled`, and the backend reads it where it looks a caller
 * up: the request ends with a 401, its route does not run and nothing is counted. The site's
 * admin key alone still acts on such an account.
 *
 * Whole requests to a real instance, over a project of the case's own on the emulators.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { serveOnce } = require('../lib/_handler-cases.js');
const { ADMIN, ownBackend } = require('../lib/_request-lines.js');
const { person, idTokenOf } = require('../lib/_signup-lane.js');

const TURNED_OFF = 'This account has been disabled. Please contact support.';

const KEY = 'key-of-ada';
const ADMIN_KEY = 'admin-key-of-the-case';
const ADA = person('ada');
const RECORD = 'users/ada';

// A route that counts a use, so one that ran has left something behind
const COUNTS = { path: '/omega/test/usage', method: 'POST' };

/**
 * A backend that holds an admin and Ada, whose sign-in is on whatever her record says: the
 * emulator asks Auth about each token, which production does not.
 * @param {object} t - The case
 * @param {object} [auth] - What her record's `auth` holds beside her id and her address
 * @returns {Promise<object>} ownBackend's answer, and `turn(disabled)`, an admin turning her account off or on
 */
async function backendWithAda(t, auth = {}) {
  const backend = await ownBackend(t, {
    docs: {
      ...ADMIN.docs,
      [RECORD]: {
        auth: { uid: ADA.uid, email: ADA.email, ...auth },
        api: { clientId: 'client-of-ada', privateKey: KEY },
        subscription: { product: { id: 'basic' }, status: 'active' },
        usage: { requests: { monthly: 5, daily: 1, total: 5 } },
      },
    },
    env: { OMEGA_ADMIN_KEY: ADMIN_KEY },
  });
  const { errors } = await backend.admin.auth().importUsers([ADA]);
  assert.deepStrictEqual(errors, []);

  return {
    ...backend,
    async turn(disabled) {
      const { status, text } = await backend.ask({ path: '/omega/admin/users', method: 'PUT', key: ADMIN.key, body: { uid: ADA.uid, disabled } });
      assert.strictEqual(status, 200, text);
    },
  };
}

/** The code and the words of a refusal, without the request's own tag, which stands behind them in brackets. */
const refusalOf = ({ status, text }) => [status, text.split(' (')[0]];

describe('an account that is turned off', () => {
  test('is refused by its key as soon as an admin turned it off: the route does not run, and nothing is counted', async (t) => {
    const { ask, turn, all } = await backendWithAda(t);
    await turn(true);
    const before = await all();

    const answer = await ask({ ...COUNTS, key: KEY });

    assert.deepStrictEqual(refusalOf(answer), [401, TURNED_OFF]);
    assert.deepStrictEqual(await all(), before);
  });

  test('works by the same key once it is turned on again', async (t) => {
    const { ask, turn, read } = await backendWithAda(t);
    await turn(true);
    const refused = await ask({ ...COUNTS, key: KEY });
    await turn(false);

    const { status, text } = await ask({ ...COUNTS, key: KEY });

    assert.strictEqual(refused.status, 401, refused.text);
    assert.strictEqual(status, 200, text);
    assert.strictEqual((await read(RECORD)).usage.requests.monthly, 6, 'and the use is counted on it');
  });

  const ROADS = {
    'its key in the header': ({ ask }) => ask({ ...COUNTS, key: KEY }),
    'its key in the body': ({ ask }) => ask({ ...COUNTS, body: { apiKey: KEY } }),
    // The server of the case reads no cookies, so the case names it as a cookie parser would
    'its key in the session cookie': ({ omega }) => serveOnce((req, res) => omega.functions.omega_api(Object.assign(req, { cookies: { __session: KEY } }), res), COUNTS),
    'its key beside an admin key that is wrong': ({ ask }) => ask({ ...COUNTS, key: KEY, headers: { 'omega-admin-key': 'no-admin-key' } }),
    'a sign-in token that is still good': ({ ask, projectId }) => ask({ ...COUNTS, key: idTokenOf(ADA, projectId) }),
  };

  for (const [road, send] of Object.entries(ROADS)) {
    test(`is refused by ${road}`, async (t) => {
      const backend = await backendWithAda(t, { disabled: true });

      assert.deepStrictEqual(refusalOf(await send(backend)), [401, TURNED_OFF]);
    });
  }

  test('is still named by its key beside the admin key, and the call is an admin\'s', async (t) => {
    const { ask } = await backendWithAda(t, { disabled: true });

    const { status, text } = await ask({ path: '/omega/user', key: KEY, headers: { 'omega-admin-key': ADMIN_KEY } });

    assert.strictEqual(status, 200, text);
    const { auth, roles } = JSON.parse(text).user;
    assert.deepStrictEqual([auth.uid, roles.admin], [ADA.uid, true]);
  });

  test('refuses nobody else: a key nobody has is a visitor\'s', async (t) => {
    const { ask } = await backendWithAda(t, { disabled: true });

    const { status, text } = await ask({ ...COUNTS, key: 'key-of-nobody' });

    assert.strictEqual(status, 200, text);
    assert.strictEqual(JSON.parse(text).authenticated, false);
  });
});

test('a call with a key asks the database once for its caller', async (t) => {
  const { ask, admin } = await backendWithAda(t);
  const db = admin.firestore();
  // Whatever reads or writes starts at one of these
  const starts = ['collection', 'collectionGroup', 'doc', 'getAll', 'runTransaction', 'batch'].map((name) => [name, t.mock.method(db, name)]);

  // This route reads nothing of its own
  const { status, text } = await ask({ path: '/omega/user', key: KEY });

  assert.strictEqual(status, 200, text);
  assert.deepStrictEqual(starts.flatMap(([name, { mock }]) => mock.calls.map(({ arguments: [asked] }) => `${name} ${asked}`)), ['collection users']);
});
