/**
 * The user doc's BIRTH: the one shape a `users/{uid}` doc is created in, at signup
 * (auth:on-create) and by the heal that recreates it when it went missing behind a
 * real account (docs/backend/common-operations.md § A missing user doc heals here).
 *
 * The opposite direction (a doc with no auth user) is never healed: the payment
 * guards refuse it and the users migration cleans it up.
 */

const { mergeValue } = require('@omega.js/config/merge');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { getAuthUser } = require('./auth-user.js');
const { User } = require('../helpers/account.js');

// metadata.tag the heal stamps, so a healed doc is findable in the database — it
// is the only tag that says "this account's doc was recreated after the fact".
const HEAL_TAG = 'auth:heal';

// How long after an account is created the heal stands down and leaves the first
// write to auth:on-create (which the signup route already polls for).
const SIGNUP_WINDOW_MS = 120000;

/**
 * Whether a users/{uid} doc is a REAL user doc rather than residue
 *
 * `auth.uid` is what a birth writes and what nothing else does: auth:before-signin
 * merge-writes activity onto users/{uid} on every sign-in, so a doc-less account
 * already HAS a doc by the time a request arrives — one holding nothing but
 * activity. Existence alone reads that as an account.
 *
 * @param {object|null} data - The doc data, or null when the doc does not exist
 * @returns {boolean}
 */
function isUserDoc(data) {
  return !!data?.auth?.uid;
}

/**
 * Build the user doc for a Firebase Auth user record
 *
 * @param {object} ctx - The Context the metadata stamp logs through
 * @param {object} user - The firebase-admin UserRecord the doc belongs to
 * @param {string} tag - metadata.tag naming the seam writing it
 * @returns {object} The complete user doc, ready to write
 */
function buildUserDoc({ ctx, user, tag }) {
  const providerName = extractProviderName(user);

  // The full account shape (.js/account User)
  const userRecord = new User({
    auth: {
      uid: user.uid,
      email: user.email,
    },
    personal: providerName ? {
      name: providerName,
    } : undefined,
  }).toJSON();

  // Add metadata tag (merge into existing metadata to preserve metadata.created from User schema)
  const meta = ctx.metadata({ tag: tag });
  userRecord.metadata = { ...userRecord.metadata, ...meta };

  // Stamp metadata.created from Firebase Auth's creationTime (the canonical account-creation
  // moment) rather than the User schema's "now" — otherwise the doc lands a beat after Auth,
  // and the OMEGA user migration reconciles every new signup against Auth on its next run.
  const creationTime = user.metadata?.creationTime;
  if (creationTime) {
    userRecord.metadata.created = stamp(new Date(creationTime));
  }

  return userRecord;
}

/**
 * Write a user doc's birth, what the doc already carries winning over the record: the
 * activity of a sign-in, or the role and the plan `omega manage` gives an account it just made.
 * In a transaction, so nothing that lands between the read and the write is lost.
 *
 * @param {object} admin - The firebase-admin app
 * @param {string} uid - The uid whose doc is born
 * @param {object} record - buildUserDoc()'s complete doc
 * @returns {Promise<{ doc: object, wrote: boolean }>} The doc that now exists; a real one is left as it is
 */
async function writeUserDoc(admin, uid, record) {
  const ref = admin.firestore().doc(`users/${uid}`);

  return admin.firestore().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const existing = snapshot.exists ? snapshot.data() : null;

    if (isUserDoc(existing)) {
      return { doc: existing, wrote: false };
    }

    const merged = mergeValue(record, existing || {});

    transaction.set(ref, merged);

    return { doc: merged, wrote: true };
  });
}

/**
 * Recreate a missing user doc for a signed-in caller
 *
 * Idempotent: whichever of the heal and auth:on-create arrives second finds the doc
 * and leaves it alone. Values already on the doc win over the schema defaults, so
 * nothing there (before-signin's activity, an api key) is clobbered.
 *
 * @param {object} ctx - The Context to log through
 * @param {object} admin - The firebase-admin app
 * @param {string} uid - The uid whose doc is missing
 * @returns {Promise<object|null>} The doc that now exists, or null when there was nothing to heal
 */
async function healUserDoc({ ctx, admin, uid }) {
  // The auth user is the proof the doc SHOULD exist. A verified ID token outlives
  // a deleted account by up to an hour, and recreating a doc for one would mint
  // exactly the auth-less zombie the payment guards refuse.
  const authUser = await getAuthUser(admin, uid);

  if (!authUser) {
    ctx.warn(`Not healing users/${uid}: the ID token verifies but the account no longer exists in Auth`);
    return null;
  }

  // Anonymous accounts get no user doc anywhere in the framework. The same rule
  // auth:on-create applies, read off the same record — an account with no
  // providerData at all is an anonymous sign-in.
  if (isAnonymous(authUser)) {
    ctx.log(`Not healing users/${uid}: anonymous accounts get no user doc`);
    return null;
  }

  // A signup still in flight belongs to auth:on-create, whose write is what runs the
  // consumer hook: a heal that got there first would make its "already exists" check
  // skip that hook for good. The signup route polls for the doc meanwhile.
  const age = accountAge(authUser);

  if (age !== null && age < SIGNUP_WINDOW_MS) {
    ctx.log(`Not healing users/${uid}: the account is ${Math.round(age / 1000)}s old, so auth:on-create still owns its first write`);
    return null;
  }

  const record = buildUserDoc({ ctx, user: authUser, tag: HEAL_TAG });

  // Left false, flags.signupProcessed sends an established account back through the
  // signup flow (welcome emails, affiliate credit, marketing sync) on its next page
  // load. The write lets existing values win, so this holds only while nothing
  // writes flags onto a doc-less account.
  record.flags = { ...record.flags, signupProcessed: true };

  const result = await writeUserDoc(admin, uid, record);

  if (result.wrote) {
    // Loud on purpose: a signed-in account with no doc is a database out of sync
    // with Auth, and silence here would hide every one of them.
    ctx.warn(`Healed users/${uid}: a verified caller had no user doc, so it was recreated from the Auth record (tag=${HEAL_TAG})`);
  } else {
    ctx.log(`No heal needed for users/${uid}: the doc was written while the heal was running`);
  }

  return result.doc;
}

/**
 * Whether an Auth record is an anonymous sign-in, exactly as auth:on-create reads it
 *
 * An account with an EMPTY providerData qualifies: nothing federated and no
 * password is what an anonymous sign-in leaves behind.
 *
 * @param {object} user - The firebase-admin UserRecord
 * @returns {boolean}
 */
function isAnonymous(user) {
  return !!user.providerData?.every((p) => p.providerId === 'anonymous');
}

/**
 * How long ago Firebase Auth created this account, in ms
 *
 * A future-dated creationTime (an imported record carrying a skewed clock) reads
 * as in-window forever, so such an account is never healed. Assumed acceptable:
 * that is the pre-heal status quo for it, and Auth stamps its own clock on every
 * account created the normal way.
 *
 * @param {object} user - The firebase-admin UserRecord
 * @returns {number|null} The age, or null when the record carries no usable
 *   creationTime — nothing to judge the signup window by, so the heal proceeds
 */
function accountAge(user) {
  const created = new Date(user.metadata?.creationTime || '').getTime();

  return Number.isNaN(created) ? null : Date.now() - created;
}

/**
 * Extract first/last name from provider data (Google, Facebook, GitHub, etc.)
 * Returns { first, last } or null if no name found
 */
function extractProviderName(user) {
  // Try provider-specific displayName first, then top-level displayName
  const displayName = user.providerData?.find(p =>
    p.providerId !== 'password'
    && p.providerId !== 'anonymous'
    && p.displayName
  )?.displayName || user.displayName;

  if (!displayName) {
    return null;
  }

  const parts = displayName.trim().split(/\s+/);

  return {
    first: parts[0] || null,
    last: parts.slice(1).join(' ') || null,
  };
}

module.exports = { buildUserDoc, writeUserDoc, healUserDoc, isUserDoc, extractProviderName, HEAL_TAG, SIGNUP_WINDOW_MS };
