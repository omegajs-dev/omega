/**
 * The seed table: every persona group joined in declaration order, the Google
 * picker personas beside it, and the one merge with a project's own accounts
 * that every seed surface reads, resolved into full account definitions.
 */

const { resolveSeededSubscription } = require('./persona-subscription.js');
const { USAGE_SPREAD, resolveSeededUsage } = require('./persona-usage.js');
const { seededProfile, fillMissing } = require('./persona-profile.js');
const { buildReferralFixtures, buildInboundReferral } = require('./persona-referrals.js');
const { STATIC_ACCOUNTS } = require('./static-accounts.js');
const { SIGNUP_ACCOUNTS } = require('./signup-accounts.js');
const { PAYMENT_JOURNEY_ACCOUNTS } = require('./payment-journey-accounts.js');
const { PAYMENT_VALIDATION_ACCOUNTS } = require('./payment-validation-accounts.js');
const { MACHINERY_ACCOUNTS } = require('./machinery-accounts.js');
const { MARKETING_ACCOUNTS } = require('./marketing-accounts.js');
const { FLOWS_ACCOUNTS } = require('./flows-accounts.js');

/**
 * Journey test accounts - for testing subscription/payment flows
 * These accounts transition through states via webhook tests
 */
const JOURNEY_ACCOUNTS = {
  ...SIGNUP_ACCOUNTS,
  ...PAYMENT_JOURNEY_ACCOUNTS,
  ...PAYMENT_VALIDATION_ACCOUNTS,
  ...MACHINERY_ACCOUNTS,
  ...MARKETING_ACCOUNTS,
  ...FLOWS_ACCOUNTS,
};

/**
 * Google picker personas: the Auth emulator's "Sign in with Google" picker lists
 * only accounts whose auth record carries a google.com provider. IMPORT-ONLY
 * (importUsers with providerData; the emulator refuses imports over an existing
 * uid, so they never go through createAccount), then signed up like every standing
 * persona. Not part of TEST_ACCOUNTS: they exist for the picker, not
 * API-credentialed flows.
 */
const GOOGLE_ACCOUNTS = {
  'google-one': {
    id: 'google-one',
    uid: '_test-google-one',
    email: '_test.google.one@{domain}',
    name: 'Google One',
  },
  'google-two': {
    id: 'google-two',
    uid: '_test-google-two',
    email: '_test.google.two@{domain}',
    name: 'Google Two',
  },
};

/**
 * All test accounts combined
 */
const TEST_ACCOUNTS = {
  ...STATIC_ACCOUNTS,
  ...JOURNEY_ACCOUNTS,
};

/**
 * The whole seed TABLE: the framework's own accounts, then the project's, in
 * declaration order. The one merge every seed surface reads, so a project
 * persona reaches all of them or none of them.
 * @param {object} [extraAccounts] - Project-defined accounts from test/_init.js,
 *   keyed by id. A project account may override a built-in one by reusing its key.
 * @returns {object} The merged table, keyed by account id
 */
function getAccountTable(extraAccounts) {
  return { ...TEST_ACCOUNTS, ...(extraAccounts || {}) };
}

/**
 * Get all test account definitions with resolved emails and dynamic product IDs
 * @param {string} domain - Domain for email addresses (e.g., 'itwcreativeworks.com')
 * @param {object} [config] - @omega.js/backend config (resolves the first paid product)
 * @param {object} [extraAccounts] - Project-defined accounts from test/_init.js,
 *   keyed by id, each `{ id, uid, email, properties }`. Merged after the built-in
 *   accounts; a project account may override a built-in one by reusing its key.
 * @returns {object} Account definitions with resolved emails, and how each is made (howMade)
 */
function getAccountDefinitions(domain, config, extraAccounts) {
  const accounts = {};

  const all = getAccountTable(extraAccounts);

  for (const [key, account] of Object.entries(all)) {
    const properties = JSON.parse(JSON.stringify(account.properties || {}));
    const { uid, id } = account;
    const email = (account.email || '').replace('{domain}', domain);

    // Signing up is what the suites of these test, so the seed leaves them at the start of it
    if (SIGNUP_ACCOUNTS[key]) {
      accounts[key] = { id, uid, email, ...howMade(key), properties };
      continue;
    }

    // Resolve the seeded subscription against the brand catalog: the real paid
    // product, and (for a persona that bought one) its price, cadence and the
    // end of the cycle it is being billed on.
    if (properties.subscription) {
      properties.subscription = resolveSeededSubscription(properties.subscription, config);
    }

    // The usage persona's spread: one state per counted feature the
    // brand's own catalog defines, priced by the plan it just resolved to.
    if (properties.usage === USAGE_SPREAD) {
      properties.usage = resolveSeededUsage(properties.subscription, config);
    }

    // Every persona is a FULL account, journey ones included: account creation
    // fills only the schema's SHAPE. The profile is DERIVED from the key, so it
    // is the same on every boot, and anything a persona names for itself wins.
    fillMissing(properties, seededProfile(key, domain));

    // The people this persona referred. Resolved HERE rather than typed
    // into the definition because a referral records the referred account's
    // UID, and only the assembled table knows what those are.
    const referrals = buildReferralFixtures(key, all);

    if (referrals) {
      properties.affiliate = { ...(properties.affiliate || {}), referrals };
    }

    // And the other half of that referral: the attribution the signup
    // wrote onto the account that came IN through the link. Resolved here for
    // the same reason: only the assembled table knows the referrer's code and
    // the stamp its record for this account carries.
    const referredBy = buildInboundReferral(key, all, domain);

    if (referredBy) {
      properties.attribution = { ...(properties.attribution || {}), affiliate: referredBy };
    }

    accounts[key] = { id, uid, email, ...howMade(key), properties };
  }

  return accounts;
}

/**
 * How the seed makes an account (account-create.js): `kind`, who `omega.createAccount()` is
 * told it is for, and `signsUp`, whether it then goes through a real sign-up.
 *
 * The standing personas are people, so they sign up as a person does. The rest, a project's
 * own among them, only need to be whole: a service is, at once, and gets no mail.
 */
function howMade(key) {
  if (STATIC_ACCOUNTS[key]) {
    return { kind: 'person', signsUp: true };
  }

  return { kind: SIGNUP_ACCOUNTS[key] ? 'person' : 'service', signsUp: false };
}

/**
 * The Google picker personas as the seed makes them: people who signed up, under the name
 * their Google account gives them.
 * @param {string} domain - Domain for email addresses
 * @returns {object} Definitions with resolved emails, keyed by id
 */
function getGoogleDefinitions(domain) {
  return Object.fromEntries(Object.entries(GOOGLE_ACCOUNTS).map(([key, account]) => {
    const [first, last] = account.name.split(' ');

    return [key, {
      ...account,
      email: account.email.replace('{domain}', domain),
      kind: 'person',
      signsUp: true,
      properties: fillMissing({ personal: { name: { first, last } } }, seededProfile(key, domain)),
    }];
  }));
}

module.exports = {
  STATIC_ACCOUNTS,
  JOURNEY_ACCOUNTS,
  GOOGLE_ACCOUNTS,
  TEST_ACCOUNTS,
  getAccountTable,
  getAccountDefinitions,
  getGoogleDefinitions,
};
