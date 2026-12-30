/**
 * Does a uid belong to THIS project? — the one place that question is asked.
 *
 * A user doc stands behind a real Firebase auth user. Both payment seams (the webhook
 * pipeline and the checkout route) need to know a uid is one of ours before anything is
 * written under it. Making a user doc, the sign-up's slow work and the confirm link need
 * the record itself. `readIdToken` asks it of a sign-in token, and keeps the same promise.
 */

const { jwtDecode } = require('jwt-decode');

// What Firebase calls a token that is not good. A forged one has a code of its own, below
const BAD_TOKEN_CODES = ['auth/id-token-expired', 'auth/id-token-revoked', 'auth/user-disabled', 'auth/user-not-found'];

/**
 * The Firebase auth user for this uid in this project, or null when there is none
 *
 * @param {object} admin - The firebase-admin app
 * @param {string} uid - The uid to look up
 * @returns {Promise<object|null>} The UserRecord, or null when the user does not exist
 * @throws {Error} When the Auth service itself failed — never read as an absence
 */
async function getAuthUser(admin, uid) {
  try {
    return await admin.auth().getUser(uid);
  } catch (e) {
    // Firebase refuses to look for a uid no account can have, so nobody has it
    if (['auth/user-not-found', 'auth/invalid-uid'].includes(e.code)) {
      return null;
    }

    // Anything else is Auth being unreachable or misconfigured, which is no proof
    // the user is missing — swallowing it here would refuse a real customer.
    throw e;
  }
}

/**
 * Whether a Firebase auth user exists for this uid in this project
 *
 * @param {object} admin - The firebase-admin app
 * @param {string} uid - The uid to look up
 * @returns {Promise<boolean>}
 * @throws {Error} When the Auth service itself failed — never read as an absence
 */
async function hasAuthUser(admin, uid) {
  return !!await getAuthUser(admin, uid);
}

/**
 * Whether nothing of an account is there: it was deleted, or was never this project's. What
 * comes in about a payment asks this before anything is written under its uid.
 *
 * @param {object} admin - The firebase-admin app
 * @param {string} uid - The uid
 * @param {object} record - The snapshot of users/{uid}, which answers for most
 * @returns {Promise<boolean>}
 * @throws {Error} When the Auth service itself failed: never read as an absence
 */
async function isAccountGone(admin, uid, record) {
  return !record.exists && !await hasAuthUser(admin, uid);
}

/**
 * The claims of a sign-in token, or null when the token is not good: expired, forged, from
 * another project, or of an account that is gone.
 *
 * @param {object} options
 * @param {object} options.ctx - The Context to log through
 * @param {object} options.admin - The firebase-admin app
 * @param {string} options.token - The Firebase ID token
 * @returns {Promise<object|null>} The decoded claims
 * @throws {Error} When the token could not be checked: never read as a token that is not good
 */
async function readIdToken({ ctx, admin, token }) {
  try {
    return await admin.auth().verifyIdToken(token);
  } catch (e) {
    if (!isBadToken(e, token)) {
      throw e;
    }

    ctx.error('Error while verifying JWT:', e);

    return null;
  }
}

/**
 * Whether the token itself is not good, rather than Firebase failing to check it.
 */
function isBadToken(error, token) {
  // Google's keys not loading carries the code of a forged token, but no word about the token
  const isRefused = BAD_TOKEN_CODES.includes(error.code)
    || (error.code === 'auth/argument-error' && error.message.includes('ID token'));

  return isRefused || !isReadable(token);
}

/**
 * Whether every value Firebase reads off a token is text. Its check breaks over any other, with
 * the very error a broken credentials file ends in, so only the token tells the two apart.
 */
function isReadable(token) {
  try {
    const { alg, kid } = jwtDecode(token, { header: true });
    const { aud, iss, sub } = jwtDecode(token);
    // Only the emulator's own token is unsigned, and names no key
    const read = alg === 'none' ? [aud, iss, sub] : [alg, kid, aud, iss, sub];

    return read.every((value) => typeof value === 'string');
  } catch {
    return false;
  }
}

module.exports = { getAuthUser, hasAuthUser, isAccountGone, readIdToken };
