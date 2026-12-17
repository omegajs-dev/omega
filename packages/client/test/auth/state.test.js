/**
 * auth state tests: `omega.auth.user` and the one `{ user, denied }` each auth
 * change lands, over the real Firebase SDK signed in on emulators of the suite's
 * own. A case holds an account read back where the order of two answers is its
 * subject, and takes the network away where a failed read is.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, before, after, needs, clientPage, PAGE_CONFIG } = require('../lib/door.js');
const { handOn, LOOKUP, LISTEN } = require('@omega.js/devkit/test/firebase-emulator');
const { startFirebase } = require('../lib/emulator.js');

const modules = { auth: path.join(__dirname, '..', 'lib', 'page', 'auth.js') };

const planDoc = (id) => ({ subscription: { product: { id }, status: 'active' } });

describe('auth', () => {
  test('Auth Module: the User state > should enrich a missing displayName and photoURL from the provider entries', async () => {
    const { Omega } = await import('../../src/index.js');
    const { auth } = new Omega();

    const identity = auth._identity({
      uid: 'user-1',
      email: 'user@test.com',
      displayName: null,
      photoURL: null,
      providerData: [{ displayName: 'Provider Name', photoURL: 'https://example.com/p.png' }],
    });

    assert.deepStrictEqual(identity, {
      uid: 'user-1',
      email: 'user@test.com',
      displayName: 'Provider Name',
      photoURL: 'https://example.com/p.png',
      emailVerified: false,
    });
    assert.strictEqual(auth._identity(null), null);
  });

  test('Auth Module > should expose its methods and no other reader: auth.user is the one account surface', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    const names = ['listen', 'reload', 'signInWithEmailAndPassword', 'signOut', 'getUser', 'isAuthenticated', 'resolveSubscription'];
    assert.deepStrictEqual(await call(({ omega }, asked) => asked.filter((name) => typeof omega.auth[name] === 'function'), names), names.slice(0, 4));
  });

  test('Auth Module > should hold a signed-out User with Firebase disabled, before any listen and in what a listener is handed', async () => {
    const { call } = await clientPage({ modules, config: PAGE_CONFIG });
    const seen = await call(({ omega, auth }) => {
      const user = auth.told(omega, { user: omega.auth.user, denied: false });
      const [state] = auth.record(omega);
      return { user, keys: Object.keys(state), state: auth.told(omega, state) };
    });

    assert.deepStrictEqual(seen.keys, ['user', 'denied']);
    for (const { isUser, denied, authenticated, plan } of [seen.user, seen.state]) {
      assert.deepStrictEqual({ isUser, denied, authenticated, plan }, { isUser: true, denied: false, authenticated: false, plan: 'basic' });
    }
  });

  test('Auth Module: reload() waits for the session restore > should resolve signed out and fetch nothing with no Firebase auth', async () => {
    const { call } = await clientPage({ modules, config: PAGE_CONFIG });
    const seen = await call(async ({ omega, auth }) => {
      const reads = auth.callsOf(omega.auth, '_getAccountData');
      return { state: auth.told(omega, await omega.auth.reload()), reads: reads.length };
    });
    assert.strictEqual(seen.state.isUser, true);
    assert.strictEqual(seen.state.authenticated, false);
    assert.strictEqual(seen.reads, 0);
  });
});

describe('auth, signed in on the emulators', { skip: needs('firebase', 'java') }, () => {
  let firebase;

  before(async () => { firebase = await startFirebase('auth-state'); });
  after(() => firebase?.stop());

  /** The document a visitor comes back to with <account>'s session saved, its client loaded and not booted. */
  async function returning(account, options) {
    const opened = await firebase.page({ modules, ...options });
    await opened.call(({ omega, auth }, given) => auth.signIn(omega, given), account);
    await opened.page.reload();
    await opened.load(modules);
    return opened;
  }

  // `omega.auth.user` is a User built from the account document plus the
  // sign-in's identity, replaced before any callback runs, and the bindings read
  // it live under the one `auth.user` root.
  test('Auth Module: the User state > should deliver a User of the account document and the identity, as auth.user, in the bindings and in storage', async () => {
    const account = await firebase.account({ doc: { ...planDoc('pro'), notes: { created: 3 } }, displayName: 'Test User' });
    const { call } = await firebase.page({ modules, html: '<i data-omega-bind="auth.user.plan"></i><i data-omega-bind="auth.user.email"></i>' });
    const seen = await call(async ({ omega, auth }, given) => {
      const states = auth.record(omega);
      await auth.signIn(omega, given);
      return {
        states: states.map((state) => auth.told(omega, state)),
        profile: omega.auth.user.profile,
        notes: omega.auth.user.notes,
        bound: Array.from(document.querySelectorAll('i'), ({ textContent }) => textContent),
        stored: omega.storage.get('auth'),
      };
    }, account);

    assert.strictEqual(seen.states.length, 2, 'the signed-out page, then the account');
    assert.strictEqual(seen.states[0].authenticated, false);
    assert.deepStrictEqual(seen.states[1], {
      isUser: true, held: true, denied: false, authenticated: true, uid: account.uid, email: account.email, plan: 'pro', active: true,
    });
    assert.strictEqual(seen.profile.displayName, 'Test User');
    assert.strictEqual(seen.profile.emailVerified, true);
    assert.deepStrictEqual(seen.notes, { created: 3 }, 'a brand\'s own key rides beside the framework\'s');
    assert.deepStrictEqual(seen.bound, ['pro', account.email]);

    // Storage serializes the User to its stored document, so the persisted
    // identity sits under the document's `auth` branch (what sentry reads)
    assert.strictEqual(seen.stored.user.auth.uid, account.uid);
    assert.strictEqual(seen.stored.user.auth.email, account.email);
    assert.strictEqual(seen.stored.denied, false);
  });

  // a signed-in emission awaits the account fetch, a signed-out one fires
  // instantly, so a slow fetch could deliver a STALE signed-in state after a
  // newer signed-out one and make consumers redirect a signed-out page.
  test('Auth Module, auth state emission ordering > should drop a stale signed-in emission superseded by a signed-out one', async () => {
    const account = await firebase.account({ doc: planDoc('premium') });
    const { call } = await firebase.page({ modules, html: '<i data-omega-bind="auth.user.plan"></i>' });
    const seen = await call(async ({ omega, auth }, { email, password }) => {
      const states = auth.record(omega);
      await auth.until(() => states.length === 1);
      const reads = auth.holdReads(omega);

      await omega.auth.signInWithEmailAndPassword(email, password);
      await auth.until(() => reads.count() === 1);
      const stale = omega.auth._newestBuild;
      const held = states.length;

      // Signed-out state change: no fetch, so it delivers immediately
      await omega.auth.signOut();
      await auth.until(() => states.length === 2);

      reads.release();
      const landed = await stale;
      return {
        held, landed,
        states: states.map(({ user }) => user.authenticated),
        user: omega.auth.user.authenticated,
        bound: document.querySelector('i').textContent,
        stored: omega.storage.get('auth.user.auth.uid') ?? null,
      };
    }, account);

    assert.deepStrictEqual(seen, {
      held: 1, landed: false, states: [false, false], user: false, bound: 'basic', stored: null,
    }, 'the dropped emission reached no listener, no auth.user, no binding and no storage');
  });

  test('Auth Module, auth state emission ordering > should still deliver a slow signed-in emission when no newer state supersedes it', async () => {
    const account = await firebase.account({ doc: planDoc('premium') });
    const { call } = await firebase.page({ modules });
    const seen = await call(async ({ omega, auth }, { email, password }) => {
      const states = auth.record(omega);
      await auth.until(() => states.length === 1);
      const reads = auth.holdReads(omega);

      await omega.auth.signInWithEmailAndPassword(email, password);
      await auth.until(() => reads.count() === 1);
      const held = states.length;
      reads.release();
      await auth.until(() => states.length === 2);
      return { held, state: auth.told(omega, states[1]) };
    }, account);

    assert.strictEqual(seen.held, 1, 'nothing lands before the account has been read');
    assert.strictEqual(seen.state.uid, account.uid);
    assert.strictEqual(seen.state.plan, 'premium');
  });

  // Checkout boot and the extension auth helpers await exactly this.
  test('Auth Module, auth state emission ordering > should settle a once listener with the NEWEST state when its first build is superseded', async () => {
    const { call } = await returning(await firebase.account({ doc: planDoc('premium') }));
    const seen = await call(async ({ omega, auth }, config) => {
      const reads = auth.holdReads(omega);
      await omega.initialize(config);
      // The first state of this page is the saved session's, which blocks on its read
      const states = auth.record(omega, { once: true });
      await auth.until(() => reads.count() === 1);
      const stale = omega.auth._newestBuild;
      const held = states.length;

      // The signed-out change is the first state to land, so it settles the listener
      await omega.auth.signOut();
      await auth.until(() => omega.auth.state);
      reads.release();
      await stale;
      await auth.turn();
      return { held, states: states.map(({ user }) => user.authenticated) };
    }, firebase.config);

    assert.deepStrictEqual(seen, { held: 0, states: [false] }, 'it fires exactly once, never with the stale state');
  });

  // ONE `User` per auth state change, built once before anything reads it,
  // and every consumer (persistent listeners, once listeners, `auth.user`, the
  // bindings) holds that same instance.
  test('Auth Module: one state build per change > should fetch the account once and hand every listener the same User', async () => {
    const { call } = await returning(await firebase.account({ doc: planDoc('pro') }));
    const seen = await call(async ({ omega, auth }, config) => {
      const reads = auth.holdReads(omega);
      const bound = auth.callsOf(omega.bindings, 'update');
      const stored = auth.callsOf(omega.storage, 'set');
      await omega.initialize(config);

      const heard = [auth.record(omega), auth.record(omega), auth.record(omega, { once: true })];
      await auth.until(() => reads.count() === 1);
      reads.release();
      await omega.auth.settled;
      await auth.turn();

      const updates = bound.filter(([data]) => data.auth);
      return {
        reads: reads.count(),
        heard: heard.map((states) => states.map((state) => auth.told(omega, state)).map(({ held, plan }) => ({ held, plan }))),
        updates: updates.map(([data]) => Object.keys(data.auth).join() === 'user' && data.auth.user === omega.auth.user),
        writes: stored.filter(([key, value]) => key === 'auth' && value === omega.auth.state).length,
      };
    }, firebase.config);

    assert.deepStrictEqual(seen, {
      reads: 1,
      heard: [[{ held: true, plan: 'pro' }], [{ held: true, plan: 'pro' }], [{ held: true, plan: 'pro' }]],
      updates: [true],
      writes: 1,
    }, 'one read, one User, one bindings update and one storage write, however many listen');
  });

  test('Auth Module: one state build per change > should catch a late persistent listener up once and asynchronously, and settle a late once listener with the newest', async () => {
    const account = await firebase.account({ doc: planDoc('pro') });
    const { call } = await firebase.page({ modules });
    const seen = await call(async ({ omega, auth }, given) => {
      const reads = auth.callsOf(omega.auth, '_getAccountData');
      const early = auth.record(omega, { once: true });
      await auth.signIn(omega, given);

      const late = auth.record(omega);
      const atOnce = late.length;
      await auth.turn();
      const caughtUp = late.map((state) => auth.told(omega, state));

      await omega.auth.signOut();
      await auth.until(() => !omega.auth.user.authenticated);
      const later = auth.record(omega, { once: true });
      await auth.turn();
      return { atOnce, caughtUp, reads: reads.length, early: early.length, later: later.map((state) => auth.told(omega, state)) };
    }, account);

    assert.strictEqual(seen.atOnce, 0, 'the catch-up never runs inside listen()');
    assert.deepStrictEqual(seen.caughtUp.map(({ held, uid }) => ({ held, uid })), [{ held: true, uid: account.uid }], 'the late listener hears the landed state once');
    assert.strictEqual(seen.reads, 1, 'catching up builds nothing new');
    assert.strictEqual(seen.early, 1, 'the early once listener never fires again');
    assert.deepStrictEqual(seen.later.map(({ held, authenticated }) => ({ held, authenticated })), [{ held: true, authenticated: false }]);
  });

  // a page that wrote something the backend lands (a purchase, a cancel)
  // re-reads the account through `omega.auth.reload()`: the same build as an auth
  // state change, so the bindings, the storage and every listener move with it.
  test('Auth Module: reload() re-reads the account > should rebuild auth.user from a fresh fetch and deliver it to every persistent listener', async () => {
    const account = await firebase.account({ doc: {} });
    const { call } = await firebase.page({ modules, html: '<i data-omega-bind="auth.user.plan"></i>' });
    const before = await call(async ({ omega, auth }, given) => {
      window.states = auth.record(omega);
      await auth.signIn(omega, given);
      return window.states.map(({ user }) => user.plan);
    }, account);
    assert.deepStrictEqual(before, ['basic', 'basic']);

    // The webhook landed the purchase
    await firebase.seed(`users/${account.uid}`, planDoc('pro'));
    const seen = await call(async ({ omega, auth }) => {
      const state = await omega.auth.reload();
      const { states } = window;
      return {
        state: auth.told(omega, state),
        heard: states.length,
        last: states.at(-1) === state,
        bound: document.querySelector('i').textContent,
        stored: omega.storage.get('auth.user.subscription.product.id'),
      };
    });
    assert.deepStrictEqual([seen.state.held, seen.state.plan, seen.state.denied], [true, 'pro', false]);
    assert.deepStrictEqual([seen.heard, seen.last], [3, true], 'every persistent listener hears the reload once more');
    assert.deepStrictEqual([seen.bound, seen.stored], ['pro', 'pro']);
  });

  test('Auth Module: reload() re-reads the account > should land a signed-out User when no Firebase user is signed in', async () => {
    const { call } = await firebase.page({ modules });
    const seen = await call(async ({ omega, auth }) => {
      const reads = auth.callsOf(omega.auth, '_getAccountData');
      const states = auth.record(omega);
      await auth.until(() => states.length === 1);
      const state = await omega.auth.reload();
      return { state: auth.told(omega, state), heard: states.length, reads: reads.length };
    });
    assert.deepStrictEqual([seen.state.isUser, seen.state.held, seen.state.authenticated], [true, true, false]);
    assert.deepStrictEqual([seen.heard, seen.reads], [2, 0], 'a signed-out reload is heard, and fetches nothing');
  });

  test('Auth Module: reload() re-reads the account > should resolve with the newer landed state when a state change supersedes it mid-fetch', async () => {
    const account = await firebase.account({ doc: planDoc('pro') });
    const { call } = await firebase.page({ modules });
    const seen = await call(async ({ omega, auth }, given) => {
      await auth.signIn(omega, given);
      const states = auth.record(omega);
      await auth.turn();
      const reads = auth.holdReads(omega);

      const reloading = omega.auth.reload();
      await auth.until(() => reads.count() === 1);
      const held = states.length;
      // A sign-out lands while the reload is still fetching
      await omega.auth.signOut();
      await auth.until(() => states.length === 2);
      reads.release();
      const state = await reloading;
      return { held, heard: states.length, state: auth.told(omega, state) };
    }, account);

    assert.deepStrictEqual([seen.held, seen.heard], [1, 2], 'the stale reload is never delivered');
    assert.deepStrictEqual([seen.state.held, seen.state.authenticated], [true, false], 'the reload resolves with the newer state');
  });

  test('Auth Module: reload() re-reads the account > should follow a superseding build that is itself still fetching', async () => {
    const first = await firebase.account({ doc: {} });
    const second = await firebase.account({ doc: planDoc('pro') });
    const { call } = await firebase.page({ modules });
    const seen = await call(async ({ omega, auth }, one, two) => {
      await auth.signIn(omega, one);
      const states = auth.record(omega);
      await auth.turn();
      const reads = auth.holdReads(omega);

      let settled = false;
      const reloading = omega.auth.reload();
      reloading.then(() => { settled = true; });
      await auth.until(() => reads.count() === 1);
      const superseded = omega.auth._newestBuild;
      // Another account signs in and starts its own fetch before the reload's returns
      await omega.auth.signInWithEmailAndPassword(two.email, two.password);
      await auth.until(() => reads.count() === 2);

      reads.release(0);
      await superseded;
      await auth.turn();
      const waited = !settled;
      reads.release(1);
      const state = await reloading;
      return { waited, heard: states.length, state: auth.told(omega, state) };
    }, first, second);

    assert.strictEqual(seen.waited, true, 'the superseded reload waits for the newer build');
    assert.strictEqual(seen.heard, 2);
    assert.deepStrictEqual([seen.state.held, seen.state.uid, seen.state.plan], [true, second.uid, 'pro'], 'and resolves with what that build landed');
  });

  // Right after a page load Firebase is still restoring the saved session, so
  // `currentUser` reads null until `authStateReady()` resolves; a reload() called
  // then must wait for the restored user, never land a signed-out state.
  test('Auth Module: reload() waits for the session restore > should land nothing until the restore settles, then resolve with the restored user', async () => {
    const account = await firebase.account({ doc: planDoc('pro') });
    // The restore asks the Auth server about the saved session, and the case holds that answer
    let gate = Promise.resolve();
    const { call } = await returning(account, { routes: { [LOOKUP]: async (request) => { await gate; return handOn(request); } } });
    let answer;
    gate = new Promise((resolve) => { answer = resolve; });

    const pending = await call(async ({ omega, auth }, config) => {
      await omega.initialize(config);
      window.reads = auth.callsOf(omega.auth, '_getAccountData');
      window.states = auth.record(omega);
      window.reloading = omega.auth.reload();
      window.settled = false;
      window.reloading.then(() => { window.settled = true; });
      await new Promise((resolve) => { setTimeout(resolve, 200); });
      return { settled: window.settled, heard: window.states.length, state: omega.auth.state };
    }, firebase.config);
    assert.deepStrictEqual(pending, { settled: false, heard: 0, state: null }, 'no state lands while the restore is pending');

    answer();
    const state = await call(async ({ omega, auth }) => auth.told(omega, await window.reloading));
    assert.deepStrictEqual([state.uid, state.authenticated, state.plan], [account.uid, true, 'pro']);
  });

  // A doc not written yet is the NORMAL state for the seconds after a signup; a
  // rules permission-denied on the account read is a real failure. Consumers
  // branch on `state.denied`, never on an empty account, or a fresh signup would
  // be signed out.
  test('Auth Module, pending vs denied account reads > should return an empty document for one not written yet, and the raw stored one as it is', async () => {
    const unwritten = await firebase.account();
    const written = await firebase.account({ doc: planDoc('premium') });
    const { call } = await firebase.page({ modules });
    const read = (account) => call(async ({ omega, auth }, given) => {
      await auth.signIn(omega, given);
      return { document: await omega.auth._getAccountData(given.uid), denied: omega.auth.state.denied };
    }, account);

    assert.deepStrictEqual(await read(unwritten), { document: {}, denied: false }, 'a missing doc is pending, not a failure: the User resolves it to the empty shape');
    assert.deepStrictEqual(await read(written), { document: planDoc('premium'), denied: false });
  });

  test('Auth Module, pending vs denied account reads > should rethrow a permission-denied read and deliver denied, with a signed-in User still built', async () => {
    const account = await firebase.account({ doc: planDoc('premium'), refused: true });
    const { call } = await firebase.page({ modules });
    const seen = await call(async ({ omega, auth }, given) => {
      const captured = auth.callsOf(omega.sentry, 'captureException');
      const states = auth.record(omega);
      await auth.signIn(omega, given);
      const reported = captured.length;
      const code = await omega.auth._getAccountData(given.uid).then(() => null, (error) => error.code);
      return { code, reported, state: auth.told(omega, states.at(-1)) };
    }, account);

    assert.strictEqual(seen.code, 'permission-denied');
    assert.strictEqual(seen.reported, 1, 'and it still reaches monitoring');
    assert.deepStrictEqual(seen.state, {
      isUser: true, held: true, denied: true, authenticated: true, uid: account.uid, email: account.email, plan: 'basic', active: false,
    }, 'the identity still lands, so nothing downstream null-checks');
  });

  test('Auth Module, pending vs denied account reads > should degrade a non-permission failure to the empty account with denied false', async () => {
    const account = await firebase.account({ doc: planDoc('premium') });
    const { call } = await firebase.page({ modules, routes: { [LISTEN]: { abort: true } } });
    const seen = await call(async ({ omega, auth }, given) => {
      const captured = auth.callsOf(omega.sentry, 'captureException');
      await auth.signIn(omega, given);
      return { reported: captured.length, state: auth.told(omega, omega.auth.state) };
    }, account);

    assert.strictEqual(seen.reported, 1);
    assert.deepStrictEqual([seen.state.uid, seen.state.plan, seen.state.denied], [account.uid, 'basic', false], 'a transient failure is not a denial');
  });
});
