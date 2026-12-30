/**
 * Test: GET /admin/users: the paginated user directory, or one account of it, with the
 * Firebase Auth join (providers, disabled, verification, last sign-in) that client SDKs
 * cannot read. Powers the admin users table + the list_users MCP tool. An account's record
 * holds its API key and the tokens of its connected accounts, which no answer may.
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError, captureConsole } = require('@omega.js/backend/test');
const { ADMIN, ownBackend, assertNoneHolds } = require('../../../lib/_request-lines.js');

describe('GET /admin/users: the list', () => {
  test('lists-users-with-auth-join', async () => {
    const { http } = await emulator();
    const response = await http.as('admin').get('omega/admin/users', { limit: 5 });

    assertSuccess(response, 'Route responds');
    assert.strictEqual(response.data.success, true, 'as every list says');
    assert.ok(Array.isArray(response.data.users), 'users is an array');
    assert.ok(response.data.users.length > 0, 'seeded personas appear');
    assert.ok(response.data.users.length <= 5, 'limit respected');
    assert.strictEqual(response.data.count, response.data.users.length, 'and counted');

    const row = response.data.users[0];
    assert.ok(typeof row.uid === 'string' && row.uid.length, 'row carries uid');
    assert.ok('email' in row && 'plan' in row && 'roles' in row, 'row carries directory fields');
    assert.ok(row.auth === null || typeof row.auth.disabled === 'boolean', 'auth join carries disabled flag');
    assert.ok(row.auth === null || Array.isArray(row.auth.providers), 'auth join carries providers');
  });

  test('a-fractional-limit-answers-a-whole-page', async () => {
    const { http } = await emulator();
    const response = await http.as('admin').get('omega/admin/users', { limit: 33.7 });

    assertSuccess(response, 'Route responds');
    assert.strictEqual(response.data.users.length, 33, 'the fraction is dropped');
  });

  test('search-filters-by-email-prefix', async () => {
    const { http } = await emulator();
    const response = await http.as('admin').get('omega/admin/users', { search: '_test.admin' });

    assertSuccess(response, 'Route responds');
    assert.ok(Array.isArray(response.data.users), 'users is an array');
    assert.ok(response.data.users.length >= 1, 'prefix search finds the admin persona');
    assert.ok(response.data.users.every((u) => String(u.email || '').startsWith('_test.admin')), 'every hit matches the prefix');
  });

  test('cursor-pagination-advances', async () => {
    const { http } = await emulator();
    const page1 = await http.as('admin').get('omega/admin/users', { limit: 2 });

    assertSuccess(page1, 'page 1 responds');
    assert.strictEqual(page1.data.users.length, 2, 'page 1 is full');
    assert.ok(typeof page1.data.nextCursor === 'string' && page1.data.nextCursor.length, 'full page carries nextCursor');

    const page2 = await http.as('admin').get('omega/admin/users', { limit: 2, startAfter: page1.data.nextCursor });

    assertSuccess(page2, 'page 2 responds');
    assert.ok(page2.data.users.length > 0, 'page 2 has rows');

    const page1Uids = new Set(page1.data.users.map((u) => u.uid));
    assert.ok(page2.data.users.every((u) => !page1Uids.has(u.uid)), 'page 2 never repeats page 1');
  });

  test('a-cursor-that-names-no-account-is-a-400-never-the-first-page-again', async () => {
    const { http } = await emulator();
    const response = await http.as('admin').get('omega/admin/users', { limit: 2, startAfter: 'no-such-user-omega-test' });

    assertError(response, 400, 'a caller that goes on until the last page would go on for good');
    assert.match(`${response.error}`, /startAfter names no record: no-such-user-omega-test/);
  });
});

describe('GET /admin/users: one account', () => {
  const EMAIL = 'ada@omegajs-test.dev';

  // The address Ada signed up from, which her record alone holds
  const SIGNUP_IP = '198.51.100.24';

  // Ada's record as an admin may see it: a secret says that it is there, and not what it is. The
  // id somebody wrote on it is another account's
  const SHOWN = {
    id: 'admin-1',
    auth: { uid: 'ada', email: EMAIL },
    personal: { name: { first: 'Ada', last: 'Lovelace' } },
    roles: { admin: false, betaTester: true },
    subscription: { product: { id: 'premium' }, status: 'active' },
    consent: { legal: { status: 'granted', grantedAt: { ip: SIGNUP_IP } }, marketing: { status: 'granted' } },
    api: { clientId: 'client-of-ada', privateKey: null },
    connections: {
      google: {
        'google-1': { type: 'oauth2', identity: { id: 'google-1', email: EMAIL }, token: null },
        'google-2': { type: 'oauth2', identity: { id: 'google-2', email: 'second@omegajs-test.dev' }, token: null },
      },
      discord: { 'discord-1': { type: 'oauth2', identity: { id: 'discord-1', name: 'ada' }, token: null } },
    },
    metadata: { created: { timestamp: '2026-01-14T12:00:00.000Z', timestampUNIX: 1768392000 } },
  };

  // The same as it is stored: with its API key, and a token in each connected account
  const { google, discord } = SHOWN.connections;
  const SECRETS = ['key-of-ada', 'first-access-of-ada', 'first-refresh-of-ada', 'second-refresh-of-ada', 'discord-access-of-ada'];
  const STORED = {
    ...SHOWN,
    api: { ...SHOWN.api, privateKey: 'key-of-ada' },
    connections: {
      google: {
        'google-1': { ...google['google-1'], token: { access_token: 'first-access-of-ada', refresh_token: 'first-refresh-of-ada' } },
        'google-2': { ...google['google-2'], token: { refresh_token: 'second-refresh-of-ada' } },
      },
      discord: { 'discord-1': { ...discord['discord-1'], token: { access_token: 'discord-access-of-ada' } } },
    },
  };

  const DOCS = {
    ...ADMIN.docs,
    'users/ada': STORED,
    // A document below an account's, which is no account
    'users/ada/notes/note-1': { text: 'A note' },
    'users/grace': { auth: { uid: 'grace', email: 'grace@omegajs-test.dev' }, metadata: { created: { timestamp: '2026-01-13T12:00:00.000Z', timestampUNIX: 1768305600 } } },
  };

  /**
   * A backend that holds Ada, Grace, an admin, and a visitor who signed in and left no record.
   * @param {object} t - The case
   * @param {object} [env] - Vars set on its own env
   * @returns {Promise<{ users: function(string, string=): Promise<object>, admin: object, changed: function(): Promise<string[]> }>} `users(query, key)`
   *   is one request, an admin's unless a key names another caller, or `null` nobody; `changed()` each document that is not as it was
   */
  async function backendOf(t, env) {
    const { ask, admin, changed } = await ownBackend(t, { docs: DOCS, env });
    const { errors } = await admin.auth().importUsers([
      { uid: 'ada', email: EMAIL, emailVerified: true, providerData: [{ providerId: 'google.com', uid: 'google-1', email: EMAIL }] },
      { uid: 'visitor' },
    ]);
    assert.deepStrictEqual(errors, []);

    return { admin, changed, users: (query, key = ADMIN.key) => ask({ path: `/omega/admin/users?${query}`, ...(key && { key }) }) };
  }

  /** What a request was answered, which must be a 200. */
  function answered({ status, text }) {
    assert.strictEqual(status, 200, text);

    return JSON.parse(text);
  }

  test('by its id and by its address in any case it is one account: its row of the list, and its record, and reading it changes nothing', async (t) => {
    const { users, changed } = await backendOf(t);
    const { user, ...rest } = answered(await users('uid=ada'));
    const { record, ...row } = user;

    assert.deepStrictEqual(rest, { success: true });
    assert.deepStrictEqual(record, SHOWN);
    assert.deepStrictEqual([row.uid, row.auth.providers], ['ada', ['google.com']], 'with its own id and its sign-in');
    assert.deepStrictEqual(row, answered(await users('')).users.find(({ uid }) => uid === 'ada'));
    assert.deepStrictEqual(answered(await users(`email=${EMAIL.toUpperCase()}`)).user, user);
    assert.deepStrictEqual(await changed(), []);
  });

  test('each row of the list says whether a payment service charges for the plan, and one given by hand is not charged', async (t) => {
    const created = { created: { timestamp: '2026-01-14T12:00:00.000Z', timestampUNIX: 1768392000 } };
    const premium = { product: { id: 'premium', name: 'Premium' }, status: 'active' };
    const { ask } = await ownBackend(t, {
      docs: {
        ...ADMIN.docs,
        'users/ada': { auth: { uid: 'ada', email: EMAIL }, subscription: { ...premium, payment: { provider: 'test', resourceId: 'sub_1' } }, metadata: created },
        'users/grace': { auth: { uid: 'grace', email: 'grace@omegajs-test.dev' }, subscription: premium, metadata: created },
      },
    });

    const { users } = answered(await ask({ path: '/omega/admin/users', key: ADMIN.key }));

    assert.deepStrictEqual(Object.fromEntries(users.map(({ uid, charged }) => [uid, charged])), { ada: true, grace: false });
  });

  test('its API key and the tokens of its connected accounts are in no answer, the list\'s and a search\'s included', async (t) => {
    const { users } = await backendOf(t);

    for (const query of ['uid=ada', `email=${EMAIL}`, '', 'search=ada']) {
      const { status, text } = await users(query);

      assert.strictEqual(status, 200, text);
      assert.ok(text.includes(EMAIL), `?${query} answers Ada: ${text}`);
      assert.deepStrictEqual(SECRETS.filter((secret) => text.includes(secret)), [], `?${query}`);
    }
  });

  test('no line of the request\'s log holds the record it answered', async (t) => {
    const { users } = await backendOf(t);
    const answer = await users('uid=ada');

    assert.strictEqual(answered(answer).user.record.consent.legal.grantedAt.ip, SIGNUP_IP);
    assertNoneHolds(answer.lines, [SIGNUP_IP]);
  });

  test('a sign-in with no record is answered with none, and an id or an address nobody has is a 404', async (t) => {
    const { users } = await backendOf(t);
    const { user } = answered(await users('uid=visitor'));

    assert.deepStrictEqual([user.uid, user.record, user.auth.disabled], ['visitor', null, false]);

    for (const query of ['uid=nobody', 'email=nobody@omegajs-test.dev', 'uid=ada/notes/note-1']) {
      const { status, text } = await users(query);

      assert.strictEqual(status, 404, text);
      assert.match(text, /^User not found/);
    }

    assert.deepStrictEqual(answered(await users('search=ada/notes/note-1')), { success: true, users: [], count: 0, nextCursor: null });
  });

  // Firebase Auth refuses to look for either, which says as much as finding nobody
  for (const [what, query] of [
    ['an address that is none', 'email=notanaddress'],
    ['an id longer than any account\'s', `uid=${'u'.repeat(129)}`],
  ]) {
    test(`${what} is a 404 too, never the 503 that says to try again`, async (t) => {
      const { users } = await backendOf(t);
      const { status, text } = await users(query);

      assert.strictEqual(status, 404, text);
      assert.match(text, /^User not found/);
    });
  }

  test('a list whose sign-ins Firebase Auth does not answer for stands without them, and warns once', async (t) => {
    const { users, admin } = await backendOf(t);
    const warnings = captureConsole(t, ['warn']);
    await users('');
    const healthy = warnings.length;

    // The emulator refuses no look-up on demand
    t.mock.method(admin.auth(), 'getUsers', async () => { throw new Error('Firebase Auth does not answer'); });
    const { users: found } = answered(await users(''));

    assert.deepStrictEqual(found.map(({ uid, auth }) => [uid, auth]), [['ada', null], ['grace', null]]);
    assert.strictEqual(warnings.length - healthy, 1, warnings.join('\n'));
  });

  for (const environment of ['testing', 'development']) {
    test(`on a ${environment} backend too, nobody signed in is a 401, and a user a 403, also for their own account`, async (t) => {
      const { users } = await backendOf(t, { OMEGA_ENVIRONMENT: environment });

      for (const query of ['', 'uid=ada', `email=${EMAIL}`]) {
        const [nobody, ada] = [await users(query, null), await users(query, 'key-of-ada')];

        assert.deepStrictEqual([nobody.status, ada.status], [401, 403], `?${query}: ${nobody.text}, ${ada.text}`);
      }
    });
  }
});
