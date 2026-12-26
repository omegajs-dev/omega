// The account is a `User` from @omega.js/account, the same class the backend
// builds, so a document resolved here is byte-identical to one resolved there.
// The browser never assigns `User.generators`: $uuid/$randomId/$apiKey fields
// resolve to null (real values always come from the backend-written doc).
import { AccountHolder, SAVED_KEY, User, sessionUser } from '@omega.js/account';
import { resolveFeatures } from '@omega.js/account/features';
import { Activity } from './activity.js';
import { createLogger } from './logger.js';

const logger = createLogger('auth');

// The token endpoint's answers that say a session is over, as the SDK names them:
// expired, revoked or its account deleted; disabled; a refresh token it does not
// know. The SDK makes a code of any other text it is sent, a server fault's
// included, so only these sign a user out.
const SESSION_OVER_CODES = new Set([
  'auth/user-token-expired',
  'auth/user-disabled',
  'auth/invalid-refresh-token',
]);

// What an app says while a sign-in it started waits for the person
const SIGN_IN_WAITS = 'You\'re not signed in yet. Finish on the website, or press Sign in again.';

/**
 * A page's auth: the Firebase session, and the account of it held as on every target
 * (`user`, `state`, `settled` and `listen()` are AccountHolder's). The account comes from
 * Firestore's listener on the person's record, so each change of it reaches the page by itself.
 */
class Auth extends AccountHolder {
  constructor(omega) {
    super({ logger });

    this.omega = omega;

    // The Firebase user the page's account belongs to, the uid whose record is followed
    // (null for nobody, and with no Firebase), and what lands a read of it
    this._firebaseUser = null;
    this._followedUid = null;
    this._landRead = null;

    // Ends the listener on the record, or null while none runs
    this._stopFollowing = null;

    // The one probe in flight, or null (see probeSession)
    this._sessionProbe = null;

    // Whether a sign-in waits, and the line that says so, or null (see setSignInWaiting)
    this._signInWaiting = false;
    this._$signInNotice = null;

    // What tells the backend about the person signed in, and hears whether they agreed
    this._activity = new Activity(omega);
  }

  /**
   * Who is signed in, once Firebase has restored the saved session.
   * @returns {Promise<object|null>} the Firebase user, or null: nobody, or no Firebase
   */
  sessionUser() {
    return sessionUser(this.omega.firebaseAuth);
  }

  // AccountHolder's listen(). With no Firebase no state ever lands, so the caller hears the
  // signed-out user at once. The same condition as initialize(): a config with a project id
  // alone resolves, for the addresses made from it, and boots no Firebase.
  listen(options, callback) {
    if (!this.omega._resolveFirebaseConfig()?.apiKey) {
      const tell = typeof options === 'function' ? options : callback;

      tell({ user: new User(), denied: false, stale: false, termsRequired: false });

      return () => {};
    }

    return super.listen(options, callback);
  }

  // Called by the Omega instance when Firebase auth state changes. Not awaited
  // by the caller, since the account read must never block Firebase's callback.
  _handleAuthStateChange(firebaseUser) {
    return this._start(firebaseUser);
  }

  /**
   * Read the account anew and tell every listener, changed or not: for a page's own "Try
   * again". The record is followed, so a page needs no call of it to stay current.
   * @returns {Promise<object>} the newest landed state
   */
  async reload() {
    const firebaseUser = await this.sessionUser();

    await this._readAgain(() => this._start(firebaseUser));

    return this.state;
  }

  // Begin the sign-in of this Firebase user, or a sign-out with null, in place of the one
  // before it. Resolves once the newest sign-in has landed, this one or one that overtook it.
  _start(firebaseUser) {
    const identity = this._identity(firebaseUser);

    this._stopFollowing?.();
    this._stopFollowing = null;

    this._firebaseUser = firebaseUser;
    this._followedUid = this.omega.firebaseApp && identity ? identity.uid : null;

    this._landRead = this.begin(identity);
    const landed = this._landing.promise;

    if (this._followedUid) {
      // A listener rather than a read: while one is open, Firestore answers a read from it
      this._stopFollowing = this._followAccount(this._followedUid, this._landRead);
    } else {
      this._landRead({ document: {} });
    }

    return landed;
  }

  /**
   * Land a person's record, and each change of it until it is stopped.
   * @param {string} uid
   * @param {Function} land - what `begin()` answered for this sign-in
   * @returns {Function} ends it
   */
  _followAccount(uid, land) {
    let isAnswered = false;

    // With the metadata, Firestore also tells when the connection goes and comes back
    return this.omega.firestore.doc(`users/${uid}`).onSnapshot((snapshot) => {
      const { fromCache } = snapshot.metadata;

      // A record that is here before the server's first answer came for another listener. It says
      // nothing of the connection, and the answer is on its way. While the account is stale there
      // is no connection to bring one
      if (fromCache && !isAnswered && snapshot.exists() && !this.state?.stale) {
        return;
      }

      isAnswered = true;

      if (fromCache) {
        logger.log('No connection: the account stays as it is until it is back');
        land({ failed: true });
        return;
      }

      // No record written yet is normal right after a sign-up: an empty one, which the User
      // resolves to the signed-in empty shape
      land({ document: snapshot.exists() ? snapshot.data() : {} });
    }, (error) => {
      // An error ends Firestore's listener for good. resume() starts it again.
      this._stopFollowing = null;

      // At a sign-out Firebase drops the person a moment before it tells anybody. A listener
      // that starts in between asks as nobody, and its refusal says nothing of this person
      if (this.omega.firebaseAuth.currentUser?.uid !== uid) {
        return;
      }

      logger.error('Get account data error:', error);
      this.omega.sentry.captureException(new Error('Failed to get account data', { cause: error }));

      land(error.code === 'permission-denied' ? { denied: true } : { failed: true });
    }, { includeMetadataChanges: true });
  }

  /**
   * The tab or the network came back: follow the account again when an error has ended that,
   * and ask whether the session still stands.
   * @returns {Promise<string>} the answer of probeSession()
   */
  resume() {
    if (this._followedUid && !this._stopFollowing) {
      this._stopFollowing = this._followAccount(this._followedUid, this._landRead);
    }

    return this.probeSession();
  }

  _landState(read) {
    super._landState(read);

    // Last, and awaited by nobody: the page has its state whatever the backend does
    this._activity.follow(this.state, this._firebaseUser);
  }

  // The page's own: the bindings, the sign-in line, and `termsRequired` in the state, the
  // backend's word that this person has not agreed
  _beforeListeners(isNews) {
    this.state.termsRequired = this._activity.requiresTerms(this.user);

    // Bindings read the live User, so `auth.user.plan` resolves through its getter
    this.omega.bindings.update({
      auth: { user: this.user, stale: this.state.stale },
      usage: this._resolveUsage(this.user),
    });

    if (isNews) {
      this._drawSignInNotice();
    }
  }

  // The browser's copy of the person. The next page also draws itself from it, before the
  // main script runs (identity-paint.js).
  _readSaved() {
    return this.omega.storage.get(SAVED_KEY);
  }

  _writeSaved(saved) {
    this.omega.storage.set(SAVED_KEY, saved);
  }

  /**
   * Tell the backend about the person signed in, their ticks with it (modules/activity.js).
   * Every page does so by itself; the terms page calls it with what was ticked there.
   * @param {object} [options] - { consent: { source, legal: { granted, text }, marketing: { granted, text } } }
   * @returns {Promise<{ agreed: boolean }>} rejects with the request's error
   */
  sendActivity(options) {
    return this._activity.send(options);
  }

  /**
   * Whether the person signed in has agreed to the terms: at once when their record says so,
   * else once the backend has answered this page's request.
   * @returns {Promise<boolean>} rejects with the request's error
   */
  settleTerms() {
    return this._activity.settleTerms();
  }

  /**
   * Take the word of the app that holds the session (desktop's main process, the
   * extension's background) on whether a sign-in it started still waits. While one does
   * and nobody is signed in, this page says so in one line that stays.
   * @param {boolean} value
   */
  setSignInWaiting(value) {
    this._signInWaiting = value;

    // The person can close the line, which ends nothing. The next start brings it back.
    if (!this._$signInNotice?.isConnected) {
      this._$signInNotice = null;
    }

    this._drawSignInNotice();
  }

  // Show the line, or take it away, by who is signed in now
  _drawSignInNotice() {
    // Until the first state lands nobody knows, and with no Firebase none ever does
    const isKnown = this.state || !this.omega._resolveFirebaseConfig()?.apiKey;

    if (!this._signInWaiting || !isKnown || this.user.authenticated) {
      this._$signInNotice?.remove();
      this._$signInNotice = null;
      return;
    }

    if (!this._$signInNotice) {
      this._$signInNotice = this.omega.utilities.showNotification(SIGN_IN_WAITS, { timeout: 0 });
    }
  }

  // The usage bindings, per counted feature:
  //   { monthly, daily, total, limit, left, day: { limit, used, left }, override }
  // The arithmetic is @omega.js/account's, which the backend's `consume` gate
  // also reads, so a bar can never draw a limit the gate would not enforce.
  _resolveUsage(user) {
    const accountUsage = user.usage || {};
    const productId    = user.plan;
    const products     = this.omega.config.payment?.products || [];
    const product      = products.find(p => p.id === productId) || {};
    const catalog      = this.omega.config.features || {};

    const usage = {};

    for (const resolved of resolveFeatures({ catalog, product, account: user })) {
      if (!resolved.counted) {
        continue;
      }

      usage[resolved.id] = {
        ...(accountUsage[resolved.id] || {}),
        limit: resolved.limit,
        left: resolved.left,
        override: resolved.override,
        day: resolved.day,
      };
    }

    // A counter the account carries that the catalog does not define still
    // rides the bindings — a page that reads it must not blank out mid-release
    for (const key of Object.keys(accountUsage)) {
      if (key !== 'overrides' && !usage[key]) {
        usage[key] = { ...accountUsage[key], limit: 0 };
      }
    }

    return usage;
  }

  /**
   * The ID token of the person signed in.
   * @param {boolean} [forceRefresh] - a fresh one even when the one at hand is still valid
   * @returns {Promise<string|null>} null when nobody is signed in; rejects with Firebase's
   *   error when it could make none
   */
  async getIdToken(forceRefresh = false) {
    const user = await this.sessionUser();

    if (!user) {
      return null;
    }

    try {
      const { getIdToken } = await import('firebase/auth');
      return await getIdToken(user, forceRefresh);
    } catch (error) {
      console.error('Get ID token error:', error);
      throw error;
    }
  }

  // Ask the Auth SERVER whether this session is still good: Firebase asks only at
  // page load and the hourly refresh, so a revoked account would stay signed in.
  // A FORCED token refresh, never a call to our backend. Resolves 'signed-out' |
  // 'alive' | 'gone' | 'unknown'; the verdict itself never rejects.
  probeSession() {
    // One probe in flight per instance: focus, online and a 401 arrive
    // together all the time, and they are all asking the same question.
    if (this._sessionProbe) {
      return this._sessionProbe;
    }

    this._sessionProbe = this._runSessionProbe().finally(() => {
      this._sessionProbe = null;
    });

    return this._sessionProbe;
  }

  async _runSessionProbe() {
    // The Firebase session itself, not `this.user`: the probe refreshes that
    // session's token, and it runs whether or not anything listens to auth
    if (!await this.sessionUser()) {
      return 'signed-out';
    }

    try {
      await this.getIdToken(true);
      return 'alive';
    } catch (error) {
      const code = error.code || '';

      // A verdict on the session: sign out, since the onAuthStateChanged
      // emission is what drives every surface's policy listener.
      if (SESSION_OVER_CODES.has(code)) {
        logger.warn(`Session is gone (${code}); signing out`);
        await this.signOut();
        return 'gone';
      }

      // A bad connection, a throttle and a failing Auth server never sign
      // anyone out, and neither does the "Backend starting" window: keep the
      // user and say nothing louder.
      logger.log(`Session probe inconclusive (${code || error.message}); keeping the user signed in`);
      return 'unknown';
    }
  }

  // Sign in with custom token
  async signInWithCustomToken(token) {
    try {
      if (!this.omega.firebaseAuth) {
        throw new Error('Firebase Auth is not initialized');
      }

      const { signInWithCustomToken } = await import('firebase/auth');
      const userCredential = await signInWithCustomToken(this.omega.firebaseAuth, token);
      return userCredential.user;
    } catch (error) {
      console.error('Sign in with custom token error:', error);
      throw error;
    }
  }

  // Sign in with email and password
  async signInWithEmailAndPassword(email, password) {
    try {
      if (!this.omega.firebaseAuth) {
        throw new Error('Firebase Auth is not initialized');
      }

      const { signInWithEmailAndPassword } = await import('firebase/auth');
      const userCredential = await signInWithEmailAndPassword(this.omega.firebaseAuth, email, password);
      return userCredential.user;
    } catch (error) {
      console.error('Sign in with email and password error:', error);
      throw error;
    }
  }

  // Sign out the current user
  async signOut() {
    try {
      const { signOut } = await import('firebase/auth');
      await signOut(this.omega.firebaseAuth);
      return true;
    } catch (error) {
      console.error('Sign out error:', error);
      throw error;
    }
  }

  // Register the GENERIC auth triggers on the shared click-trigger registry.
  // `omega-signout` is the one cross-surface trigger: web, desktop and
  // extension all get it from here; surface-specific ones (the extension's
  // `omega-signin`) are registered by that surface.
  setupEventListeners() {
    this.omega.triggers.register('signout', async () => {
      try {
        // Show confirmation
        if (!confirm('Are you sure you want to sign out?')) {
          return;
        }

        // Sign out. An instance with its own `signOut()` signs out more than
        // this page (desktop: main, which then signs every window out), so it
        // wins over this page's session alone.
        await (this.omega.signOut ? this.omega.signOut() : this.signOut());

        // Show success notification
        this.omega.utilities.showNotification('Successfully signed out.', 'success');

      } catch (error) {
        console.error('Sign out error:', error);
        // Show error notification if utilities are available
        this.omega.utilities.showNotification('Failed to sign out. Please try again.', 'danger');
      }
    });
  }

}

export default Auth;
