/**
 * How the backend finds out who calls, what they have used, or whose an email address is.
 * A lookup that failed is never taken for "nobody" or "nothing used": lookUp() ends the
 * request with a 503 that says to try again, and accountByEmail() rejects, for its caller to
 * decide. Whoever answers logs and reports it, so nothing is written here.
 */

const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');

const LOOKUP_FAILED = 'Something went wrong on our side. Try again in a moment.';

/**
 * Run a lookup and answer what it answers.
 * @param {function(): Promise<*>} work - The lookup
 * @param {string} [words] - What the 503 says, for a caller who can say what could not be asked
 * @returns {Promise<*>} What `work` answered, "not found" included
 * @throws {Error} The 503, the lookup's own error as its `cause`
 */
async function lookUp(work, words = LOOKUP_FAILED) {
  try {
    return await work();
  } catch (e) {
    const failed = errorWithCode(words, 503);
    failed.cause = e;

    throw failed;
  }
}

/**
 * The account behind an email address, whatever its case.
 * @param {object} admin - The firebase-admin app
 * @param {string} email - The address
 * @returns {Promise<object|null>} The snapshot of its users/{uid} document, or null when no account has the address
 * @throws {Error} The query's own error
 */
async function accountByEmail(admin, email) {
  const { docs } = await admin.firestore().collection('users')
    .where('auth.email', '==', email.trim().toLowerCase())
    .limit(1)
    .get();

  return docs[0] || null;
}

module.exports = { lookUp, accountByEmail };
