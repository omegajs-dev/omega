/**
 * createAccount: the one way code makes an account, `omega.createAccount()` for a brand's
 * own code and `POST /admin/users` over HTTP. Firebase never says who made an account, so
 * the code that makes one says what it is for: a `person`, who agrees to the terms at
 * their first visit, or a `service`, which only programs use.
 */
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { ACCOUNT_KINDS } = require('../helpers/account.js');
const { ensureUserDoc } = require('./user-doc.js');

/**
 * Make the Auth user, then its record. The created event may write a person's record
 * first: a service's agreement is then added to it.
 *
 * @param {object} deps - { ctx, admin }: the Context to log through and the firebase-admin app
 * @param {function(string): Promise<void>} [deps.beforeRecord] - Awaited with the uid before the
 *   record is written: the test seed bounds the created events in flight with it
 * @param {object} account - { kind, email, password, uid, displayName, emailVerified }
 * @returns {Promise<{ uid: string, doc: object }>}
 * @throws {Error} A coded 400 without a kind, and Firebase's own error for an account it refuses
 */
async function createAccount({ ctx, admin, beforeRecord }, { kind, ...account } = {}) {
  if (!ACCOUNT_KINDS.includes(kind)) {
    throw errorWithCode(`createAccount: kind is one of ${ACCOUNT_KINDS.join(' or ')}, got ${JSON.stringify(kind)}. No account was made.`, 400);
  }

  const { email, password, uid, displayName, emailVerified } = account;
  const user = await admin.auth().createUser({ email, password, uid, displayName, emailVerified });

  if (beforeRecord) {
    await beforeRecord(user.uid);
  }

  const { doc } = await ensureUserDoc({ ctx, admin, uid: user.uid, user, kind, tag: 'account:create' });

  return { uid: user.uid, doc };
}

module.exports = { createAccount };
