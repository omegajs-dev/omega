/**
 * The `users/{uid}` base record: `ensureUserDoc` is its one writer, whoever made the
 * account. The created event calls it, and so does the first request of a person who has
 * no record, so no single missed call leaves an account without one. `removeUserDoc` is
 * the other end (docs/backend/common-operations.md).
 *
 * The opposite direction (a doc with no auth user) is never healed: the payment
 * guards refuse it and the users migration cleans it up.
 */

const { mergeValue } = require('@omega.js/config/merge');
const { getAuthUser } = require('./auth-user.js');
const { User, newAccount } = require('../helpers/account.js');

// The slow work of a finished sign-up, one job per account, its id the uid
const SIGNUP_JOBS = 'users-signups';

const MAX_TRIES = 3;
const RETRY_DELAY_MS = 1000;

// The event of a new account makes its record within seconds, so an account this old that
// has none lost it: its sign-up is long over
const LOST_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * Whether a users/{uid} doc is a REAL user doc rather than residue: the role and the plan
 * `omega manage` gives, or a payment, can land on a uid whose record is still to come.
 * `auth.uid` is what a birth writes and what nothing else does.
 *
 * @param {object|null} data - The doc data, or null when the doc does not exist
 * @returns {boolean}
 */
function isUserDoc(data) {
  return !!data?.auth?.uid;
}

/**
 * Whether an Auth record is an anonymous sign-in, which gets no user doc anywhere. An
 * EMPTY providerData qualifies: nothing federated and no password is what one leaves behind.
 *
 * @param {object} user - The firebase-admin UserRecord
 * @returns {boolean}
 */
function isAnonymous(user) {
  return !!user.providerData?.every((p) => p.providerId === 'anonymous');
}

/**
 * Build the base record of a Firebase Auth user: the schema's defaults plus what Auth names.
 * An old account's is finished, so it gets no welcome and counts as no new sign-up. Whether
 * its person agreed went with the record, so they are asked again.
 *
 * @param {object} ctx - The Context the metadata stamp logs through
 * @param {object} user - The firebase-admin UserRecord the doc belongs to
 * @param {'person'|'service'} [kind] - Who the account is for
 * @param {string} tag - metadata.tag naming the seam writing it
 * @returns {object} The complete user doc, ready to write
 */
function buildUserDoc({ ctx, user, kind = 'person', tag }) {
  const record = newAccount({
    uid: user.uid,
    email: user.email,
    name: extractProviderName(user),
    kind,
    created: user.metadata?.creationTime,
  }, { generators: User.generators });

  record.metadata = { ...record.metadata, ...ctx.metadata({ tag }) };

  if (Date.now() - Date.parse(user.metadata?.creationTime) > LOST_AFTER_MS) {
    record.flags.signupProcessed = true;
  }

  return record;
}

/**
 * Make sure an account has its base record: a record that is there is left as it is, a
 * missing one is made, in one transaction, so nothing that lands meanwhile is lost.
 *
 * @param {object} options - { ctx, admin, uid }, and `tag`, the metadata.tag of the seam writing it
 * @param {object} [options.user] - Its Auth record, when the caller holds it
 * @param {'person'|'service'} [options.kind] - A person when nobody says otherwise. A service's
 *   agreement is added to a person's record
 * @returns {Promise<{ doc: object|null, wrote: boolean }>} `doc` is null for no account or an anonymous one
 * @throws {Error} When a read or a write failed on every try: never taken as "no record"
 */
async function ensureUserDoc({ ctx, admin, uid, user, kind, tag }) {
  const authUser = user || await retried(ctx, `Reading the account ${uid}`, () => getAuthUser(admin, uid));

  if (!authUser) {
    ctx.warn(`users/${uid} not made: the account no longer exists in Auth`);
    return { doc: null, wrote: false };
  }

  // Code that makes an account by its address alone, with no password yet, names its kind:
  // Auth shows such an account as it shows an anonymous visitor
  if (isAnonymous(authUser) && !(kind && authUser.email)) {
    ctx.log(`users/${uid} not made: anonymous accounts get no user doc`);
    return { doc: null, wrote: false };
  }

  const record = buildUserDoc({ ctx, user: authUser, kind, tag });
  const result = await retried(ctx, `Making users/${uid}`, () => writeUserDoc({ admin, uid, record, kind }));

  if (!result.wrote) {
    return result;
  }

  if (!await stillExists({ ctx, admin, uid })) {
    ctx.warn(`users/${uid} removed again: the account was deleted while its record was written`);
    await removeUserDoc({ ctx, admin, uid });
    return { doc: null, wrote: false };
  }

  ctx.log(`Made users/${uid} (tag=${tag}, kind=${kind || 'person'})`);

  return result;
}

/**
 * The transaction of ensureUserDoc: what a doc without a birth already holds wins over
 * the base record, and a real one changes only when a service finds a person's record.
 */
function writeUserDoc({ admin, uid, record, kind }) {
  const ref = admin.firestore().doc(`users/${uid}`);

  return admin.firestore().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const stored = snapshot.data() || {};

    if (isUserDoc(stored) && (kind !== 'service' || stored.consent?.legal?.status === 'granted')) {
      return { doc: stored, wrote: false };
    }

    const doc = isUserDoc(stored)
      ? mergeValue(stored, {
        flags: { signupProcessed: true },
        consent: { legal: record.consent.legal },
        metadata: { updated: record.metadata.updated, tag: record.metadata.tag },
      })
      : mergeValue(record, stored);

    transaction.set(ref, doc);

    return { doc, wrote: true };
  });
}

/**
 * Whether the account is still in Auth. A question nobody answered is no proof that it is
 * gone, so the record then stays.
 */
async function stillExists({ ctx, admin, uid }) {
  try {
    return !!await retried(ctx, `Reading the account ${uid}`, () => getAuthUser(admin, uid));
  } catch (e) {
    ctx.error(`users/${uid} kept: Auth did not say whether the account still exists:`, e);
    return true;
  }
}

/**
 * Remove an account's record and its sign-up job together, so a request that lands
 * between the two finds no record and writes neither.
 *
 * @param {object} options
 * @param {object} options.ctx - The Context to log through
 * @param {object} options.admin - The firebase-admin app
 * @param {string} options.uid - The account
 * @returns {Promise<void>}
 */
async function removeUserDoc({ ctx, admin, uid }) {
  await retried(ctx, `Removing users/${uid}`, () => {
    const batch = admin.firestore().batch();

    batch.delete(admin.firestore().doc(`users/${uid}`));
    batch.delete(admin.firestore().doc(`${SIGNUP_JOBS}/${uid}`));

    return batch.commit();
  });
}

/**
 * Run a read or a write up to MAX_TRIES times, waiting 1s, then 2s.
 *
 * @param {object} ctx - The Context to log through
 * @param {string} doing - What is tried, for the log
 * @param {function(): Promise<*>} work
 * @returns {Promise<*>} What `work` answered
 * @throws {Error} The last try's error
 */
async function retried(ctx, doing, work) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      ctx.error(`${doing}: attempt ${attempt}/${MAX_TRIES} failed:`, error);

      if (attempt === MAX_TRIES) {
        throw error;
      }

      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS * 2 ** (attempt - 1)));
    }
  }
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

module.exports = { ensureUserDoc, removeUserDoc, buildUserDoc, isUserDoc, SIGNUP_JOBS };
