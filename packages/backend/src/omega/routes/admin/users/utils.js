/**
 * What the /admin/users routes share: one account as they answer it, its row of the list with
 * its whole record, and the roles an admin gives.
 */
const { isCharged, withoutSecrets } = require('../../../helpers/account.js');
const { accountByEmail } = require('../../../libraries/look-up.js');

// The three of the account's schema, and the one the post routes ask for. A brand's own role is
// a field of its record, which POST /admin/firestore writes
const ROLES = ['admin', 'betaTester', 'developer', 'blogger'];

/**
 * One account: its row of the list, and its whole record, each secret in it null. An anonymous
 * visitor has a sign-in and no record.
 *
 * @param {object} omega - The Omega instance
 * @param {object} by - Which account
 * @param {string} [by.uid] - By its uid, which wins
 * @param {string} [by.email] - By its address, whatever its case
 * @returns {Promise<object|null>} The row with `record`, or null when neither a sign-in nor a record is there
 */
async function readAccount(omega, { uid, email = '' }) {
  const address = email.toLowerCase();
  const found = uid || (await accountByEmail(omega.firebase.admin, address))?.id;
  const [auth] = await authRecordsOf(omega, [found ? { uid: found } : { email: address }]).catch(noneIfImpossible);
  const id = found || auth?.uid;
  const record = id ? (await omega.utilities.getRecord('users', id))?.data() : null;

  return auth || record
    ? { ...rowOf(id, record || {}, auth), record: record ? withoutSecrets(record) : null }
    : null;
}

/**
 * The Auth record of each account that has one.
 *
 * @param {object} omega - The Omega instance
 * @param {object[]} identifiers - Each `{ uid }` or `{ email }`, 100 at most
 * @returns {Promise<object[]>} Firebase's own records, in no order
 */
async function authRecordsOf(omega, identifiers) {
  const { users } = await omega.firebase.admin.auth().getUsers(identifiers);

  return users;
}

/** For its catch: Firebase refuses a uid or an address no account can have, so nobody has it. */
function noneIfImpossible(e) {
  if (`${e.code}`.startsWith('auth/invalid-')) return [];
  throw e;
}

/**
 * An account as the list answers it.
 *
 * @param {string} uid - The account
 * @param {object} stored - Its record, `{}` when it has none
 * @param {object} [auth] - Its Auth record
 * @returns {object}
 */
function rowOf(uid, stored, auth) {
  return {
    uid,
    email: stored.auth?.email || auth?.email || null,
    created: stored.metadata?.created?.timestamp || auth?.metadata?.creationTime || null,
    plan: stored.subscription?.product?.id || 'basic',
    subscriptionStatus: stored.subscription?.status || null,
    charged: isCharged(stored.subscription),
    roles: stored.roles || {},
    // The auth-record join
    auth: auth
      ? {
        disabled: auth.disabled === true,
        emailVerified: auth.emailVerified === true,
        lastSignIn: auth.metadata?.lastSignInTime || null,
        providers: (auth.providerData || []).map((p) => p.providerId),
      }
      : null,
  };
}

module.exports = { ROLES, readAccount, authRecordsOf, rowOf };
