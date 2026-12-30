/**
 * User: the OMEGA account as one class, the same on the backend and in the browser.
 *
 * The own enumerable fields are the resolved stored document: every schema branch, in
 * schema order, plus the brand's own top-level keys. `toJSON()` is the one stored shape
 * a Firestore write or an API response carries. Everything derived is a prototype
 * getter, computed on every read, so it never reaches the stored shape and never goes
 * stale when code mutates `user.subscription` in place.
 *
 * `new User()` is the signed-out user: `authenticated` false, `plan` basic.
 */
const resolveAccount = require('./resolve-account.js');
const { isCharged, resolveSubscription } = require('./subscription.js');
const { resolveProfile } = require('./profile.js');

/**
 * An account: the stored document as own fields, identity-derived and
 * subscription-derived facts as getters.
 */
class User {
  // The '$uuid'/'$randomId'/'$apiKey' token generators. Static because there is one host per process:
  // the Node backend assigns { uuid, randomId, apiKey } once at boot; the browser never does, so those fields resolve to null.
  static generators = {};

  // The schema's own EMPTY discount node, which is what a CLEARED discount is. The webhook
  // pipeline clears the node with a MERGE write, so every field has to be named or half
  // of the old claim survives it. Read off the resolver, so a field added to the schema
  // is cleared too.
  static EMPTY_DISCOUNT = resolveAccount({}).subscription.discount;

  // Every name User defines on itself (its getters, its methods, the per-instance profile):
  // a brand key passes through the schema root, but never over one
  static RESERVED_KEYS = [
    ...Object.getOwnPropertyNames(User.prototype).filter((name) => name !== 'constructor'),
    'profile',
  ];

  // Private rather than a field: a brand's own key can have any name, and this one never
  // reaches the stored shape
  #stale;

  /**
   * @param {object} [document] - the stored account document (any partial object)
   * @param {object|null} [identity] - { uid, email, displayName, photoURL, emailVerified, providerData }; a Firebase user satisfies it as-is
   * @param {object} [options]
   * @param {boolean} [options.stale] - whether this is a kept account, which could not be read:
   *   a paid plan in it counts until its renewal date
   */
  constructor(document = {}, identity = null, { stale = false } = {}) {
    this.#stale = stale;

    const account = resolveAccount(document, { generators: User.generators, user: identity });

    const shadowed = Object.keys(account).find((key) => User.RESERVED_KEYS.includes(key));

    if (shadowed) {
      throw new Error(`User: the document key '${shadowed}' shadows a User property; a brand key cannot shadow one`);
    }

    Object.assign(this, account);

    // Non-enumerable so it never reaches toJSON() or Object.keys(): the profile
    // comes from the sign-in, never from the stored document
    Object.defineProperty(this, 'profile', {
      value: resolveProfile(identity),
      writable: true,
    });
  }

  /** True only when the account carries a non-empty uid. */
  get authenticated() {
    return typeof this.auth.uid === 'string' && this.auth.uid.length > 0;
  }

  /** The account's uid, or null when signed out. */
  get uid() {
    return this.auth.uid;
  }

  /** The account's email, or null when signed out. */
  get email() {
    return this.auth.email;
  }

  /** What the subscription comes to at this moment: every getter below reads one part. */
  get #resolved() {
    return resolveSubscription(this, { stale: this.#stale });
  }

  /** The plan the user has access to right now ('basic' when cancelled or suspended). */
  get plan() {
    return this.#resolved.plan;
  }

  /** True when a paid plan is active (including trialing and cancelling). */
  get active() {
    return this.#resolved.active;
  }

  /** True while a claimed trial on an active paid plan has not yet expired. */
  get trialing() {
    return this.#resolved.trialing;
  }

  /** True when an active paid plan (not trialing) has a cancellation pending. */
  get cancelling() {
    return this.#resolved.cancelling;
  }

  /** True when the user has ever paid (a payment start date exists). */
  get everPaid() {
    return this.#resolved.everPaid;
  }

  /** True while a payment service will still take money for the plan. */
  get charged() {
    return isCharged(this.subscription);
  }

  /** True once the person agreed to the terms, and for a service's account. */
  get agreed() {
    return this.consent.legal.status === 'granted';
  }

  /** The stored document alone: own enumerable fields, never getters or profile. */
  toJSON() {
    return { ...this };
  }
}

module.exports = User;
