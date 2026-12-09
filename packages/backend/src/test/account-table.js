/**
 * The seed table: every persona group joined in declaration order, the Google
 * picker personas beside it, and the one merge with a project's own accounts
 * that every seed surface reads, resolved into full account definitions.
 */

const { resolveSeededSubscription } = require('./persona-subscription.js');
const { USAGE_SPREAD, resolveSeededUsage } = require('./persona-usage.js');
const { seededProfile, fillMissing } = require('./persona-profile.js');
const { buildReferralFixtures, buildInboundReferral } = require('./persona-referrals.js');
const { seededConsent } = require('./persona-consent.js');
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
 * uid, so they never go through createAccount), with NO user doc at seed time:
 * the first popup sign-in fires auth:on-create like a production Google user.
 * Not part of TEST_ACCOUNTS: they exist for the picker, not API-credentialed flows.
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
 * @returns {object} Account definitions with resolved emails
 */
function getAccountDefinitions(domain, config, extraAccounts) {
  const accounts = {};

  const all = getAccountTable(extraAccounts);

  for (const [key, account] of Object.entries(all)) {
    const properties = JSON.parse(JSON.stringify(account.properties || {}));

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

    // STATIC personas are ESTABLISHED users, signup-processed with granted legal
    // consent (source 'seed'), so the frontend consent guard accepts every auth
    // flow. JOURNEY accounts stay untouched: their tests exercise the signup
    // pipeline and seed their own flag/consent states.
    if (STATIC_ACCOUNTS[key]) {
      properties.flags = { signupProcessed: true, ...(properties.flags || {}) };
      properties.consent = properties.consent || seededConsent();
    }

    accounts[key] = {
      id: account.id,
      uid: account.uid,
      email: (account.email || '').replace('{domain}', domain),
      properties,
    };
  }

  return accounts;
}

module.exports = {
  STATIC_ACCOUNTS,
  JOURNEY_ACCOUNTS,
  GOOGLE_ACCOUNTS,
  TEST_ACCOUNTS,
  getAccountTable,
  getAccountDefinitions,
};
