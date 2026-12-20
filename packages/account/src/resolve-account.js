/**
 * resolveAccount: the ONE document resolution, shared by the User class and
 * every caller that still wants the plain resolved object.
 *
 * resolveAccount(data, options):
 *   options.generators: { uuid, randomId, apiKey } value generators for the
 *     '$uuid'/'$randomId'/'$apiKey' schema tokens. The backend injects real ones; the
 *     frontend passes none and those fields resolve to null.
 *   options.user: optional auth-user overlay ({ uid, email }): fills
 *     account.auth identity when the doc doesn't carry it.
 */
const USER_SCHEMA = require('./schema.js');
const { resolve } = require('./engine.js');
const { stamp } = require('./stamp.js');

function resolveAccount(data, options) {
  options = options || {};

  const now = stamp();
  const epoch = stamp(0);
  const ctx = {
    generators: options.generators || {},
    now: now.timestamp,
    nowUNIX: now.timestampUNIX,
    oldDate: epoch.timestamp,
    oldDateUNIX: epoch.timestampUNIX,
  };

  const account = resolve(USER_SCHEMA, data || {}, ctx);

  // Auth-user overlay (frontend semantic): identity from the signed-in Firebase
  // user when the stored doc doesn't already carry it
  if (options.user) {
    account.auth.uid = account.auth.uid || options.user.uid || null;
    account.auth.email = account.auth.email || options.user.email || null;
  }

  return account;
}

module.exports = resolveAccount;
