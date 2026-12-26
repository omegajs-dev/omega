/**
 * Who asks for the signed-in person right after a page load waits until Firebase has restored the
 * session it saved (`omega.auth.sessionUser()`): a request, `getIdToken()` and `probeSession()`.
 * What needs nobody signed in waits for nothing. Two probes at once are session-probe.test.js's.
 *
 * A real session comes back on the suite's own Auth emulator, whose answer about it a case holds.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, needs, clientPage, PAGE_CONFIG, SPAWN_TIMEOUT } = require('../lib/door.js');
const { startFirebase, AUTH_MODULES } = require('../lib/emulator.js');

const wait = { timeout: SPAWN_TIMEOUT };

// A route of the backend's that wants to know who asks, and one that does not.
const OWN = 'GET /omega/user/subscription';
const PUBLIC = 'GET /omega/health';
const ANSWERS = { [OWN]: { json: { subscription: 'read' } }, [PUBLIC]: { json: { status: 'ok' } } };

/** Whose token a request or an answer carries, null for none. */
const uidOf = (token) => (token ? JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).user_id : null);

describe('session-user', { skip: needs('firebase', 'java') }, () => {
  let firebase;

  before(async () => { firebase = await startFirebase('session-user'); });
  after(() => firebase?.stop());

  test('a request made while the session is being restored goes out once that has ended, with the person\'s token', async (t) => {
    const account = await firebase.account();
    const { call, requests, answer } = await firebase.restoring(t, account, { routes: ANSWERS });

    await call(async ({ omega, auth }) => {
      window.asking = omega.request('/omega/user/subscription');
      await auth.turn();
    });
    const early = requests(OWN).length;
    answer();
    const answered = await call(() => window.asking);

    assert.strictEqual(early, 0);
    assert.deepStrictEqual(answered, { subscription: 'read' });
    assert.deepStrictEqual(requests(OWN).map(({ headers }) => uidOf(headers.authorization)), [account.uid]);
  });

  test('getIdToken() and probeSession() asked in that moment answer for the person who is coming back', async (t) => {
    const account = await firebase.account();
    const { call, answer } = await firebase.restoring(t, account);

    await call(async ({ omega, auth }) => {
      window.asking = Promise.all([omega.auth.getIdToken(), omega.auth.probeSession()]);
      await auth.turn();
    });
    answer();
    const [token, probed] = await call(() => window.asking);

    assert.deepStrictEqual([uidOf(token), probed], [account.uid, 'alive']);
  });

  test('with nobody signed in a request goes out with no token, and getIdToken() answers null, which is no error', async () => {
    const { call, page, requests } = await firebase.page({ routes: ANSWERS });
    const errors = [];
    page.on('console', (line) => { if (line.type() === 'error') errors.push(line.text()); });

    const token = await call(async ({ omega }) => {
      await omega.request('/omega/user/subscription');
      return omega.auth.getIdToken();
    });

    assert.strictEqual(token, null);
    assert.deepStrictEqual(requests(OWN).map(({ headers }) => headers.authorization ?? null), [null]);
    assert.deepStrictEqual(errors, []);
  });

  test('a request with auth: false and a wakeup go out while the session is still being restored', async (t) => {
    const { call, requests, answer } = await firebase.restoring(t, await firebase.account(), { routes: ANSWERS });

    await call(async ({ omega }) => {
      await omega.request('/omega/health', { auth: false });
      await omega.request('/omega/user/subscription', { wakeup: true });
    });
    await t.waitFor(() => assert.strictEqual(requests(OWN).length, 1, 'the wakeup arrived'), wait);
    const landed = await call(({ omega }) => omega.auth.state);
    answer();

    assert.strictEqual(requests(PUBLIC).length, 1);
    assert.strictEqual(landed, null, 'the premise: nobody has come back yet');
  });
});

describe('session-user, a site with no Firebase', () => {
  test('a request goes out at once, with no token', async () => {
    const { call, requests } = await clientPage({
      modules: AUTH_MODULES, routes: ANSWERS, config: { ...PAGE_CONFIG, dev: { ports: { hosting: 5002 } } },
    });

    await call(async ({ omega }) => { await omega.request('/omega/user/subscription'); });

    assert.deepStrictEqual(requests(OWN).map(({ headers }) => headers.authorization ?? null), [null]);
  });
});
