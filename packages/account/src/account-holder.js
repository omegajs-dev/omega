/**
 * AccountHolder: the account of whoever is signed in, held the same way on every target: a
 * page, desktop's main process, the extension's worker. A target adds three things: where an
 * account comes from (it hands what it read to the function `begin()` answers), where the
 * saved copy of it is kept (`_readSaved` and `_writeSaved`), and what it updates before its
 * listeners hear (`_beforeListeners`, and `_beforeSaved` for a saved account).
 *
 * Who hears which change, and what lands when a read fails: docs/client/modules.md.
 */
const { deepMerge, isPlainObject } = require('@omega.js/config/merge');
const { fetchAccount } = require('./fetch-account.js');
const { identityOf } = require('./profile.js');
const { holdsRecord, restoreAccount, savedAccount } = require('./saved-account.js');
const { signOutSession } = require('./session-user.js');
const { renewalDate } = require('./subscription.js');
const User = require('./user.js');

// The parts of a record omega writes by itself, on each counted use and each visit. A change
// in them alone updates the account and calls no listener.
const COUNTER_KEYS = ['usage', 'activity', 'metadata'];

// The longest a timer waits, 24.8 days: a longer one fires at once
const LONGEST_TIMER = 2 ** 31 - 1;

/** The one account a target holds, and whoever listens to it. */
class AccountHolder {
  /**
   * @param {object} [options]
   * @param {object} [options.logger] - the target's own, for whom it holds and a listener that throws
   */
  constructor({ logger = console } = {}) {
    this.logger = logger;

    // Whoever listens, `{ callback, hearsSaved, last }`: `last` is the state that one heard
    // last, or null
    this._listeners = [];

    // The account as one `User`, never null: signed out until an account lands, and replaced
    // at each change before anything reads it
    this.user = new User();

    // The newest landed state, `{ user, denied, stale, saved }`, or null until the first one lands.
    // `denied` is true when the rules refused the read, never for a record not written yet.
    // `stale` is true for an account that could not be read: `user` is the last one known.
    // `saved` is false: a saved account is told and never lands.
    this.state = null;

    // The saved state told for the newest sign-in: null where none was, and once their account
    // has landed or somebody else begins
    this._savedState = null;

    // The state the listeners heard last, a saved one included: the counters alone replace
    // `state` and not this
    this._heard = null;

    // What was read last, as it was read, or what a failed read left in place:
    // `{ identity, document, denied, stale }`, or null
    this._read = null;

    // The wait for the renewal date of the paid plan that is here
    this._renewalTimer = null;

    // The newest sign-in. Its answer alone lands, however late an older one's comes
    this._newest = { identity: null };

    // The uid the log named last, null for nobody, undefined until it named either
    this._logged = undefined;

    // The wait for the newest sign-in to land, or null once it has. A sign-in that a newer
    // one overtakes leaves it to that one.
    this._landing = deferred();

    // Resolves the first time a state lands, and never rejects: from then on it is known who
    // is signed in. getUser() waits for the newest sign-in instead
    this.settled = this._landing.promise;

    // The sign-out that runs, settled once it has, or null (_signOutSession)
    this._signingOut = null;
  }

  /**
   * Who is signed in, for one question such as a request. Whatever is drawn listens instead.
   * @returns {Promise<User>} `user`, once no sign-in is on its way to land: one that begins
   *   meanwhile is waited for too. Signed out when nobody is signed in; never rejects.
   */
  async getUser() {
    while (this._landing) {
      await this._landing.promise;
    }

    return this.user;
  }

  /**
   * Listen for the account: the saved one at once, then the one that was read and every change
   * of it. What is there already is caught up with after listen() returns. A change of the
   * counters alone (`COUNTER_KEYS`) calls nobody.
   * @param {object|Function} [options] - may be left out
   * @param {boolean} [options.saved] - false to hear no saved account, for whoever acts and does not only draw
   * @param {function(object, object|null): void} callback - called with the state, and the one
   *   this listener heard before it: null at its first call
   * @returns {Function} the unsubscribe
   */
  listen(options = {}, callback) {
    // The options may be left out: the first argument is the callback then
    if (typeof options === 'function') {
      callback = options;
      options = {};
    }

    // Left out without a word, a callback written for one state would run at each change
    if (options.once) {
      throw new Error('omega.auth.listen() hears every change. For one answer: await omega.auth.getUser()');
    }

    const listener = { callback, hearsSaved: options.saved !== false, last: null };
    const newest = () => (listener.hearsSaved && this._savedState) || this.state;

    this._listeners.push(listener);

    if (newest()) {
      Promise.resolve().then(() => {
        // Not one that unsubscribed, or that a newer state has reached first. A saved account
        // can be over by now, with nothing landed yet
        if (newest() && !listener.last && this._listeners.includes(listener)) {
          this._deliver(listener, newest());
        }
      });
    }

    return () => {
      this._listeners = this._listeners.filter((one) => one !== listener);
    };
  }

  /**
   * Start a new sign-in, or a sign-out with null. The listeners hear the saved account of this
   * person before it returns, and nothing lands until its answer does.
   * @param {object|null} identity - who signed in, a Firebase user as it is or what `_identity` made of one
   * @returns {Function} lands what was read for them, as often as it is read: `{ document }`,
   *   `{ denied: true }` or `{ failed: true }`. It does nothing once a newer sign-in began.
   */
  begin(identity) {
    const signIn = { identity: this._identity(identity) };

    this._newest = signIn;
    this._landing ||= deferred();
    this._logPerson(signIn.identity);
    this._savePerson(signIn.identity);
    this._tellSaved(signIn.identity);

    return (read) => {
      if (this._newest === signIn) {
        this._landState(read);
      }
    };
  }

  /**
   * Read the account of the person signed in over the backend, and land it: for a target that
   * follows no record itself. Whatever comes meanwhile is newer, a page's account, a sign-out
   * or another sign-in: each begins anew, and the answer of this read is dropped.
   * @param {object} person - a Firebase user, or the identity made of one
   * @param {object} target
   * @param {Function} target.request - the target's `omega.request()`
   * @param {function(): object|null|undefined} target.currentUser - whom Firebase holds when it is asked
   * @returns {Promise<void>} settles once `user` holds the account, or a newer sign-in owns it; never rejects
   */
  async _fetchAndLand(person, { request, currentUser }) {
    // Somebody else's account goes before the read
    this._keepOnly(person);
    const land = this.begin(person);
    const read = await fetchAccount(request, { logger: this.logger });

    // The session can end during the read, a moment before Firebase tells of it
    if (currentUser()?.uid === person.uid) {
      land(read);
    }
  }

  /**
   * Read the account again for somebody who waits for the answer: the listeners hear it when
   * nothing has changed too.
   * @param {function(): Promise<*>} read - settles once the answer has landed
   * @param {function(): boolean} [isDue] - whether an account that is the same is worth telling
   * @returns {Promise<void>}
   */
  async _readAgain(read, isDue = () => true) {
    const heard = this._heard;

    await read();

    if (this._heard === heard && isDue()) {
      this._put();
    }
  }

  /**
   * Sign out whoever is signed in (signOutSession), for a target that starts sign-ins of its own.
   * @param {object|null} firebaseAuth - the target's own Firebase Auth instance
   * @param {{ forget: Function, signOut: Function }} target - signOutSession's
   * @returns {Promise<object|null>} whom it signed out, or null when nobody was signed in
   */
  _signOutSession(firebaseAuth, target) {
    const signedOut = signOutSession(firebaseAuth, { ...target, isKnown: this.state !== null });

    this._signingOut = signedOut.catch(() => {});

    return signedOut;
  }

  /**
   * Sign somebody in once the sign-out that runs is over, one that failed included: it was
   * asked first, so it ends the session before this sign-in and never this one.
   * @param {function(): Promise<*>} signIn - the target's own
   * @returns {Promise<*>} its answer
   */
  async _signInSession(signIn) {
    await this._signingOut;

    return signIn();
  }

  // One line at each change of person, by uid alone: every line up to the next one is theirs
  _logPerson(identity) {
    const uid = identity?.uid ?? null;
    const last = this._logged;

    if (uid === last) {
      return;
    }

    this._logged = uid;

    if (uid) {
      this.logger.log(`Signed in: uid=${uid}`);
    } else {
      this.logger.log(last ? `Signed out: uid=${last}` : 'Nobody is signed in');
    }
  }

  // Save who signed in, or nobody, before their account is read: a start right after has the
  // right person already. The copy of the same person stays, for a read that fails.
  _savePerson(identity) {
    const saved = this._readSaved();
    const isSaved = identity ? saved?.user?.uid === identity.uid : saved === null;

    if (!isSaved) {
      this._writeSaved(savedAccount(new User({}, identity), { isRead: false }));
    }
  }

  // Tell the saved account of whoever begins, once, while theirs has not landed here. A copy
  // that holds no record is told to nobody: Basic would be a guess
  _tellSaved(identity) {
    const uid = identity?.uid;

    if (this._savedState && this._savedState.user.uid === uid) {
      return;
    }

    this._savedState = null;

    // Theirs is the account that is here. Whoever has heard of somebody else since hears of it again
    if (this._read && this._read.identity?.uid === uid) {
      if (this._heard.saved) {
        this._put();
      }

      return;
    }

    const saved = this._readSaved();
    const user = holdsRecord(saved) ? restoreAccount(saved, identity) : null;

    if (!user) {
      return;
    }

    this._savedState = { user, denied: false, stale: false, saved: true };
    this._beforeSaved();
    this._tell(this._savedState);
  }

  // The identity of a Firebase user, null for nobody
  _identity(user) {
    return identityOf(user);
  }

  // The ONE place an account is built and landed, from what was read for the newest sign-in
  _landState(read) {
    const { identity } = this._newest;
    const last = this._read;
    const isHeld = last !== null && last.identity?.uid === identity?.uid;

    const next = read.failed
      ? this._lastKnown(identity, isHeld ? last : null)
      : { identity, document: deepMerge(read.document), denied: read.denied === true, stale: false };

    const isNews = !isHeld
      || next.denied !== last.denied
      || next.stale !== last.stale
      || !isSame(next.identity, last.identity)
      || !isSame(withoutCounters(next.document), withoutCounters(last.document));
    const isChanged = isNews || !isSame(next.document, last.document);

    if (isChanged) {
      // From a copy: a page may change its `User` in place, and the next record is compared
      // with what was read
      this.user = new User(deepMerge(next.document), next.identity, { stale: next.stale });
      this._read = next;
      this._awaitRenewal();
    }

    // `begin()` has saved a sign-out already, and a kept account is never saved. A person who comes
    // back after somebody else has a copy with no record in it
    if (identity && !next.stale && (isNews || !holdsRecord(this._readSaved()))) {
      this._writeSaved(savedAccount(this.user, { isRead: !next.denied }));
    }

    this._landing?.resolve();
    this._landing = null;
    this._savedState = null;

    if (isChanged) {
      this._put(isNews);
    }
  }

  // What lands when there was no answer, which says nothing new about anybody: the account that
  // is here for this person (`held`), else the saved one, else the sign-in alone
  _lastKnown(identity, held) {
    if (held) {
      return { ...held, identity, stale: true };
    }

    const saved = restoreAccount(this._readSaved(), identity);

    return { identity, document: saved ? saved.toJSON() : {}, denied: false, stale: true };
  }

  // Wait for the renewal date of the paid plan that is here, in steps of what a timer holds.
  // The clock is asked again at each: a timer can also fire a moment early.
  _awaitRenewal() {
    clearTimeout(this._renewalTimer);

    const date = this.user.active ? renewalDate(this.user.subscription) : null;
    const left = () => date * 1000 - Date.now();

    if (date === null || left() <= 0) {
      return;
    }

    const wait = () => {
      if (left() <= 0) {
        this._onRenewalDate();
        return;
      }

      this._renewalTimer = setTimeout(wait, Math.min(left(), LONGEST_TIMER));
      // Node alone has it: the wait must not keep a program running that is done
      this._renewalTimer.unref?.();
    };

    wait();
  }

  // The renewal date has come. An account that was read goes on until its record says
  // otherwise; the paid plan of a kept one is over, and the listeners hear it.
  _onRenewalDate() {
    if (this._read.stale) {
      this._put();
    }
  }

  // Put the account that is here in place for whoever reads it, and tell the listeners when
  // it is news to them
  _put(isNews = true) {
    this.state = { user: this.user, denied: this._read.denied, stale: this._read.stale, saved: false };
    this._beforeListeners(isNews);

    if (isNews) {
      this._tell(this.state);
    }
  }

  // Tell a state to whoever hears its kind
  _tell(state) {
    this._heard = state;

    // Iterate a copy: a listener may set another one while it is being called
    for (const listener of [...this._listeners]) {
      if (listener.hearsSaved || !state.saved) {
        this._deliver(listener, state);
      }
    }
  }

  // What a target updates from `user` and `state` before its listeners hear, or in their
  // place when the counters alone changed (`isNews` false)
  _beforeListeners() {}

  // The same for a saved account, which is in `_savedState` alone
  _beforeSaved() {}

  // The copy this target keeps of the person signed in: what was saved last (null for nobody),
  // and saving it. Answered at once, since it is told the moment somebody begins.
  _readSaved() {
    return null;
  }

  _writeSaved() {}

  // Hand a state to one listener, beside the one it heard before; a throwing listener never
  // stops the others
  _deliver(listener, state) {
    const { callback, last } = listener;

    listener.last = state;

    try {
      callback(state, last);
    } catch (error) {
      this.logger.error('Auth state callback error:', error);
    }
  }

  // Keep the account that is here only for its own person: with nobody signed in, or somebody
  // else, the signed-out user lands at once, so `user` never claims a session that is over.
  // For a target that reads the account a while after Firebase has named who signed in.
  _keepOnly(identity) {
    // A saved account the listeners were told is theirs too
    const held = this._savedState?.user ?? this._read?.identity;
    const landing = this._landing;

    if (!identity || (held && held.uid !== identity.uid)) {
      // Whoever waits already is no part of this landing when somebody else comes
      this._landing = identity ? null : landing;
      this.begin(null)({ document: {} });
    }

    // Their own account is still to be read, so whoever waits for the person waits on: nobody
    // is no answer between two people
    if (identity && held?.uid !== identity.uid) {
      this._landing ||= landing ?? deferred();
    }
  }
}

/** A promise with its own `resolve` beside it. */
function deferred() {
  let resolve;
  const promise = new Promise((settle) => { resolve = settle; });

  return { promise, resolve };
}

/** The part of a record whose change is news. */
function withoutCounters(document) {
  return Object.fromEntries(Object.entries(document).filter(([key]) => !COUNTER_KEYS.includes(key)));
}

/** Whether two values of a record are the same, the order of their keys aside. */
function isSame(one, other) {
  if (Object.is(one, other)) {
    return true;
  }

  if (Array.isArray(one) && Array.isArray(other)) {
    return one.length === other.length && one.every((item, index) => isSame(item, other[index]));
  }

  if (isPlainObject(one) && isPlainObject(other)) {
    const keys = Object.keys(one);

    return keys.length === Object.keys(other).length && keys.every((key) => key in other && isSame(one[key], other[key]));
  }

  // A value of Firestore's own, a timestamp or a reference, compares itself with its own kind
  return typeof one?.isEqual === 'function' && one.constructor === other?.constructor && one.isEqual(other);
}

module.exports = { AccountHolder, COUNTER_KEYS };
