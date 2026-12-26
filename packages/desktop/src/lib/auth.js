// Auth: main-process Firebase Auth, the source of truth every renderer syncs with. The
// flows and the IPC channels: docs/desktop/auth.md.
//
// The SESSION goes from main to the renderers. The ACCOUNT main reads itself, over the backend,
// when Firebase names a person. It follows no record in Firestore, so each renderer pushes
// every change of the one it follows, and main takes it only for its own session's uid.
//
// If Firebase fails to load, auth stays in no-op mode and logs the reason.

const { AccountHolder, SAVED_KEY, User, sessionUser } = require('@omega.js/account');
const { signInMethod } = require('@omega.js/client/modules/sign-in-method.js');
const { sitePage } = require('@omega.js/client/modules/site-page.js');
const LoggerLite = require('./logger-lite.js');
const authPersistence = require('./auth-persistence.js');
const { isForeign, refuseForeign, tellOwnPages } = require('./_own-page.js');
const { desktopSignIn, sendSiteWindows } = require('./_sign-in.js');
const { getAuthEmulatorUrl } = require('../utils/url-helpers.js');
const sanitizeURL = require('../utils/sanitize-url.js');

const logger = new LoggerLite('auth');

const FIREBASE_APP_NAME = 'omega-auth';

// AccountHolder's `user`, `state`, `settled` and `listen()`, as every target has them, and
// main's own part. `state` is null until main knows who is signed in and has their account.
const auth = Object.assign(new AccountHolder({ logger }), {
  _initialized:    false,
  _omega:          null,
  _firebase:       null,    // firebase/app
  _firebaseAuth:   null,    // auth instance
  _firebaseModule: null,    // firebase/auth namespace (signInWithCustomToken, signOut, ...)
  _signIn:         null,    // the sign-in through the website, lib/_sign-in.js
  _ipcRegistered:  false,

  async initialize(omega) {
    if (auth._initialized) {
      return;
    }

    auth._omega = omega;
    auth._signIn = desktopSignIn(omega);

    // Firebase boots only when the config carries an apiKey, @omega.js/client's rule:
    // the default config ships an all-empty blob, and a brand with no cloud is a no-op.
    if (!omega.config.cloud?.config?.apiKey) {
      logger.log('Skipped Firebase: cloud.config has no apiKey, auth running in no-op mode');
      auth._registerIpc();
      auth._keepOnly(null);
      auth._initialized = true;
      return;
    }

    // Try to load firebase. If it's not installed, run in no-op mode.
    const ok = await auth._tryLoadFirebase();
    if (!ok) {
      logger.warn('firebase not installed: auth running in no-op mode. `npm i firebase` to enable auth.');
    }

    auth._registerIpc();

    // With no Firebase nobody can be signed in, and main says so now
    if (!ok) {
      auth._keepOnly(null);
    } else {
      // Boot Firebase Auth. With a persistence strategy active (lib/auth-persistence.js,
      // default safeStorage), the session survives restarts: the restore lands async
      // via onAuthStateChanged shortly after boot.
      try {
        const strategy = await authPersistence.resolve(omega);
        auth._firebaseAuth = auth._getFirebaseAuth(strategy);
        // onAuthStateChanged is the source of truth listener.
        auth._firebaseModule.onAuthStateChanged(auth._firebaseAuth, (user) => {
          auth._handleAuthStateChange(user);
        });
        logger.log(`initialize: firebase loaded (persistence: ${strategy ? strategy.name : 'in-memory'})`);
      } catch (e) {
        logger.error('firebase init failed:', e.message);
        auth._keepOnly(null);
      }
    }

    auth._initialized = true;
  },

  // Load firebase. Returns true on success. It must stay BUNDLED (a literal require): a runtime
  // import resolves from the CONSUMER's main.bundle.js, which never reaches a symlinked
  // @omega.js/desktop's node_modules, and every dev app would silently run in no-op mode. The
  // interop guards handle both namespace shapes.
  async _tryLoadFirebase() {
    try {
      const appMod  = require('firebase/app');
      const authMod = require('firebase/auth');

      auth._firebase       = appMod.initializeApp ? appMod : (appMod.default || appMod);
      auth._firebaseModule = authMod.getAuth      ? authMod : (authMod.default || authMod);
      return true;
    } catch (e) {
      logger.warn('firebase load failed:', e.message);
      return false;
    }
  },

  _getFirebaseAuth(strategy) {
    if (auth._firebaseAuth) return auth._firebaseAuth;

    const firebaseConfig = auth._omega.config.cloud?.config;

    const { initializeApp, getApp } = auth._firebase;
    const { getAuth, initializeAuth, connectAuthEmulator } = auth._firebaseModule;

    // A development and a testing run talk to the LOCAL stack, never real auth, as the
    // windows' client, getApiUrl() and @omega.js/extension's background do. The address comes
    // before Firebase makes anything: its object restores the saved session by itself, and a
    // build with no emulator port throws here, with none that is aimed at the live project.
    const emulator = auth._omega.isDevelopment() || auth._omega.isTesting() ? getAuthEmulatorUrl(auth._omega) : null;

    let app;
    try { app = getApp(FIREBASE_APP_NAME); }
    catch (e) { app = initializeApp(firebaseConfig, FIREBASE_APP_NAME); }

    // With a storage strategy, boot auth on OUR persistence (session survives
    // restarts); without one, firebase's Node default (in-memory) applies.
    const firebaseAuth = strategy && initializeAuth
      ? initializeAuth(app, { persistence: [authPersistence.buildFirebasePersistence(strategy)] })
      : getAuth(app);

    if (emulator) {
      logger.log(`local run: connecting auth to the emulator at ${emulator}`);
      connectAuthEmulator(firebaseAuth, emulator, { disableWarnings: true });
    }

    auth._firebaseAuth = firebaseAuth;

    return firebaseAuth;
  },

  _registerIpc() {
    if (auth._ipcRegistered) return;
    const ipc = auth._omega.ipc;

    // Renderer asks main: "I'm at UID X (or null). Are we in sync?"
    ipc.handle('desktop:auth:sync-request', async ({ contextUid }, event) => {
      return auth._handleSyncRequest(contextUid, event);
    });

    // Renderer asks main to sign out (a window's `omega-signout` trigger, or
    // its `omega.signOut()`): main signs out and broadcasts to every window.
    ipc.handle('desktop:auth:sign-out', (_payload, event) => {
      refuseForeign(auth._omega, event, 'sign in or out');
      return auth.signOut();
    });

    // Renderer asks main for its account, in the shape a renderer pushes one:
    // the stored document of `user` plus the identity of main's own session
    // (never a token field), and what `state` says of it: a kept account needs
    // its `stale` to be read right (`new User(document, identity, { stale })`).
    ipc.handle('desktop:auth:get-user', (_payload, event) => auth._handleGetUser(event));

    // Renderer pushes the account its @omega.js/client follows in Firestore, at each
    // change of it: this is how main hears of a change after its own read.
    ipc.handle('desktop:auth:account-resolved', (payload, event) => auth._handleAccountResolved(payload, event));

    // A renderer's `omega-signin` trigger, or its `omega.signIn()`. The address it answers holds
    // the one-time value of the sign-in, which the store hides from every page.
    ipc.handle('desktop:auth:sign-in', (_payload, event) => {
      refuseForeign(auth._omega, event, 'sign in or out');
      return auth.signIn();
    });

    // A renderer's `omega-account` trigger: the brand site's /account page in the
    // user's browser, on the host getWebsiteUrl() resolves (localhost in dev), the
    // tray's "Visit Website" resolution
    ipc.handle('desktop:auth:open-account', () => {
      const safe = sanitizeURL(sitePage(auth._omega.getWebsiteUrl(), '/account').href);
      if (safe) require('electron').shell.openExternal(safe);
    });

    auth._ipcRegistered = true;
  },

  // `event` is the asking page's, null when main asks itself
  async _handleGetUser(event) {
    if (isForeign(auth._omega, event)) {
      logger.warn('get-user: a page that is neither the app\'s nor the website\'s hears of nobody');
      return { uid: null, document: new User().toJSON(), identity: null, denied: false, stale: false };
    }

    // The account may still be on its way: at the start, and right after a sign-in
    await auth._landing?.promise;

    const identity = auth._identity(auth._firebaseAuth?.currentUser);
    const { user, denied, stale } = auth.state;
    return { uid: identity ? identity.uid : null, document: user.toJSON(), identity, denied, stale };
  },

  // UID-guarded: a push whose uid is not this session's (a stale push, or one from
  // before main signed in) lands nothing. Every window pushes each change, so the one
  // that main has already is nothing new, and main's listeners hear a change once.
  _handleAccountResolved({ uid, document, identity, denied } = {}, event) {
    if (isForeign(auth._omega, event)) {
      logger.warn('account-resolved: dropped the account of a page that is neither the app\'s nor the website\'s');
      return { accepted: false };
    }

    const mainUid = auth._firebaseAuth?.currentUser?.uid || null;
    if (!uid || uid !== mainUid) {
      return { accepted: false };
    }

    auth.begin(identity)(denied ? { denied } : { document });

    return { accepted: true };
  },

  _handleAuthStateChange(user) {
    logger.log(`auth state → ${user ? user.email : 'signed out'}`);

    const identity = auth._identity(user);

    // The account that is here belongs to ONE uid
    auth._keepOnly(identity);

    // Tell renderers about the change so they can update UI / re-push their account.
    tellOwnPages(auth._omega, 'desktop:auth:state-changed', identity);

    // Attribute Sentry events to the signed-in user (or clear on sign-out). When
    // sentry is disabled (no DSN, dev mode, etc.) setUser is a documented no-op.
    auth._omega.sentry.setUser(identity);

    if (identity) {
      auth._readAccount(identity);
    }
  },

  // Main's own read of the account, which nothing waits for but `settled`
  _readAccount(identity) {
    return auth._fetchAndLand(identity, {
      request: (url, options) => auth._omega.request(url, options),
      currentUser: () => auth._firebaseAuth?.currentUser,
    });
  },

  // The record may hold a new date by now, so main asks for it. With no answer the account
  // is a kept one, whose plan is over.
  _onRenewalDate() {
    // One that was a kept one already is no news, but its end is
    return auth._readAgain(() => auth._readAccount(auth._read.identity), () => auth.state.stale);
  },

  // The renderers hear of each account main lands, but for a kept one: each has its own
  _beforeListeners(isNews) {
    if (!isNews || !auth.user.authenticated) {
      return;
    }

    logger.log(`account resolved: plan=${auth.user.plan} active=${auth.user.active} stale=${auth.state.stale}`);

    if (!auth.state.stale) {
      tellOwnPages(auth._omega, 'desktop:auth:plan-changed', { document: auth.user.toJSON() });
    }
  },

  _readSaved() {
    return auth._omega.storage.get(SAVED_KEY, null);
  },

  // A disk that is full must not hold up the account
  _writeSaved(saved) {
    try {
      auth._omega.storage.set(SAVED_KEY, saved);
    } catch (e) {
      logger.error('the copy of the account could not be saved:', e.message);
    }
  },

  // A renderer reports its uid; main answers whether (and how) it must sync to main's
  // user, and whether a sign-in waits, so a window that opens later says so too.
  async _handleSyncRequest(contextUid, event) {
    return { ...await auth._compareSession(contextUid, event), signInWaiting: await auth._signIn.waiting() };
  },

  // `event` is the asking page's, null when main asks itself
  async _compareSession(contextUid, event) {
    if (!auth._firebaseAuth) {
      return { needsSync: false, reason: 'firebase-not-loaded' };
    }

    // Main restores its own session a moment after the start, and compares no earlier: a
    // signed-in window that asks before that would be told to sign out
    const bgUser = await auth.sessionUser();
    const bgUid = bgUser?.uid || null;

    // Already in sync.
    if (contextUid === bgUid) {
      return { needsSync: false };
    }

    // Renderer signed in but main signed out → tell renderer to sign out.
    if (!bgUser && contextUid) {
      return { needsSync: true, signOut: true };
    }

    if (isForeign(auth._omega, event)) {
      logger.warn('sync-request: refused a token to a page that is neither the app\'s nor the website\'s');
      return { needsSync: false, reason: 'foreign-page' };
    }

    // Main signed in, renderer not (or different user) → fetch a fresh custom token + send.
    try {
      const token = await auth._fetchCustomToken();
      return {
        needsSync: true,
        customToken: token,
        user: auth._identity(bgUser),
      };
    } catch (e) {
      logger.error('sync-request: failed to fetch custom token:', e.message);
      return { needsSync: false, error: e.message };
    }
  },

  async _handleSignOut() {
    try {
      const user = await auth._signOutSession(auth._firebaseAuth, {
        forget: () => auth._signIn.cancel(),
        signOut: (firebaseAuth) => auth._firebaseModule.signOut(firebaseAuth),
      });

      auth._omega.ipc.broadcast('desktop:auth:sign-out', {});

      if (user) {
        sendSiteWindows(auth._omega, { authSignout: 'true' });
      }

      return { success: true };
    } catch (e) {
      logger.error('sign-out failed:', e.message);
      throw e;
    }
  },

  // Public API ──────────────────────────────────────────────────────────────────

  /**
   * Who main's session is of, once Firebase has restored it.
   * @returns {Promise<object|null>} the Firebase user, or null: nobody, or no Firebase.
   */
  sessionUser() {
    return sessionUser(auth._firebaseAuth);
  },

  /**
   * Start a sign-in: the website opens in the person's browser, and the app signs in
   * once the answer comes back, however long after within the hour.
   * @returns {Promise<string>} the address it opened; rejects when it could open none.
   */
  async signIn() {
    return auth._signIn.start();
  },

  /**
   * Finish the sign-in this app started with the address that came in, and bring the
   * main window up. The `auth/token` route calls it; a brand's own handler can too.
   * @param {string} url - the whole address, `ctx.url` of the route.
   * @returns {Promise<boolean>} whether it signed somebody in; never rejects.
   */
  async finishSignIn(url) {
    const signedIn = await auth._signIn.finish(url);

    if (signedIn) {
      auth._omega.windows.surfaceMain('sign-in');
    }

    return signedIn;
  },

  /**
   * Sign in with a custom token and hand the same token to every renderer.
   * @param {string} token - the Firebase custom token.
   * @returns {Promise<object>} the Firebase user; rejects with the Firebase error when the sign-in fails.
   */
  async signInWithCustomToken(token) {
    if (!auth._firebaseAuth) {
      throw new Error('Firebase Auth is not initialized');
    }

    const { user } = await auth._signInSession(() => auth._firebaseModule.signInWithCustomToken(auth._firebaseAuth, token));
    logger.log(`signed in: ${user.email || user.uid}`);

    // Broadcast the token to renderers so they can sign in with the SAME token.
    // Tokens expire in 1 hour and aren't stored.
    tellOwnPages(auth._omega, 'desktop:auth:sign-in-with-token', { token });
    sendSiteWindows(auth._omega, { authCustomToken: token });

    return user;
  },

  /**
   * A fresh Firebase ID token for the signed-in session, for consumer main code
   * calling authenticated backend routes (`Authorization: Bearer <token>`).
   * @param {boolean} [force] - refresh the token even when the cached one is still valid.
   * @returns {Promise<string|null>} the token, or null when signed out or Firebase is absent.
   */
  async getIdToken(force) {
    const u = await auth.sessionUser();
    return u ? u.getIdToken(force) : null;
  },

  /**
   * Sign main out and broadcast the sign-out to every renderer.
   * @returns {Promise<{ success: true }>} rejects with the Firebase error when the sign-out fails.
   */
  async signOut() {
    return auth._handleSignOut();
  },

  // ─── Internals ────────────────────────────────────────────────────────────

  // How the person signed in signs in, for the `login` event
  _signInMethod() {
    return signInMethod(auth._firebaseAuth?.currentUser);
  },

  // Fetch a fresh custom token for the currently-signed-in user through the
  // instance's `omega.request()`: POST <apiUrl>/omega/user/token, with this
  // session's Bearer token. The route defaults uid to the authenticated caller
  // and responds { token } at the top level.
  async _fetchCustomToken() {
    const data = await auth._omega.request('/omega/user/token', { method: 'POST', body: {} });

    const token = data?.token;
    if (!token) {
      throw new Error('@omega.js/backend response missing token.');
    }
    return token;
  },

  // Tear-down used by tests: signs out and drops the account and the listeners,
  // but keeps registered IPC handlers (they're idempotent via `ipc.handle`
  // duplicate-detection).
  async _resetForTests() {
    try {
      if (auth._firebaseAuth?.currentUser && auth._firebaseModule?.signOut) {
        await auth._firebaseModule.signOut(auth._firebaseAuth);
      }
    } catch (e) { /* ignore */ }
    clearTimeout(auth._renewalTimer);
    Object.assign(auth, new AccountHolder({ logger }));
  },
});

module.exports = auth;
