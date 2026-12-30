/**
 * auth state tests: `omega.auth.user` and the one `{ user, denied, stale, saved }` each
 * auth change lands, over the real Firebase SDK signed in on emulators of the suite's
 * own. A case holds an account read back where the order of two answers is its
 * subject, and takes the network away where a failed read is. What a change of the
 * record does while a page is open is follow.test.js's, and what a page shows of the
 * account the browser saved is stale.test.js's.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, needs, clientPage, PAGE_CONFIG } = require('../lib/door.js');
const { LISTEN, handOn } = require('@omega.js/devkit/test/firebase-emulator');
const { settledDoc } = require('@omega.js/devkit/test/settled-doc');
const { startFirebase, ACTIVITY, AUTH_MODULES: modules } = require('../lib/emulator.js');
const { paintIdentity } = require('../../src/modules/identity-paint.js');

// A sign-in by custom token, a call of the SDK's that a page of these suites hands on when its case makes one.
const CUSTOM_TOKEN = 'POST /identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken';

const planDoc = (id) => ({ subscription: { product: { id }, status: 'active' } });

// A name and a picture of a person's own, as an account is signed up with them.
const ADA = { displayName: 'Ada Lovelace', photoUrl: 'https://img.brand.test/ada.png' };

/** What the browser keeps of an account signed up as ADA until its record was read: who they are. */
const copyOf = ({ uid, email }) => ({
  user: { authenticated: true, uid, email, profile: { displayName: ADA.displayName, photoURL: ADA.photoUrl } },
});

describe('auth', () => {
  test('Auth Module: the User state > should enrich a missing displayName and photoURL from the provider entries', async () => {
    const { Omega } = await import('../../src/index.js');
    const { auth } = new Omega();

    const identity = auth._identity({
      uid: 'user-1',
      email: 'user@example.com',
      displayName: null,
      photoURL: null,
      providerData: [{ displayName: 'Provider Name', photoURL: 'https://example.com/p.png' }],
    });

    assert.deepStrictEqual(identity, {
      uid: 'user-1',
      email: 'user@example.com',
      displayName: 'Provider Name',
      photoURL: 'https://example.com/p.png',
      emailVerified: false,
    });
    assert.strictEqual(auth._identity(null), null);
  });

  test('Auth Module > should expose its methods and no other reader: auth.user is the one account surface', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    const names = ['listen', 'reload', 'signInWithEmailAndPassword', 'signOut', 'getUser', 'isAuthenticated', 'resolveSubscription'];
    assert.deepStrictEqual(await call(({ omega }, asked) => asked.filter((name) => typeof omega.auth[name] === 'function'), names), names.slice(0, 5));
  });

  for (const [named, config] of [
    ['no Firebase config', PAGE_CONFIG],
    ['a Firebase config with an empty apiKey', { ...PAGE_CONFIG, cloud: { config: { apiKey: '', projectId: '' } } }],
  ]) {
    test(`Auth Module > should hold a signed-out User with ${named}, before the start and in the one state every listener is handed, whenever it was set`, async () => {
      const { call } = await clientPage({ modules });
      const seen = await call(async ({ omega, auth }, given) => {
        const user = auth.told(omega, { user: omega.auth.user, denied: false, stale: false });
        const early = auth.record(omega);
        const inside = early.length;
        await omega.initialize(given);
        const late = auth.record(omega);
        await auth.turn();
        const { user: person, ...marks } = early[0];
        return { user, inside, marks, heard: [early, late].map((states) => states.map((state) => auth.told(omega, state))) };
      }, config);

      const signedOut = { isUser: true, denied: false, stale: false, authenticated: false, uid: null, email: null, plan: 'basic', active: false };
      assert.deepStrictEqual(seen.marks, { denied: false, stale: false, saved: false, termsRequired: false });
      assert.deepStrictEqual(seen.user, { ...signedOut, held: false }, 'before the start nothing has landed');
      assert.strictEqual(seen.inside, 0, 'never inside listen() itself');
      assert.deepStrictEqual(seen.heard, [[{ ...signedOut, held: true }], [{ ...signedOut, held: true }]]);
    });

    test(`Auth Module > should be settled once it has started with ${named}, show what a signed-out person sees, and answer settleTerms() with no request`, async () => {
      const { call, requests } = await clientPage({ modules, config, html: '<p data-omega-bind="@show !auth.user.authenticated" hidden>Sign in</p>' });
      const seen = await call(async ({ omega, auth }) => {
        // What has not answered by the next turn never does
        const nothing = () => auth.turn().then(() => 'nothing');
        return {
          settled: await Promise.race([omega.auth.settled.then(() => 'settled'), nothing()]),
          isShown: !document.querySelector('p').hidden,
          agreed: await Promise.race([omega.auth.settleTerms(), nothing()]),
        };
      });

      assert.deepStrictEqual(seen, { settled: 'settled', isShown: true, agreed: false });
      assert.deepStrictEqual(requests(ACTIVITY), []);
    });
  }

  test('Auth Module: reload() waits for the session restore > should resolve signed out and fetch nothing with no Firebase auth', async () => {
    const { call } = await clientPage({ modules, config: PAGE_CONFIG });
    const seen = await call(async ({ omega, auth }) => {
      const follows = auth.callsOf(omega.auth, '_followAccount');
      return { state: auth.told(omega, await omega.auth.reload()), reads: follows.length };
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

  // `omega.auth.user` is a User built from the account document plus the
  // sign-in's identity, replaced before any callback runs, and the bindings read
  // it live under the one `auth.user` root.
  test('Auth Module: the User state > should deliver a User of the account document and the identity, as auth.user and in the bindings', async () => {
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
      };
    }, account);

    assert.strictEqual(seen.states.length, 2, 'the signed-out page, then the account');
    assert.strictEqual(seen.states[0].authenticated, false);
    assert.deepStrictEqual(seen.states[1], {
      isUser: true, held: true, denied: false, stale: false, authenticated: true, uid: account.uid, email: account.email, plan: 'pro', active: true,
    });
    assert.strictEqual(seen.profile.displayName, 'Test User');
    assert.strictEqual(seen.profile.emailVerified, true);
    assert.deepStrictEqual(seen.notes, { created: 3 }, 'a brand\'s own key rides beside the framework\'s');
    assert.deepStrictEqual(seen.bound, ['pro', account.email]);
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
      const named = auth.saved().user.email === email;

      // It lands at once, with no fetch, and is no news: nobody heard of the sign-in
      await omega.auth.signOut();
      await auth.until(() => auth.saved() === null);

      reads.release();
      await auth.turn();
      return {
        named,
        states: states.map(({ user }) => user.authenticated),
        user: omega.auth.user.authenticated,
        bound: document.querySelector('i').textContent,
        stored: auth.saved(),
      };
    }, account);

    assert.deepStrictEqual(seen, {
      named: true, states: [false], user: false, bound: 'basic', stored: null,
    }, 'the dropped emission reached no listener, no auth.user and no binding, and the saved copy stays empty');
  });

  // Firebase drops the person, then has the browser forget them, and only then tells anybody. A
  // record asked for in between is asked for by nobody. The case holds the two steps apart: no
  // browser gives that moment on demand.
  test('Auth Module, auth state emission ordering > should land nothing and report nothing for a record asked for in the middle of a sign-out', async () => {
    const account = await firebase.account({ doc: planDoc('premium') });
    const { call } = await firebase.page({ modules });
    const seen = await call(async ({ omega, auth }, { email, password }) => {
      const gate = () => {
        let open;
        return { opened: new Promise((resolve) => { open = resolve; }), open: () => open() };
      };
      const [codeComes, sessionGoes] = [gate(), gate()];
      const reported = auth.callsOf(omega.sentry, 'captureException');
      const states = auth.record(omega);
      await auth.until(() => states.length === 1);

      const load = omega.loadFirebaseFirestore;
      const kept = omega.firebaseAuth.persistenceManager;
      const forget = kept.removeCurrentUser;
      omega.loadFirebaseFirestore = async () => { await codeComes.opened; return load.call(omega); };
      kept.removeCurrentUser = async () => { await sessionGoes.opened; return forget.call(kept); };

      await omega.auth.signInWithEmailAndPassword(email, password);
      await auth.until(() => auth.saved()?.user.email === email);
      const leaving = omega.auth.signOut();
      await auth.until(() => omega.firebaseAuth.currentUser === null);
      codeComes.open();
      await auth.until(() => omega.auth._stopFollowing === null);
      sessionGoes.open();
      await leaving;
      await auth.until(() => auth.saved() === null);

      return { reported: reported.length, states: states.map(({ user, denied }) => ({ uid: user.uid, denied })) };
    }, account);

    assert.deepStrictEqual(seen, { reported: 0, states: [{ uid: null, denied: false }] });
  });

  // The sign-out was asked first, so it ends the session before the sign-in and never the new one.
  for (const [method, given] of [
    // The emulator takes a custom token that is no more than the claims
    ['signInWithCustomToken', ({ uid }) => [JSON.stringify({ uid })]],
    ['signInWithEmailAndPassword', ({ email, password }) => [email, password]],
  ]) {
    test(`Auth Module, auth state emission ordering > should keep the person of a ${method}() that was called while the sign-out before it still ran`, async () => {
      const leaver = await firebase.account({ doc: {} });
      const comer = await firebase.account({ doc: {} });
      const { call } = await firebase.page({ modules, routes: { [CUSTOM_TOKEN]: handOn } });
      const seen = await call(async ({ omega, auth }, first, name, args) => {
        await auth.signIn(omega, first);
        const { promise: goesOn, resolve: goOn } = Promise.withResolvers();
        let isHeld = false;
        // Firebase asks here before it ends a session
        omega.firebaseAuth.beforeAuthStateChanged((user) => {
          if (user) return undefined;
          isHeld = true;
          return goesOn;
        });

        const leaving = omega.auth.signOut();
        await auth.until(() => isHeld);
        const held = omega.firebaseAuth.currentUser.uid;

        // The sign-in is over before the sign-out goes on, or has come as far as its wait for it
        const waits = auth.callsOf(omega.auth, '_signInSession');
        const coming = omega.auth[name](...args);
        await Promise.race([coming, auth.until(() => waits.length === 1)]);
        goOn();
        await Promise.all([leaving, coming]);
        return { held, uid: (await omega.auth.getUser()).uid };
      }, leaver, method, given(comer));

      assert.deepStrictEqual(seen, { held: leaver.uid, uid: comer.uid });
    });
  }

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

  // The checkout and the extension's sync with background await exactly this.
  test('Auth Module, auth state emission ordering > should answer getUser() with the NEWEST person when the sign-in it waited for is superseded', async () => {
    const { call } = await firebase.returning(await firebase.account({ doc: planDoc('premium') }));
    const seen = await call(async ({ omega, auth }, config) => {
      const reads = auth.holdReads(omega);
      await omega.initialize(config);
      // The first state of this page is the saved session's, which blocks on its read
      const answers = [];
      omega.auth.getUser().then((user) => answers.push(user.authenticated));
      await auth.until(() => reads.count() === 1);
      const held = answers.length;

      // The signed-out change is the first state to land, so it is the answer
      await omega.auth.signOut();
      await auth.until(() => omega.auth.state);
      reads.release();
      await auth.turn();
      return { held, answers };
    }, firebase.config);

    assert.deepStrictEqual(seen, { held: 0, answers: [false] }, 'never the person whose record came too late');
  });

  test('Auth Module > should answer getUser() right after a sign-in with that person and the plan of their record', async () => {
    const account = await firebase.account({ doc: planDoc('pro') });
    const { call } = await firebase.page({ modules });
    const seen = await call(async ({ omega }, { email, password }) => {
      await omega.auth.settled;
      const before = omega.auth.user.authenticated;
      await omega.auth.signInWithEmailAndPassword(email, password);
      const { uid, plan } = await omega.auth.getUser();
      return { before, uid, plan };
    }, account);

    assert.deepStrictEqual(seen, { before: false, uid: account.uid, plan: 'pro' });
  });

  // ONE `User` per state, the saved account's and the server's, built once before anything
  // reads it, and every consumer (each listener, the bindings, and `auth.user` for the
  // server's) holds that same instance.
  test('Auth Module: one state build per change > should fetch the account once and hand every listener the same User, the saved one first', async () => {
    const { call } = await firebase.returning(await firebase.account({ doc: planDoc('pro') }));
    const seen = await call(async ({ omega, auth }, config) => {
      const reads = auth.holdReads(omega);
      const bound = auth.callsOf(omega.bindings, 'update');
      const stored = auth.callsOf(omega.storage, 'set');
      await omega.initialize(config);

      const heard = [auth.record(omega), auth.record(omega)];
      await auth.until(() => reads.count() === 1);
      await auth.turn();
      reads.release();
      await omega.auth.settled;
      await auth.turn();

      const [first, second] = heard;
      const updates = bound.filter(([data]) => data.auth);
      return {
        reads: reads.count(),
        heard: heard.map((states) => states.map((state) => ({ held: auth.told(omega, state).held, plan: state.user.plan, saved: state.saved }))),
        isShared: first.every(({ user }, index) => user === second[index]?.user),
        updates: updates.map(([{ auth: { user, ...marks } }], index) => ({ isTold: user === first[index]?.user, ...marks })),
        saves: stored.filter(([key]) => key === 'auth').length,
      };
    }, firebase.config);

    const both = [{ held: false, plan: 'pro', saved: true }, { held: true, plan: 'pro', saved: false }];
    assert.deepStrictEqual(seen, {
      reads: 1,
      heard: [both, both],
      isShared: true,
      updates: [{ isTold: true, stale: false, saved: true }, { isTold: true, stale: false, saved: false }],
      saves: 1,
    }, 'one read, one User and one bindings update for each of the two, and one save, since the copy is this person\'s already, however many listen');
  });

  test('Auth Module: one state build per change > should catch a late listener up once and asynchronously', async () => {
    const account = await firebase.account({ doc: planDoc('pro') });
    const { call } = await firebase.page({ modules });
    const seen = await call(async ({ omega, auth }, given) => {
      const reads = auth.callsOf(omega.auth, '_followAccount');
      await auth.signIn(omega, given);

      const late = auth.record(omega);
      const atOnce = late.length;
      await auth.turn();
      return { atOnce, caughtUp: late.map((state) => auth.told(omega, state)), reads: reads.length };
    }, account);

    assert.strictEqual(seen.atOnce, 0, 'the catch-up never runs inside listen()');
    assert.deepStrictEqual(seen.caughtUp.map(({ held, uid }) => ({ held, uid })), [{ held: true, uid: account.uid }], 'the late listener hears the landed state once');
    assert.strictEqual(seen.reads, 1, 'catching up builds nothing new');
  });

  // ---- A listener set before the start ---------------------------------------

  // A page's own code runs as it loads, ahead of `omega.initialize()`.
  test('Auth Module: a listener set before the start > should hear the person whose session the browser kept first, saved and then as the server has them, and then their sign-out', async () => {
    const account = await firebase.account({ doc: planDoc('pro') });
    const { call } = await firebase.returning(account);
    const heard = await call(async ({ omega, auth }, config) => {
      const states = auth.record(omega);
      await omega.initialize(config);
      await omega.auth.settled;
      await omega.auth.signOut();
      await auth.until(() => !omega.auth.user.authenticated);
      await auth.turn();
      return states.map(({ user, saved }) => ({ uid: user.uid, plan: user.plan, saved }));
    }, firebase.config);

    assert.deepStrictEqual(heard, [
      { uid: account.uid, plan: 'pro', saved: true }, { uid: account.uid, plan: 'pro', saved: false }, { uid: null, plan: 'basic', saved: false },
    ]);
  });

  test('Auth Module: a listener set before the start > should hear once that nobody is signed in, after the start and never inside listen(), and nothing where it was ended before', async () => {
    const { call } = await firebase.page({ modules, config: undefined });
    const seen = await call(async ({ omega, auth }, config) => {
      const states = auth.record(omega);
      const inside = states.length;
      const ended = [];
      const off = omega.auth.listen((state) => ended.push(state));
      off();
      await omega.initialize(config);
      await omega.auth.settled;
      await auth.turn();
      return { inside, heard: states.map(({ user }) => user.authenticated), ended: ended.length };
    }, firebase.config);

    assert.deepStrictEqual(seen, { inside: 0, heard: [false], ended: 0 });
  });

  // a page that wrote something the backend lands (a purchase, a cancel)
  // re-reads the account through `omega.auth.reload()`: the same build as an auth
  // state change, so the bindings, the storage and every listener move with it.
  test('Auth Module: reload() re-reads the account > should resolve with a change made just before it, though a listener on the record is open, and tell every persistent listener each time', async () => {
    const account = await firebase.account({ doc: {} });
    const { call } = await firebase.page({ modules, html: '<i data-omega-bind="auth.user.plan"></i>' });
    const before = await call(async ({ omega, auth }, given) => {
      window.states = auth.record(omega);
      await auth.signIn(omega, given);
      return window.states.map(({ user }) => user.plan);
    }, account);
    assert.deepStrictEqual(before, ['basic', 'basic']);

    // The backend landed a purchase and another email
    await firebase.seed(`users/${account.uid}`, settledDoc({ ...planDoc('pro'), auth: { uid: account.uid, email: 'moved@brand.test' } }));
    const seen = await call(async ({ omega, auth }) => {
      const { states } = window;
      const state = await omega.auth.reload();
      const first = { state: auth.told(omega, state), isLast: states.at(-1) === state };
      const heard = states.length;
      const again = await omega.auth.reload();
      return {
        ...first,
        again: { heard: states.length - heard, isLast: states.at(-1) === again },
        bound: document.querySelector('i').textContent,
        stored: auth.saved().user.email,
      };
    });
    assert.deepStrictEqual([seen.state.held, seen.state.plan, seen.state.denied, seen.state.stale, seen.isLast], [true, 'pro', false, false, true]);
    assert.deepStrictEqual(seen.again, { heard: 1, isLast: true }, 'a reload is heard once, though nothing changed since the last');
    assert.deepStrictEqual([seen.bound, seen.stored], ['pro', 'moved@brand.test']);
  });

  test('Auth Module: reload() re-reads the account > should land a signed-out User when no Firebase user is signed in', async () => {
    const { call } = await firebase.page({ modules });
    const seen = await call(async ({ omega, auth }) => {
      const reads = auth.callsOf(omega.auth, '_followAccount');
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
      // Another account signs in and starts its own fetch before the reload's returns
      await omega.auth.signInWithEmailAndPassword(two.email, two.password);
      await auth.until(() => reads.count() === 2);

      reads.release(0);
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
  test('Auth Module: reload() waits for the session restore > should land nothing until the restore settles, then resolve with the restored user', async (t) => {
    const account = await firebase.account({ doc: planDoc('pro') });
    const { call, answer } = await firebase.restoring(t, account);

    const pending = await call(async ({ omega, auth }) => {
      window.states = auth.record(omega);
      window.reloading = omega.auth.reload();
      window.settled = false;
      window.reloading.then(() => { window.settled = true; });
      await auth.turn();
      return { settled: window.settled, heard: window.states.length, state: omega.auth.state };
    });
    assert.deepStrictEqual(pending, { settled: false, heard: 0, state: null }, 'no state lands while the restore is pending');

    answer();
    const state = await call(async ({ omega, auth }) => auth.told(omega, await window.reloading));
    assert.deepStrictEqual([state.uid, state.authenticated, state.plan], [account.uid, true, 'pro']);
  });

  // A doc not written yet is the NORMAL state for the seconds after a signup; a
  // rules permission-denied on the account read is a real failure. Consumers
  // branch on `state.denied`, never on an empty account, or a fresh signup would
  // be signed out.
  test('Auth Module, pending vs denied account reads > should read an empty document for one not written yet, and the raw stored one as it is', async () => {
    const stored = settledDoc(planDoc('premium'));
    const unwritten = await firebase.account({ doc: null });
    const written = await firebase.account({ doc: stored });
    const { call } = await firebase.page({ modules });
    const read = (account) => call(async ({ omega, auth }, given) => {
      const reads = auth.readsOf(omega);
      await auth.signIn(omega, given);
      return { read: reads.at(-1), denied: omega.auth.state.denied };
    }, account);

    assert.deepStrictEqual(await read(unwritten), { read: { document: {} }, denied: false }, 'a missing doc is pending, not a failure: the User resolves it to the empty shape');
    assert.deepStrictEqual(await read(written), { read: { document: stored }, denied: false });
  });

  test('Auth Module, pending vs denied account reads > should deliver denied for a read the rules refuse, report it, and still build a signed-in User', async () => {
    const account = await firebase.account({ doc: planDoc('premium'), refused: true });
    const { call } = await firebase.page({ modules });
    const seen = await call(async ({ omega, auth }, given) => {
      const captured = auth.callsOf(omega.sentry, 'captureException');
      const states = auth.record(omega);
      await auth.signIn(omega, given);
      return { reported: captured.length, state: auth.told(omega, states.at(-1)) };
    }, account);

    assert.strictEqual(seen.reported, 1, 'and it still reaches monitoring');
    assert.deepStrictEqual(seen.state, {
      isUser: true, held: true, denied: true, stale: false, authenticated: true, uid: account.uid, email: account.email, plan: 'basic', active: false,
    }, 'the identity still lands, so nothing downstream null-checks');
  });

  test('Auth Module, pending vs denied account reads > should land the sign-in alone, stale and not denied, where there is no connection from the start and nothing was saved, which is no error', async () => {
    const account = await firebase.account({ doc: planDoc('premium') });
    const { call } = await firebase.page({ modules, routes: { [LISTEN]: { abort: true } } });
    const seen = await call(async ({ omega, auth }, given) => {
      const captured = auth.callsOf(omega.sentry, 'captureException');
      await auth.signIn(omega, given);
      return { reported: captured.length, state: auth.told(omega, omega.auth.state) };
    }, account);

    assert.strictEqual(seen.reported, 0);
    assert.deepStrictEqual([seen.state.uid, seen.state.plan, seen.state.denied, seen.state.stale], [account.uid, 'basic', false, true], 'a transient failure is not a denial, and its plan is no answer');
  });

  // The browser keeps what the next page shows first, and what it falls back on when it cannot read. Every write of
  // the page is looked at, since a secret that stood there for a moment alone was there to be read.
  test('Auth Module: the saved copy > should never hold an API key, a token of a connected service or a token of the sign-in, from the sign-in to a change of the record', async () => {
    const SECRETS = ['key-of-the-case', 'access-of-the-case', 'refresh-of-the-case'];
    const [privateKey, access_token, refresh_token] = SECRETS;
    const record = settledDoc({
      ...planDoc('pro'),
      api: { clientId: 'client-1', privateKey },
      connections: { twitch: { 77: { token: { access_token, refresh_token }, identity: { id: '77', name: 'Ada on Twitch' } } } },
    });
    const account = await firebase.account({ doc: record, ...ADA });
    const { call } = await firebase.page({ modules });
    await call(async ({ omega, auth }, given) => {
      window.writes = auth.callsOf(Storage.prototype, 'setItem');
      await auth.signIn(omega, given);
    }, account);
    await firebase.seed(`users/${account.uid}`, { ...record, ...planDoc('max') });

    const seen = await call(async ({ omega, auth }, secrets) => {
      await auth.until(() => omega.auth.user.plan === 'max');
      const { user } = omega.auth;
      const ofSignIn = [omega.firebaseAuth.currentUser.refreshToken, await omega.auth.getIdToken()];
      const own = window.writes.filter(([key]) => key === '_manager').map(([, text]) => text);
      const isIn = (texts) => (secret) => texts.some((text) => text.includes(secret));
      return {
        read: [user.api.privateKey, user.connections.twitch[77].token.access_token, ofSignIn.every(Boolean)],
        plans: [...new Set(own.map((text) => JSON.parse(text).auth?.user.subscription?.product.id).filter(Boolean))],
        leaked: [...secrets.filter(isIn(window.writes.map(([, text]) => text))), ...ofSignIn.filter(isIn(own))],
      };
    }, SECRETS);

    assert.deepStrictEqual(seen.read, [privateKey, access_token, true], 'the premise: the page has each of them');
    assert.deepStrictEqual(seen.plans, ['pro', 'max'], 'and has the browser keep the account at each read');
    assert.deepStrictEqual(seen.leaked, []);
  });

  test('Auth Module: the saved copy > should name a person before their record has been read', async () => {
    const account = await firebase.account(ADA);
    const { call } = await firebase.page({ modules });
    const seen = await call(async ({ omega, auth }, { email, password }) => {
      const reads = auth.holdReads(omega);
      await omega.auth.signInWithEmailAndPassword(email, password);
      await auth.until(() => reads.count() === 1);
      return { landed: omega.auth.user.authenticated, saved: auth.saved() };
    }, account);

    assert.deepStrictEqual(seen, { landed: false, saved: copyOf(account) });
  });

  test('Auth Module: the saved copy > should show the second person on the next page when the first was left before their record was read', async () => {
    const first = await firebase.account(ADA);
    const second = await firebase.account({ displayName: 'Grace Hopper', photoUrl: 'https://img.brand.test/grace.png' });
    const { call, page } = await firebase.page({
      modules,
      html: `<script>(${paintIdentity})(window);</script><i data-omega-bind="@text auth.user.profile.displayName">User</i><i data-omega-bind="@text auth.user.email">email@example.com</i>`,
    });
    await call(async ({ omega, auth }, one, { email, password }) => {
      await auth.signIn(omega, one);
      const reads = auth.holdReads(omega);
      await omega.auth.signInWithEmailAndPassword(email, password);
      await auth.until(() => reads.count() === 1);
    }, first, second);

    // The next page has its early script alone: the case loads no client on it
    await page.reload();
    assert.deepStrictEqual(await page.$$eval('i', ($parts) => $parts.map(({ textContent }) => textContent)), ['Grace Hopper', second.email]);
  });

  test('Auth Module: the saved copy > should take the email of the record once it lands', async () => {
    const account = await firebase.account({ doc: { auth: { email: 'record@brand.test' } } });
    const { call } = await firebase.page({ modules });
    const seen = await call(async ({ omega, auth }, { email, password }) => {
      await omega.auth.signInWithEmailAndPassword(email, password);
      await auth.until(() => omega.auth.user.authenticated);
      return auth.saved().user.email;
    }, account);

    assert.strictEqual(seen, 'record@brand.test');
  });
});
