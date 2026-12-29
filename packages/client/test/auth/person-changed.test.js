/**
 * Whom a call goes out as while one person follows another on an open page: as the one the page
 * holds, or not at all. In between, Firebase holds the next person and the page still the last one,
 * since the next one's record has not landed.
 *
 * Real accounts sign in on the suite's own emulators. A case holds what was read of a record, since no
 * emulator gives that moment on demand. A call made while the session is restored is session-user.test.js's.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, needs, SPAWN_TIMEOUT } = require('../lib/door.js');
const { startFirebase, uidOf, AUTH_MODULES: modules } = require('../lib/emulator.js');

// A route of the backend's that wants to know who asks, and one that does not.
const OWN = 'GET /omega/user/subscription';
const PUBLIC = 'GET /omega/health';
const routes = { [OWN]: { json: { subscription: 'read' } }, [PUBLIC]: { json: { status: 'ok' } } };

const CHANGED = {
  code: 'person-changed',
  message: 'Somebody else is signed in now, so nothing was sent. Check who is signed in and try again.',
};

describe('auth-person-changed', { skip: needs('firebase', 'java') }, () => {
  let firebase;

  before(async () => { firebase = await startFirebase('person-changed'); });
  after(() => firebase?.stop());

  /**
   * Ada's page once Bob has signed in over her: his record has been read, and lands at `window.reads.release()`.
   * @param {object} [options] - `isDrawn`: the browser has a copy of his account, so the page draws him already.
   * @returns {Promise<object>} The page, with `ada`, `bob` and `asked()`, whose token each call of the route that asks who it is carried.
   */
  async function inBetween({ isDrawn = false } = {}) {
    const [ada, bob] = [await firebase.account(), await firebase.account()];
    const opened = await firebase.page({ modules, routes });
    const holds = await opened.call(async ({ omega, auth }, first, second, hasCopy) => {
      // His own sign-in leaves his copy, which another tab brings back once she is here
      if (hasCopy) await auth.signIn(omega, second);
      const copy = hasCopy ? auth.saved() : null;
      await auth.signIn(omega, first);
      if (hasCopy) omega.storage.set('auth', copy);

      window.reads = auth.holdReads(omega);
      await omega.auth.signInWithEmailAndPassword(second.email, second.password);
      await auth.until(() => window.reads.count() === 1);
      return { page: omega.auth.user.uid, drawn: omega.bindings.getContext().auth.user.uid, session: omega.firebaseAuth.currentUser.uid };
    }, ada, bob, isDrawn);
    assert.deepStrictEqual(holds, { page: ada.uid, drawn: isDrawn ? bob.uid : ada.uid, session: bob.uid }, 'the premise');

    return { ...opened, ada, bob, asked: () => opened.requests(OWN).map(({ headers }) => uidOf(headers.authorization)) };
  }

  for (const [named, options] of [
    ['whose record has not landed', {}],
    ['whose saved account the page draws already', { isDrawn: true }],
  ]) {
    test(`a call the page makes once somebody else has signed in, ${named}, is refused, and the backend hears nothing`, async () => {
      const { call, asked } = await inBetween(options);

      const refused = await call(({ omega }) => omega.request('/omega/user/subscription').then(() => null, ({ code, message }) => ({ code, message })));

      assert.deepStrictEqual(refused, CHANGED);
      assert.deepStrictEqual(asked(), []);
    });
  }

  test('getIdToken() hands nobody the token of the person who has signed in over the one on the page', async () => {
    const { call } = await inBetween();

    const refused = await call(({ omega }) => omega.auth.getIdToken().then(() => null, ({ code, message }) => ({ code, message })));

    assert.deepStrictEqual(refused, CHANGED);
  });

  test('a call that asks getUser() first waits for the next person, and goes out as them', async () => {
    const { call, bob, asked } = await inBetween();

    await call(async ({ omega, auth }) => {
      window.asking = omega.auth.getUser().then(() => omega.request('/omega/user/subscription'));
      await auth.turn();
    });
    const early = asked();
    const answered = await call(() => { window.reads.release(); return window.asking; });

    assert.deepStrictEqual(early, []);
    assert.deepStrictEqual(answered, { subscription: 'read' });
    assert.deepStrictEqual(asked(), [bob.uid]);
  });

  test('once the next person has landed a call goes out as them', async () => {
    const { call, bob, asked } = await inBetween();

    await call(async ({ omega, auth }, uid) => {
      window.reads.release();
      await auth.until(() => omega.auth.user.uid === uid);
      await omega.request('/omega/user/subscription');
    }, bob.uid);

    assert.deepStrictEqual(asked(), [bob.uid]);
  });

  // What a press waits for of its own can outlast the arrival of the next person: the page holds them by then
  test('a call that names the last person once the next one has landed is refused, by getIdToken() and sessionUser() too, and the backend hears nothing', async () => {
    const { call, ada, asked } = await inBetween();

    const refused = await call(async ({ omega }, uid) => {
      window.reads.release();
      await omega.auth.getUser();
      const said = (asking) => asking.then(() => null, ({ code, message }) => ({ code, message }));
      return Promise.all([
        said(omega.request('/omega/user/subscription', { uid })),
        said(omega.auth.getIdToken(false, uid)),
        said(omega.auth.sessionUser(uid)),
      ]);
    }, ada.uid);

    assert.deepStrictEqual(refused, [CHANGED, CHANGED, CHANGED]);
    assert.deepStrictEqual(asked(), []);
  });

  test('a call that names the person on the page goes out as them, one that names nobody too, and with nobody signed in any more it goes with no token', async () => {
    const { call, ada, bob, requests } = await inBetween();

    await call(async ({ omega, auth }, first, second) => {
      window.reads.release();
      await omega.auth.getUser();
      await omega.request('/omega/user/subscription', { uid: second });
      await omega.request('/omega/user/subscription', { uid: null });
      await omega.auth.signOut();
      await auth.until(() => !omega.auth.user.authenticated);
      await omega.request('/omega/user/subscription', { uid: first });
    }, ada.uid, bob.uid);

    const askedAs = requests(OWN).map(({ headers }) => (headers.authorization ? uidOf(headers.authorization) : null));
    assert.deepStrictEqual(askedAs, [bob.uid, bob.uid, null]);
  });

  test('a page that is starting, its first account still on the way, sends a call as the person whose session came back', async () => {
    const account = await firebase.account();
    const { call, requests } = await firebase.returning(account, { routes });

    const landed = await call(async ({ omega, auth }, config) => {
      const reads = auth.holdReads(omega);
      await omega.initialize(config);
      await auth.until(() => reads.count() === 1);
      await omega.request('/omega/user/subscription');
      return omega.auth.state;
    }, firebase.config);

    assert.strictEqual(landed, null, 'the premise: no account has landed');
    assert.deepStrictEqual(requests(OWN).map(({ headers }) => uidOf(headers.authorization)), [account.uid]);
  });

  test('a visitor\'s page sends a call as the person who has just signed in, before their record has landed', async () => {
    const account = await firebase.account();
    const { call, requests } = await firebase.page({ modules, routes });

    const holder = await call(async ({ omega, auth }, { email, password }) => {
      await omega.auth.settled;
      const reads = auth.holdReads(omega);
      await omega.auth.signInWithEmailAndPassword(email, password);
      await auth.until(() => reads.count() === 1);
      await omega.request('/omega/user/subscription');
      return omega.auth.user.uid;
    }, account);

    assert.strictEqual(holder, null, 'the premise: the page holds nobody');
    assert.deepStrictEqual(requests(OWN).map(({ headers }) => uidOf(headers.authorization)), [account.uid]);
  });

  // The SDK tells the page of an ended session in the same breath, so the case takes the person from Firebase alone.
  test('a call made once the session has ended, before the page has heard, goes out with no token', async () => {
    const account = await firebase.account();
    const { call, requests } = await firebase.page({ modules, routes });

    const holder = await call(async ({ omega, auth }, given) => {
      await auth.signIn(omega, given);
      omega.firebaseAuth.currentUser = null;
      await omega.request('/omega/user/subscription');
      return omega.auth.user.uid;
    }, account);

    assert.strictEqual(holder, account.uid, 'the premise: the page still holds the person');
    assert.deepStrictEqual(requests(OWN).map(({ headers }) => headers.authorization ?? null), [null]);
  });

  test('a request with auth: false and a wakeup go out though somebody else has signed in', async (t) => {
    const { call, requests } = await inBetween();

    await call(async ({ omega }) => {
      await omega.request('/omega/health', { auth: false });
      await omega.request('/omega/user/subscription', { wakeup: true });
    });

    await t.waitFor(() => assert.strictEqual(requests(OWN).length, 1, 'the wakeup arrived'), { timeout: SPAWN_TIMEOUT });
    assert.deepStrictEqual([PUBLIC, OWN].flatMap((key) => requests(key).map(({ headers }) => headers.authorization ?? null)), [null, null]);
  });

  test('a probe of the session in that moment signs nobody out', async () => {
    const { call, bob } = await inBetween();

    const session = await call(async ({ omega }) => {
      await omega.auth.probeSession();
      return omega.firebaseAuth.currentUser?.uid ?? null;
    });

    assert.strictEqual(session, bob.uid);
  });
});
