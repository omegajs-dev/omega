const { describe, test, before, after, expect } = require('@omega.js/devkit/test');
require('./setup.js');
const assert = require('node:assert');
const { registerHooks } = require('node:module');
const { User } = require('@omega.js/account');
const { getOmega, TEST_CONFIG, createOmega, clearStorage, disposeOmega } = require('./helpers.js');

const beforeEachHook = clearStorage;

// The Auth module under a minimal Omega stand-in: enough of the surface a state
// build touches, plus a record of every bindings/storage write so what an emission
// delivered (or dropped) is provable.
let Auth;

function createHarness() {
  const bindingsUpdates = [];
  const storageWrites = [];
  const omega = {
    config: {},
    // The saved session is restored already unless a case holds authStateReady() open
    firebaseAuth: { currentUser: null, authStateReady: async () => {} },
    // Firebase is configured (the app exists), and Firestore loads through the loader
    firebaseApp: {},
    loadFirebaseFirestore: async () => ({}),
    _resolveFirebaseConfig: () => ({ apiKey: 'test-api-key' }),
    bindings: { update: (payload) => bindingsUpdates.push(payload) },
    storage: { set: (key, value) => storageWrites.push([key, value]), get: () => ({}) },
  };

  const auth = new Auth(omega);
  const states = [];

  return { auth, omega, states, bindingsUpdates, storageWrites };
}

// Flush the microtask queue so every already-resolved await inside a state build lands
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('auth', () => {
  before(async () => {
    await (createOmega)();
    await (async () => {
      Auth = (await import('../src/modules/auth.js')).default;
    })();
  });
  after(() => disposeOmega());

  {
    let beforeHookRun;
    const beforeHook = () => (beforeHookRun ||= Promise.resolve().then(() => (async () => {
      await getOmega().initialize(TEST_CONFIG);
    })()));

    test('Auth Module > should expose expected methods', async () => {
      await beforeHook();
      await beforeEachHook();
      const auth = getOmega().auth;
      expect(typeof auth.listen === 'function').toBeTruthy();
      expect(typeof auth.reload === 'function').toBeTruthy();
      expect(typeof auth.signInWithEmailAndPassword === 'function').toBeTruthy();
      expect(typeof auth.signOut === 'function').toBeTruthy();
    });

    test('Auth Module > should carry no retired readers: auth.user is the one account surface', async () => {
      await beforeHook();
      await beforeEachHook();
      const auth = getOmega().auth;
      expect(auth.getUser).toBe(undefined);
      expect(auth.isAuthenticated).toBe(undefined);
      expect(auth.resolveSubscription).toBe(undefined);
    });

    test('Auth Module > should hold a signed-out User before any listen', async () => {
      await beforeHook();
      await beforeEachHook();
      const user = getOmega().auth.user;
      expect(user instanceof User, 'auth.user is a User, never null').toBeTruthy();
      expect(user.authenticated).toBe(false);
      expect(user.plan).toBe('basic');
    });

    test('Auth Module > should call back { user, denied } with a signed-out User when Firebase is disabled', async () => {
      await beforeHook();
      await beforeEachHook();
      return new Promise((resolve, reject) => {
      getOmega().auth.listen((state) => {
        try {
          expect(Object.keys(state)).toStrictEqual(['user', 'denied']);
          expect(state.denied).toBe(false);
          expect(state.user instanceof User).toBeTruthy();
          expect(state.user.authenticated).toBe(false);
          expect(state.user.plan).toBe('basic');
          resolve();
        } catch (error) {
          reject(error);
        }
      });
    });
    });
  }

  // #945: `omega.auth.user` is a User built from the account document plus the
  // sign-in's identity, replaced before any callback runs, and the bindings read
  // it live under the one `auth.user` root.
  {
    const IDENTITY = {
      uid: 'user-1',
      email: 'user@test.com',
      displayName: 'Test User',
      photoURL: 'https://example.com/me.png',
      emailVerified: true,
      providerData: [],
    };

    const PRO_DOC = { subscription: { product: { id: 'pro' }, status: 'active' } };

    test('Auth Module: the User state (#945) > should deliver a User built from the account document and the identity, as auth.user', async () => {
      await beforeEachHook();
      const { auth, omega, states } = createHarness();

      auth._getAccountData = async () => PRO_DOC;
      auth.listen((state) => states.push(state));

      omega.firebaseAuth.currentUser = IDENTITY;
      auth._handleAuthStateChange(IDENTITY);
      await flush();

      expect(states.length).toBe(1);
      const { user, denied } = states[0];
      expect(user instanceof User).toBeTruthy();
      expect(denied).toBe(false);
      expect(user.plan).toBe('pro');
      expect(user.active).toBe(true);
      expect(user.uid).toBe('user-1');
      expect(user.profile.displayName).toBe('Test User');
      expect(user.profile.emailVerified).toBe(true);
      expect(auth.user, 'auth.user is the very instance the callback received').toBe(user);
    });

    test('Auth Module: the User state (#945) > should hand the bindings the live User under auth.user, getters working', async () => {
      await beforeEachHook();
      const { auth, omega, bindingsUpdates, storageWrites } = createHarness();

      auth._getAccountData = async () => PRO_DOC;
      auth.listen(() => {});

      omega.firebaseAuth.currentUser = IDENTITY;
      auth._handleAuthStateChange(IDENTITY);
      await flush();

      expect(bindingsUpdates.length).toBe(1);
      expect(Object.keys(bindingsUpdates[0].auth)).toStrictEqual(['user']);
      expect(bindingsUpdates[0].auth.user).toBe(auth.user);
      expect(bindingsUpdates[0].auth.user.plan).toBe('pro');
      expect(bindingsUpdates[0].auth.user.email).toBe('user@test.com');

      // Storage serializes the User to its stored document, so the persisted
      // identity sits under the document's `auth` branch (what sentry reads)
      const stored = JSON.parse(JSON.stringify(storageWrites[0][1]));
      expect(stored.user.auth.uid).toBe('user-1');
      expect(stored.user.auth.email).toBe('user@test.com');
      expect(stored.denied).toBe(false);
    });

    test('Auth Module: the User state (#945) > should carry a brand\'s own key of the stored document onto auth.user', async () => {
      await beforeEachHook();
      const { auth, omega, states } = createHarness();

      auth._getAccountData = async () => ({ ...PRO_DOC, notes: { created: 3 } });
      auth.listen((state) => states.push(state));

      omega.firebaseAuth.currentUser = IDENTITY;
      auth._handleAuthStateChange(IDENTITY);
      await flush();

      expect(states.length).toBe(1);
      expect(auth.user.notes).toStrictEqual({ created: 3 });
      expect(states[0].user.notes.created).toBe(3);
      expect(auth.user.plan, 'the framework keys still resolve beside it').toBe('pro');
    });

    test('Auth Module: the User state (#945) > should enrich a missing displayName and photoURL from the provider entries', async () => {
      await beforeEachHook();
      const { auth } = createHarness();

      const identity = auth._identity({
        uid: 'user-1',
        email: 'user@test.com',
        displayName: null,
        photoURL: null,
        providerData: [{ displayName: 'Provider Name', photoURL: 'https://example.com/p.png' }],
      });

      expect(identity).toStrictEqual({
        uid: 'user-1',
        email: 'user@test.com',
        displayName: 'Provider Name',
        photoURL: 'https://example.com/p.png',
        emailVerified: false,
      });
      expect(auth._identity(null)).toBe(null);
    });
  }

  // #196: a signed-in emission awaits the account fetch, a signed-out one fires
  // instantly — so a slow fetch could deliver a STALE signed-in state after a
  // newer signed-out one and make consumers redirect a signed-out page.
  {
    const USER = { uid: 'user-1', email: 'user@test.com', emailVerified: true, metadata: {}, providerData: [] };
    const PREMIUM_DOC = { subscription: { product: { id: 'premium' }, status: 'active' } };

    test('Auth Module — auth state emission ordering (#196) > should drop a stale signed-in emission superseded by a signed-out one', async () => {
      await beforeEachHook();
      const { auth, omega, states, bindingsUpdates, storageWrites } = createHarness();

      // Account fetch we control: the signed-in emission hangs on it
      let resolveAccountFetch;
      auth._getAccountData = () => new Promise((resolve) => { resolveAccountFetch = resolve; });

      auth.listen((state) => states.push(state));

      // Signed-in state change — starts the account fetch and blocks there
      omega.firebaseAuth.currentUser = USER;
      auth._handleAuthStateChange(USER);
      await flush();
      expect(states.length).toBe(0);

      // Signed-out state change — no fetch, so it delivers immediately
      omega.firebaseAuth.currentUser = null;
      auth._handleAuthStateChange(null);
      await flush();
      expect(states.length).toBe(1);
      expect(states[0].user.authenticated).toBe(false);

      // The stale fetch finally resolves — its emission must be dropped
      resolveAccountFetch(PREMIUM_DOC);
      await flush();

      expect(states.length).toBe(1);
      expect(states[states.length - 1].user.authenticated).toBe(false);
      expect(auth.user.authenticated, 'the dropped emission never replaced auth.user').toBe(false);
      expect(bindingsUpdates.length).toBe(1);
      expect(bindingsUpdates[0].auth.user.authenticated).toBe(false);
      expect(storageWrites.length).toBe(1);
      expect(storageWrites[0][1].user.authenticated).toBe(false);
    });

    test('Auth Module — auth state emission ordering (#196) > should still deliver a signed-in emission when no newer state supersedes it', async () => {
      await beforeEachHook();
      const { auth, omega, states } = createHarness();

      let resolveAccountFetch;
      auth._getAccountData = () => new Promise((resolve) => { resolveAccountFetch = resolve; });

      auth.listen((state) => states.push(state));

      omega.firebaseAuth.currentUser = USER;
      auth._handleAuthStateChange(USER);
      await flush();
      expect(states.length).toBe(0);

      resolveAccountFetch(PREMIUM_DOC);
      await flush();

      expect(states.length).toBe(1);
      expect(states[0].user.uid).toBe('user-1');
      expect(states[0].user.plan).toBe('premium');
    });

    test('Auth Module — auth state emission ordering (#196) > should settle a once listener with the NEWEST state when its first build is superseded', async () => {
      await beforeEachHook();
      const { auth, omega, states } = createHarness();

      let resolveAccountFetch;
      auth._getAccountData = () => new Promise((resolve) => { resolveAccountFetch = resolve; });

      // A once listener waiting on the first state, which blocks on the fetch
      auth.listen({ once: true }, (state) => states.push(state));

      omega.firebaseAuth.currentUser = USER;
      auth._handleAuthStateChange(USER);
      await flush();
      expect(states.length).toBe(0);

      // A signed-out change supersedes the build: it is the first state to land,
      // so it settles the once listener (checkout boot and the extension auth
      // helpers await exactly this)
      omega.firebaseAuth.currentUser = null;
      auth._handleAuthStateChange(null);
      await flush();

      resolveAccountFetch(PREMIUM_DOC);
      await flush();

      expect(states.length, 'the once listener must still fire, exactly once').toBe(1);
      expect(states[0].user.authenticated, 'and with the NEWEST state, not the stale one').toBe(false);
    });
  }

  // #945: ONE `User` per auth state change, built once before anything reads it,
  // and every consumer (persistent listeners, once listeners, `auth.user`, the
  // bindings) holds that same instance.
  {
    const USER = { uid: 'user-1', email: 'user@test.com', emailVerified: true, metadata: {}, providerData: [] };
    const PRO_DOC = { subscription: { product: { id: 'pro' }, status: 'active' } };

    test('Auth Module: one state build per change (#945) > should fetch the account once and hand every listener the same User', async () => {
      await beforeEachHook();
      const { auth, omega, bindingsUpdates, storageWrites } = createHarness();

      let fetches = 0;
      auth._getAccountData = async () => { fetches++; return PRO_DOC; };

      const first = [];
      const second = [];
      const once = [];
      auth.listen((state) => first.push(state));
      auth.listen((state) => second.push(state));
      auth.listen({ once: true }, (state) => once.push(state));

      omega.firebaseAuth.currentUser = USER;
      auth._handleAuthStateChange(USER);
      await flush();

      expect(fetches, 'one account fetch per auth state change, however many listen').toBe(1);
      expect(first.length).toBe(1);
      expect(second.length).toBe(1);
      expect(once.length).toBe(1);
      expect(first[0].user.plan).toBe('pro');
      expect(second[0].user, 'both persistent listeners hold the same User').toBe(first[0].user);
      expect(once[0].user, 'the once listener holds it too').toBe(first[0].user);
      expect(auth.user, 'and it is auth.user').toBe(first[0].user);
      expect(bindingsUpdates.length, 'the bindings update once').toBe(1);
      expect(bindingsUpdates[0].auth.user).toBe(auth.user);
      expect(storageWrites.length, 'the storage writes once').toBe(1);
    });

    test('Auth Module: one state build per change (#945) > should catch a late persistent listener up with the landed state, once and asynchronously', async () => {
      await beforeEachHook();
      const { auth, omega } = createHarness();

      let fetches = 0;
      auth._getAccountData = async () => { fetches++; return PRO_DOC; };

      omega.firebaseAuth.currentUser = USER;
      auth._handleAuthStateChange(USER);
      await flush();

      const late = [];
      auth.listen((state) => late.push(state));
      expect(late.length, 'the catch-up never runs inside listen()').toBe(0);

      await flush();

      expect(late.length, 'the late listener hears the landed state once').toBe(1);
      expect(late[0]).toBe(auth.state);
      expect(late[0].user).toBe(auth.user);
      expect(fetches, 'catching up builds nothing new').toBe(1);
    });

    test('Auth Module: one state build per change (#945) > should settle a once listener with the first landed state, and a later one with the newest', async () => {
      await beforeEachHook();
      const { auth, omega } = createHarness();

      auth._getAccountData = async () => PRO_DOC;

      // Registered before anything landed: settles on the first state
      const early = [];
      auth.listen({ once: true }, (state) => early.push(state));

      omega.firebaseAuth.currentUser = USER;
      auth._handleAuthStateChange(USER);
      await flush();

      expect(early.length).toBe(1);
      expect(early[0].user.uid).toBe('user-1');

      // A second state lands; a once listener registered after it gets that one
      omega.firebaseAuth.currentUser = null;
      auth._handleAuthStateChange(null);
      await flush();

      const later = [];
      auth.listen({ once: true }, (state) => later.push(state));
      await flush();

      expect(early.length, 'the early once listener never fires again').toBe(1);
      expect(later.length).toBe(1);
      expect(later[0], 'the newest landed state').toBe(auth.state);
      expect(later[0].user.authenticated).toBe(false);
    });
  }

  // #945: a page that wrote something the backend lands (a purchase, a cancel)
  // re-reads the account through `omega.auth.reload()`: the same build as an auth
  // state change, so the bindings, the storage and every listener move with it.
  {
    const USER = { uid: 'user-1', email: 'user@test.com', emailVerified: true, metadata: {}, providerData: [] };
    const PRO_DOC = { subscription: { product: { id: 'pro' }, status: 'active' } };

    test('Auth Module: reload() re-reads the account (#945) > should rebuild auth.user from a fresh fetch and deliver it to every persistent listener', async () => {
      await beforeEachHook();
      const { auth, omega, states, bindingsUpdates, storageWrites } = createHarness();

      auth._getAccountData = async () => ({});
      auth.listen((state) => states.push(state));

      omega.firebaseAuth.currentUser = USER;
      auth._handleAuthStateChange(USER);
      await flush();

      expect(states.length).toBe(1);
      expect(states[0].user.plan).toBe('basic');

      // The webhook landed the purchase
      auth._getAccountData = async () => PRO_DOC;
      const state = await auth.reload();

      expect(state.user.plan).toBe('pro');
      expect(state.denied).toBe(false);
      expect(state, 'reload resolves with the landed state').toBe(auth.state);
      expect(auth.user, 'auth.user is the rebuilt instance').toBe(state.user);
      expect(states.length, 'every persistent listener hears the reload once more').toBe(2);
      expect(states[1]).toBe(state);
      expect(bindingsUpdates.length).toBe(2);
      expect(bindingsUpdates[1].auth.user, 'the bindings read the rebuilt User').toBe(state.user);
      expect(storageWrites.length).toBe(2);
      expect(storageWrites[1][1], 'the storage holds the rebuilt state').toBe(state);
    });

    test('Auth Module: reload() re-reads the account (#945) > should land a signed-out User when no Firebase user is signed in', async () => {
      await beforeEachHook();
      const { auth, states } = createHarness();

      let fetches = 0;
      auth._getAccountData = async () => { fetches++; return PRO_DOC; };
      auth.listen((state) => states.push(state));

      const state = await auth.reload();

      expect(state.user instanceof User).toBeTruthy();
      expect(state.user.authenticated).toBe(false);
      expect(auth.user).toBe(state.user);
      expect(fetches, 'a signed-out reload fetches nothing').toBe(0);
      expect(states.length).toBe(1);
    });

    test('Auth Module: reload() re-reads the account (#945) > should resolve with the newer landed state when a state change supersedes it mid-fetch', async () => {
      await beforeEachHook();
      const { auth, omega, states } = createHarness();

      // Account fetch we control: the reload hangs on it
      let resolveAccountFetch;
      auth._getAccountData = () => new Promise((resolve) => { resolveAccountFetch = resolve; });
      auth.listen((state) => states.push(state));

      omega.firebaseAuth.currentUser = USER;
      const reloading = auth.reload();
      await flush();
      expect(states.length).toBe(0);

      // A sign-out lands while the reload is still fetching
      omega.firebaseAuth.currentUser = null;
      auth._handleAuthStateChange(null);
      await flush();

      resolveAccountFetch(PRO_DOC);
      const state = await reloading;

      expect(state.user.authenticated, 'the reload resolves with the newer state').toBe(false);
      expect(state).toBe(auth.state);
      expect(states.length, 'the stale reload is never delivered').toBe(1);
      expect(states[0]).toBe(state);
      expect(auth.user.authenticated, 'and it never replaced auth.user').toBe(false);
    });

    test('Auth Module: reload() re-reads the account (#945) > should follow a superseding build that is itself still fetching', async () => {
      await beforeEachHook();
      const { auth, omega, states } = createHarness();

      const fetches = [];
      auth._getAccountData = () => new Promise((resolve) => fetches.push(resolve));
      auth.listen((state) => states.push(state));

      omega.firebaseAuth.currentUser = USER;
      const reloading = auth.reload();
      await flush();

      // A newer signed-in change starts its own fetch before the reload's returns
      auth._handleAuthStateChange(USER);
      await flush();
      expect(fetches.length).toBe(2);

      let settled = false;
      reloading.then(() => { settled = true; });

      fetches[0]({});
      await flush();
      expect(settled, 'the superseded reload waits for the newer build').toBe(false);

      fetches[1](PRO_DOC);
      const state = await reloading;

      expect(state.user.plan, 'and resolves with what that build landed').toBe('pro');
      expect(states.length).toBe(1);
      expect(states[0]).toBe(state);
    });
  }

  // Right after a page load Firebase is still restoring the saved session, so
  // `currentUser` reads null until `authStateReady()` resolves; a reload() called
  // then must wait for the restored user, never land a signed-out state.
  {
    const USER = { uid: 'user-1', email: 'user@test.com', emailVerified: true, metadata: {}, providerData: [] };
    const PRO_DOC = { subscription: { product: { id: 'pro' }, status: 'active' } };

    test('Auth Module: reload() waits for the session restore > should land nothing until the restore settles, then resolve with the restored user', async () => {
      await beforeEachHook();
      const { auth, omega, states } = createHarness();

      let fetches = 0;
      auth._getAccountData = async () => { fetches++; return PRO_DOC; };
      auth.listen((state) => states.push(state));

      // The restore we control: still pending, no current user yet
      let finishRestore;
      omega.firebaseAuth.authStateReady = () => new Promise((resolve) => { finishRestore = resolve; });
      const before = auth.state;

      let settled = false;
      const reloading = auth.reload();
      reloading.then(() => { settled = true; });
      await flush();

      expect(settled, 'reload() waits on the restore').toBe(false);
      expect(states.length, 'no state lands while the restore is pending').toBe(0);
      expect(auth.state, 'auth.state is untouched').toBe(before);

      omega.firebaseAuth.currentUser = USER;
      finishRestore();
      const state = await reloading;

      expect(state.user.uid).toBe('user-1');
      expect(state.user.authenticated).toBe(true);
      expect(fetches, 'the restored user\'s account is fetched once').toBe(1);
    });

    test('Auth Module: reload() waits for the session restore > should resolve signed out and fetch nothing with no Firebase auth', async () => {
      await beforeEachHook();
      const { auth, omega } = createHarness();

      let fetches = 0;
      auth._getAccountData = async () => { fetches++; return PRO_DOC; };
      delete omega.firebaseAuth;

      const state = await auth.reload();

      expect(state.user instanceof User).toBeTruthy();
      expect(state.user.authenticated).toBe(false);
      expect(fetches).toBe(0);
    });

    test('Auth Module: reload() waits for the session restore > should resolve with the current user once the restore has already settled', async () => {
      await beforeEachHook();
      const { auth, omega } = createHarness();

      let fetches = 0;
      auth._getAccountData = async () => { fetches++; return PRO_DOC; };
      omega.firebaseAuth.currentUser = USER;

      const state = await auth.reload();

      expect(state.user.uid).toBe('user-1');
      expect(state.user.authenticated).toBe(true);
      expect(fetches).toBe(1);
    });
  }

  // #700: a doc that is not written yet is the NORMAL state for the seconds after
  // a signup, and a rules permission-denied on the account read is a real
  // failure. Consumers branch on the SIGNAL (`state.denied`), never on the
  // account being empty, since the web listener's deleted consent guard collapsed the
  // two and signed fresh signups out.
  {
    const USER = { uid: 'user-1', email: 'user@test.com', emailVerified: true, metadata: {}, providerData: [] };
    const PREMIUM_DOC = { subscription: { product: { id: 'premium' }, status: 'active' } };

    // `_getAccountData` imports firebase/firestore lazily, so the seam is the
    // module resolution itself: a synchronous hook swaps that ONE specifier for a
    // stub reading `globalThis.__omegaFirestore`. Scoped to this file — node's
    // runner gives each test file its own process, and nothing else here imports
    // firestore (the suite runs with firebase disabled).
    const FIRESTORE_STUB_URL = 'omega-test-stub:firebase-firestore';

    const stubFirestoreModule = () => registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === 'firebase/firestore') {
          return { url: FIRESTORE_STUB_URL, shortCircuit: true };
        }

        return nextResolve(specifier, context);
      },
      load(url, context, nextLoad) {
        if (url === FIRESTORE_STUB_URL) {
          return {
            format: 'module',
            shortCircuit: true,
            source: `export const doc = (...args) => globalThis.__omegaFirestore.doc(...args);
                   export const getDoc = (...args) => globalThis.__omegaFirestore.getDoc(...args);`,
          };
        }

        return nextLoad(url, context);
      },
    });

    /** Point the stubbed firestore at one outcome for the next read. */
    function firestoreReturns(getDoc) {
      globalThis.__omegaFirestore = {
        doc: (db, collection, uid) => ({ collection, uid }),
        getDoc,
      };
    }

    // Minimal Omega stand-in, same shape as the shared harness above plus the
    // sentry seam _getAccountData's catch reaches for. A const, never a function
    // declaration: sloppy code hoists a block's declaration out of the block, and
    // it would replace the shared harness for every case above.
    const createHarness = () => {
      const captured = [];
      const omega = {
        config: {},
        firebaseAuth: { currentUser: null },
        // Firebase is configured (the app exists), and Firestore loads through the loader
        firebaseApp: {},
        loadFirebaseFirestore: async () => ({}),
        _resolveFirebaseConfig: () => ({ apiKey: 'test-api-key' }),
        bindings: { update: () => {} },
        storage: { set: () => {}, get: () => ({}) },
        sentry: { captureException: (error) => captured.push(error) },
      };

      return { auth: new Auth(omega), omega, captured };
    };

    const denied = () => Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });

    let beforeHook2Run;
    const beforeHook2 = () => (beforeHook2Run ||= Promise.resolve().then(() => (() => {
      // Registered here, not at load: hooks route every later require through the
      // ESM loader, and the shared Omega import above pulls in CJS that will not
      // survive the trip.
      stubFirestoreModule();
    })()));

    test('Auth Module — pending vs denied account reads (#700) > should return an empty document when the doc is not written yet', async () => {
      await beforeHook2();
      await beforeEachHook();
      const { auth } = createHarness();

      firestoreReturns(async () => ({ exists: () => false }));

      const document = await auth._getAccountData('user-1');

      expect(document, 'a missing doc is pending, not a failure: the User resolves it to the empty shape').toStrictEqual({});
    });

    test('Auth Module — pending vs denied account reads (#700) > should return the raw stored document, leaving resolution to the User', async () => {
      await beforeHook2();
      await beforeEachHook();
      const { auth } = createHarness();

      firestoreReturns(async () => ({ exists: () => true, data: () => PREMIUM_DOC }));

      expect(await auth._getAccountData('user-1')).toBe(PREMIUM_DOC);
    });

    test('Auth Module — pending vs denied account reads (#700) > should rethrow a permission-denied read so the caller can tell it from pending', async () => {
      await beforeHook2();
      await beforeEachHook();
      const { auth, captured } = createHarness();

      firestoreReturns(async () => { throw denied(); });

      await assert.rejects(auth._getAccountData('user-1'), { code: 'permission-denied' });
      expect(captured.length, 'and it still reaches monitoring').toBe(1);
    });

    test('Auth Module — pending vs denied account reads (#700) > should deliver denied on a permission-denied read, with a signed-in User still built', async () => {
      await beforeHook2();
      await beforeEachHook();
      const { auth, omega } = createHarness();
      const states = [];

      firestoreReturns(async () => { throw denied(); });

      auth.listen((state) => states.push(state));

      omega.firebaseAuth.currentUser = USER;
      auth._handleAuthStateChange(USER);
      await flush();

      expect(states.length).toBe(1);
      expect(states[0].denied).toBe(true);
      expect(states[0].user instanceof User).toBeTruthy();
      expect(states[0].user.authenticated).toBe(true);
      expect(states[0].user.uid, 'the identity still lands, so nothing downstream null-checks').toBe('user-1');
      expect(states[0].user.plan).toBe('basic');
    });

    test('Auth Module — pending vs denied account reads (#700) > should degrade a non-permission failure to the empty account with denied false', async () => {
      await beforeHook2();
      await beforeEachHook();
      const { auth, omega, captured } = createHarness();
      const states = [];

      firestoreReturns(async () => { throw new Error('network request failed'); });

      auth.listen((state) => states.push(state));

      omega.firebaseAuth.currentUser = USER;
      auth._handleAuthStateChange(USER);
      await flush();

      expect(states.length).toBe(1);
      expect(states[0].denied, 'a transient failure is not a denial').toBe(false);
      expect(states[0].user.uid).toBe('user-1');
      expect(captured.length).toBe(1);
    });
  }
});
