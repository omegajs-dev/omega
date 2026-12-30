/**
 * @omega.js/account: the one home of the OMEGA account, and of how a target holds the account
 * of whoever is signed in. The schema and its resolver (schema.js, resolve-account.js), then:
 *   user.js: the account as a class; subscription.js: what is paid for or given, and until when.
 *   new-account.js: the record an account is born with; profile.js: a sign-in's name and picture.
 *   account-holder.js: the signed-in account of a target and its listeners.
 *   session-user.js, fetch-account.js: who is signed in, and their account over the backend.
 *   saved-account.js: the copy a target keeps of it, and a record without its secrets.
 *   features.js: what a plan counts and allows; disabled-account.js: the words of one turned off.
 */
const USER_SCHEMA = require('./schema.js');
const resolveAccount = require('./resolve-account.js');
const { FREE_PLAN, resolveSubscription, renewalDate, isCharged, givenPlan } = require('./subscription.js');
const User = require('./user.js');
const { AccountHolder, COUNTER_KEYS } = require('./account-holder.js');
const { withoutSecrets, savedAccount, holdsRecord, restoreAccount, SAVED_KEY } = require('./saved-account.js');
const { fetchAccount } = require('./fetch-account.js');
const { sessionUser } = require('./session-user.js');
const { resolveProfile, identityOf } = require('./profile.js');
const { newAccount, ACCOUNT_KINDS } = require('./new-account.js');
const { ACCOUNT_DISABLED } = require('./disabled-account.js');
const features = require('./features.js');

module.exports = {
  USER_SCHEMA,
  User,
  AccountHolder,
  COUNTER_KEYS,
  withoutSecrets,
  savedAccount,
  holdsRecord,
  restoreAccount,
  SAVED_KEY,
  fetchAccount,
  sessionUser,
  resolveProfile,
  identityOf,
  resolveAccount,
  FREE_PLAN,
  resolveSubscription,
  renewalDate,
  isCharged,
  givenPlan,
  newAccount,
  ACCOUNT_KINDS,
  ACCOUNT_DISABLED,
  ...features,
};
