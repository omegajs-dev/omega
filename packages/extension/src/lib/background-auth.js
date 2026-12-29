// Background's auth: the service worker's OWN Firebase app and session, the
// source of truth every page context syncs with. The page contexts reach it
// only through the messenger (lib/messaging.js), the one lane between contexts:
//   omega:syncAuth  a page asks on load, and tells at each change of its account, pushing its
//                   identity + account document
//   omega:signIn    a page's sign-in button; background opens the website
//   omega:signOut   a page signed out; background signs out and broadcasts it
// and background broadcasts `omega:signInWaiting`, `omega:signInWithToken` and `omega:signOut`.

// Firebase (static imports - a service worker cannot fetch code at runtime under MV3, so dynamic import() is not an option)
import { initializeApp, getApp } from 'firebase/app';
import { getAuth, signInWithCustomToken, signOut, onAuthStateChanged, connectAuthEmulator } from 'firebase/auth';
import { AccountHolder, SAVED_KEY, sessionUser } from '@omega.js/account';
import { pageOf } from '@omega.js/client/modules/page-of.js';
import { createSignIn } from '@omega.js/client/modules/sign-in.js';
import { getAuthEmulatorUrl } from '../utils/url-helpers.js';
import { createLogger } from './logger-lite.js';
import Messaging from './messaging.js';
import * as workerStore from './worker-store.js';

// The worker's Firebase app, by name: it never shares the [DEFAULT] app slot
const APP_NAME = 'omega-auth';

// A tab that is already gone, the one expected tabs failure, in the words of Chrome and
// of Firefox
const TAB_GONE = /No tab with id|Invalid tab ID/;

// Where the worker's store keeps the tab a sign-in was started from, `{ url, tabId }`,
// beside the address that sign-in opened
const SOURCE_TAB = 'signInTab';

/**
 * Background's auth, held as on every target (`user`, `state`, `settled`, `getUser()` and
 * `listen()` are AccountHolder's). `user` is always a `User`: the account of this worker's own session,
 * read when it is restored on boot or signed in by the website token, then the account
 * document a page context pushes for that uid, and signed out the moment that session ends.
 * One that cannot be read is the last one known, from the worker's own store.
 */
class BackgroundAuth extends AccountHolder {
  /**
   * @param {object} omega - background's Omega instance (its config, extension, messenger, env and api helpers).
   */
  constructor(omega) {
    super({ logger: createLogger('auth') });

    this.omega = omega;

    // The named Firebase app and its auth, built on first use
    this._app = null;
    this._firebaseAuth = null;

    // The saved copy of the person, from the store since the restore (_readSaved)
    this._saved = null;

    // The one sign-in every target runs on. No address of the extension's own: the answer
    // stays in the one of the website's /token, whose tab is watched (handleTokenPage).
    this._signIn = createSignIn({
      site: () => this.omega.getWebsiteUrl(),
      open: (url) => this.openTab(url),
      store: workerStore,
      signIn: (token) => this.signInWithCustomToken(token),
      waits: (waiting) => this.omega.messenger.send({
        destination: Messaging.BROADCAST,
        command: 'omega:signInWaiting',
        payload: { waiting },
      }),
      logger: createLogger('sign-in'),
    });
  }

  /**
   * Wire the auth lane: the page contexts' messages, the route of the website's
   * sign-in page, and the persisted session, restored before the worker answers
   * any message.
   * @returns {Promise<void>} settles once the session is restored, at once without Firebase.
   */
  initialize() {
    // Contexts ask background for auth state on load, start a sign-in, and report their sign-outs
    this.omega.messenger.onMessage((message, _sender, sendResponse) => {
      if (message.command === 'omega:syncAuth') {
        this.handleSyncAuth(message.payload).then(sendResponse);
        return true; // Keep channel open for async response
      }

      if (message.command === 'omega:signIn') {
        this.handleSignIn().then(sendResponse);
        return true; // Keep channel open for async response
      }

      if (message.command === 'omega:signOut') {
        this.handleSignOut().then(sendResponse);
        return true; // Keep channel open for async response
      }
    });

    // Without Firebase there is no session to restore, and none to sign in
    if (!this.getFirebaseConfig()) {
      this.logger.log('Skipped Firebase: cloud.config has no apiKey');
      this._keepOnly(null);
      return Promise.resolve();
    }

    // The website's sign-in page, and a translated copy of it (/es/token)
    this.omega.deepLink.builtin('token', (ctx) => this.handleTokenPage(ctx));
    this.omega.deepLink.builtin(':language/token', (ctx) => this.handleTokenPage(ctx));

    // A woken worker's first message waits for the restore, so every handler
    // (a content script's request included) reads the restored account
    const restored = this.restoreSession();
    this.omega.messenger.holdUntil(restored);
    return restored;
  }

  /**
   * Who this worker's session is of, once Firebase has restored it.
   * @param {string|null} [uid] - whom it is asked for, as a page's message names its person: with
   *   somebody else signed in it rejects with the code `person-changed`. None compares nobody.
   * @returns {Promise<object|null>} the Firebase user, or null: nobody, or no Firebase.
   */
  sessionUser(uid) {
    return sessionUser(this._firebaseAuth, uid);
  }

  /**
   * Start a sign-in: the website opens in a new tab, and the extension signs in once
   * the answer is in that tab's address, however long after within the hour.
   * @returns {Promise<string>} the address it opened; rejects when it could open none.
   */
  async signIn() {
    return this._signIn.start();
  }

  /**
   * Finish the sign-in this extension started with the address that came in. The
   * `token` route calls it; a brand's own handler can too.
   * @param {string} url - the whole address, `ctx.url` of the route.
   * @returns {Promise<boolean>} whether it signed somebody in; never rejects.
   */
  async finishSignIn(url) {
    return this._signIn.finish(url);
  }

  /**
   * Sign this worker in with a custom token, land its account, and hand the same token
   * to every open context.
   * @param {string} token - the Firebase custom token.
   * @returns {Promise<object>} the Firebase user; rejects with the Firebase error when the sign-in fails.
   */
  async signInWithCustomToken(token) {
    const auth = this.getFirebaseAuth();

    if (!auth) {
      throw new Error('Firebase Auth is not initialized');
    }

    const { user } = await this._signInSession(() => signInWithCustomToken(auth, token));

    // Background is the source of truth: its own sign-in lands its account,
    // with no page context open to push one. Messages wait for it, as at
    // boot; the auth tab's close does not.
    this.omega.messenger.holdUntil(this.landAccount(user));

    // Broadcast token to all open extension contexts so they can sign in immediately
    // Token is NOT stored - it expires in 1 hour and is only needed for initial sign-in
    this.broadcastAuthToken(token);

    return user;
  }

  /**
   * Sign this worker's Firebase session out, one it is still restoring included, and
   * broadcast the sign-out to every open context. The state change that follows drops the
   * account (see handleAuthStateChange). With nobody signed in, as when a page that lags
   * behind reports its sign-out, there is no session to end.
   * @returns {Promise<void>} rejects with the Firebase error when the sign-out fails.
   */
  async signOut() {
    await this._signOutSession(this._firebaseAuth, { forget: () => this._signIn.cancel(), signOut });
    await this.broadcastSignOut();
  }

  /**
   * A fresh Firebase ID token for this worker's session, for background code
   * calling authenticated backend routes (`Authorization: Bearer <token>`);
   * `omega.request()` attaches it on its own.
   * @param {boolean} [force] - refresh the token even when the cached one is still valid.
   * @param {string|null} [uid] - whom it is for: rejects as sessionUser() does.
   * @returns {Promise<string|null>} the token, or null when signed out or Firebase is absent.
   */
  async getIdToken(force, uid) {
    const user = await this.sessionUser(uid);
    return user ? user.getIdToken(force) : null;
  }

  // Handle a page context's auth sync request: what it must do to hold background's
  // session, and whether a sign-in waits, so a page that opens later says so too.
  // Resolves the response the page reads; never rejects.
  async handleSyncAuth(payload) {
    return { ...await this.compareSession(payload), signInWaiting: await this._signIn.waiting() };
  }

  // A fresh token only when the page's UID differs from background's. In sync, the
  // pushed account document IS this session's, so background lands the same `User`
  // the page holds, and tells its listeners when that is a change.
  async compareSession(payload = {}) {
    try {
      const contextUid = payload.uid || null; // UID from asking context (or null)

      // Get or initialize Firebase auth
      const auth = this.getFirebaseAuth();

      // Without Firebase nobody is signed in anywhere
      if (!auth) {
        return { needsSync: false };
      }

      const bgUser = auth.currentUser;
      const bgUid = bgUser?.uid || null;

      this.logger.log('syncAuth: Comparing UIDs - context:', contextUid, 'background:', bgUid);

      // Already in sync (both null, or same UID)
      if (contextUid === bgUid) {
        // A page that could not read its account sends its uid alone
        if (contextUid && payload.document) {
          const { document, denied, ...identity } = payload;
          this.begin(identity)(denied ? { denied } : { document });
        }

        this.logger.log('syncAuth: Already in sync');
        return { needsSync: false };
      }

      // Context is signed in but background is not → context should sign out
      if (!bgUser && contextUid) {
        this.logger.log('syncAuth: Background signed out, telling context to sign out');
        return { needsSync: true, signOut: true };
      }

      // Background is signed in, context is not (or different user) → provide token
      this.logger.log(`syncAuth: Fetching fresh custom token for context... uid=${bgUid}`);

      // omega.request() sends this worker's Bearer token, and the uid defaults
      // server-side to the authenticated caller. getApiUrl() throws when
      // brand.url is missing: a misconfigured brand never calls a foreign host.
      const data = await this.omega.request('/omega/user/token', { method: 'POST', body: {} });

      // Check for token in response ({ token } at the top level)
      if (!data.token) {
        throw new Error('No token in server response');
      }

      this.logger.log('syncAuth: Got fresh custom token, sending to context');

      // Send user info and fresh custom token
      return {
        needsSync: true,
        customToken: data.token,
        user: this._identity(bgUser),
      };

    } catch (error) {
      this.logger.error('syncAuth error:', error.message);
      return { needsSync: false, error: error.message };
    }
  }

  // Handle a page's sign-in button. Background opens the tab, since a popup closes the
  // moment a tab opens. Resolves the response the page reads; never rejects.
  async handleSignIn() {
    try {
      return { url: await this.signIn() };
    } catch (error) {
      this.logger.error('handleSignIn error:', error.message);
      return { error: error.message };
    }
  }

  // Handle sign-out request from a context: background signs out, and every other
  // context with it
  async handleSignOut() {
    try {
      this.logger.log('handleSignOut: Signing out background Firebase...');

      await this.signOut();

      this.logger.log('handleSignOut: Complete');
      return { success: true };
    } catch (error) {
      this.logger.error('handleSignOut error:', error.message);
      return { success: false, error: error.message };
    }
  }

  // Broadcast sign-out to all open extension contexts
  async broadcastSignOut() {
    this.logger.log('Broadcasting sign-out...');

    await this.omega.messenger.send({ destination: Messaging.BROADCAST, command: 'omega:signOut' });

    this.logger.log('Sign-out broadcast complete');
  }

  // Open the website in a new tab, and remember the one the person was on for the way
  // back: in the store, since the worker can be stopped while they sign in. Pressed again
  // while the sign-in waits, the address is the same, and the tab saved first stays: the
  // person may press it on the very page the first press opened.
  async openTab(url) {
    const { tabs } = this.omega.extension;
    const saved = await workerStore.get(SOURCE_TAB);

    if (saved?.url !== url) {
      const [source] = await tabs.query({ active: true, currentWindow: true });
      await workerStore.set(SOURCE_TAB, { url, tabId: source?.id });
    }

    // The browser leaves the address out of a tab an extension may not see, and that address is
    // where the answer comes: host permissions in place of `tabs` rarely name the local site
    const opened = await tabs.create({ url });

    if (!opened.url && !opened.pendingUrl) {
      this.logger.warn(`This sign-in cannot end: the browser hides the pages of ${new URL(url).origin} from this extension. Add "tabs" to "permissions" in src/manifest.json.`);
    }
  }

  // The `token` routes: the website's /token page keeps a sign-in's answer in its own
  // address. The page is there before the answer is, and that visit is no sign-in yet;
  // nor is any on a page of a folder, /blog/token.
  async handleTokenPage({ route, url, tab }) {
    if (pageOf(`/${route}`) !== '/token' || !await this.finishSignIn(url)) {
      return;
    }

    await this.closeAuthTab(tab?.id, (await workerStore.get(SOURCE_TAB))?.tabId);
  }

  /**
   * Restore the session Firebase persisted in this worker (IndexedDB), and
   * land its account (see landAccount), or the signed-out user when there is none.
   * @returns {Promise<void>} settles once `user` holds the restored account; rejects when
   *   Firebase does not start, the signed-out user landed.
   */
  async restoreSession() {
    let firebaseUser;

    try {
      this.getFirebaseAuth();
      await this.loadSaved();
      firebaseUser = await this.sessionUser();
    } catch (error) {
      this._keepOnly(null);
      throw error;
    }

    if (!firebaseUser) {
      this.logger.log('No persisted Firebase session found');
      this._keepOnly(null);
      return;
    }

    this.logger.log(`Firebase restored session from persistence: uid=${firebaseUser.uid}`);

    await this.landAccount(firebaseUser);
  }

  /**
   * Land the account of this worker's own signed-in session, restored or just
   * signed in: the stored document the API serves for it, resolved into a
   * `User`. A document that cannot be fetched is a failed read, as on every target.
   * @param {object} firebaseUser - the session's Firebase user.
   * @returns {Promise<void>} settles once `user` holds the account, or once a newer session owns it.
   */
  landAccount(firebaseUser) {
    return this._fetchAndLand(firebaseUser, {
      request: (url, options) => this.omega.request(url, options),
      currentUser: () => this._firebaseAuth.currentUser,
    });
  }

  // Bring the saved copy of the person in from the store, before anybody lands: the store
  // answers later, and a landing does not wait. One that cannot be read is none.
  async loadSaved() {
    try {
      this._saved = await workerStore.get(SAVED_KEY) ?? null;
    } catch (error) {
      this.logger.error('The saved copy of the account could not be read:', error.message);
    }
  }

  _readSaved() {
    return this._saved;
  }

  // In place at once, and on the disk a moment later
  _writeSaved(saved) {
    this._saved = saved;
    workerStore.set(SAVED_KEY, saved).catch((error) => {
      this.logger.error('The copy of the account could not be saved:', error.message);
    });
  }

  // Firebase's config, or null when it carries no apiKey, @omega.js/client's rule: a new
  // extension's config ships an all-empty blob, and a brand with no cloud has no sign-in.
  getFirebaseConfig() {
    const config = this.omega.config.cloud?.config;
    return config?.apiKey ? config : null;
  }

  // Get or initialize Firebase auth (reuse existing instance), null without Firebase
  getFirebaseAuth() {
    // Return existing instance if available
    if (this._firebaseAuth) {
      return this._firebaseAuth;
    }

    const firebaseConfig = this.getFirebaseConfig();
    if (!firebaseConfig) {
      return null;
    }

    // A development and a testing build talk to the LOCAL stack, never real auth, as the
    // pages' client, getApiUrl() and desktop's main process do
    const isLocal = this.omega.isDevelopment() || this.omega.isTesting();

    // The address, from the ports BAKED into the config, comes before Firebase makes
    // anything: its object restores the saved session by itself, and a build with no
    // emulator port throws here, with none that is aimed at the live project
    const emulator = isLocal ? getAuthEmulatorUrl(this.omega) : null;

    // Try to get existing app or create new one
    try {
      this._app = getApp(APP_NAME);
    } catch (e) {
      this._app = initializeApp(firebaseConfig, APP_NAME);
    }

    // Get auth and set up state listener (only once)
    const firebaseAuth = getAuth(this._app);

    if (emulator) {
      this.logger.log(`Local build: connecting auth to the emulator at ${emulator}`);
      connectAuthEmulator(firebaseAuth, emulator, { disableWarnings: true });
    }

    this._firebaseAuth = firebaseAuth;

    // Set up auth state change listener (background is source of truth)
    onAuthStateChanged(this._firebaseAuth, (user) => {
      this.handleAuthStateChange(user);
    });

    return this._firebaseAuth;
  }

  // Handle Firebase auth state changes (source of truth for all contexts). For somebody
  // signed in nothing lands here: landAccount reads their account.
  handleAuthStateChange(user) {
    this._keepOnly(user);
  }

  // Close the auth tab (a link handed out by hand has none), then reactivate the tab
  // sign-in started from, if any. The user may have closed either tab already, the one
  // expected failure, so neither step stops the other; any other failure is an error.
  async closeAuthTab(tabId, sourceTabId) {
    if (tabId) {
      try {
        await this.omega.extension.tabs.remove(tabId);
        this.logger.log('Auth tab closed');
      } catch (e) {
        this.logTabFailure('Could not close auth tab', tabId, e);
      }
    }

    if (sourceTabId) {
      try {
        await this.omega.extension.tabs.update(sourceTabId, { active: true });
        this.logger.log('Restored source tab:', sourceTabId);
      } catch (e) {
        this.logTabFailure('Could not restore source tab', sourceTabId, e);
      }
    }
  }

  // A gone tab is logged; any other tabs failure reaches logger.error.
  logTabFailure(what, tabId, error) {
    if (TAB_GONE.test(error.message)) this.logger.log(`${what} (already closed):`, tabId, error.message);
    else this.logger.error(`${what}:`, tabId, error);
  }

  // Broadcast auth token to all open extension contexts
  // Used during initial sign-in to immediately sync all open popups, pages, etc.
  async broadcastAuthToken(token) {
    this.logger.log('Broadcasting token...');

    await this.omega.messenger.send({ destination: Messaging.BROADCAST, command: 'omega:signInWithToken', payload: { token } });

    this.logger.log('Token broadcast complete');
  }
}

export default BackgroundAuth;
export { BackgroundAuth };
