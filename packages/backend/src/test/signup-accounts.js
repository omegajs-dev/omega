/**
 * The signup suites' accounts: every account a signup suite signs up. They are
 * journey accounts, not static: a static seed stamps flags.signupProcessed and
 * consent, which 400s the very signup they exist to exercise. account-table.js
 * seeds them first among its journey accounts.
 */

const SIGNUP_ACCOUNTS = {
  // The two `consent-*` allow-accounts keep the `_test.allow_*` prefix so the
  // EXTENDED-mode lifecycle test can round-trip SendGrid + Beehiiv (it
  // establishes its own consent state, so no seed is needed).
  'consent-granted': {
    id: 'consent-granted',
    uid: '_test-allow-consent-granted',
    email: '_test.allow_consent-granted@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'consent-declined': {
    id: 'consent-declined',
    uid: '_test-allow-consent-declined',
    email: '_test.allow_consent-declined@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'consent-missing': {
    id: 'consent-missing',
    uid: '_test-consent-missing',
    email: '_test.consent-missing@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  // Proves the never-downgrade guard: the test seeds this account's doc with already-
  // granted consent, then re-fires /user/signup with an empty consent payload and asserts the
  // grant is preserved (not flipped to revoked). Dedicated account so the seeded state is isolated.
  'consent-preserve': {
    id: 'consent-preserve',
    uid: '_test-consent-preserve',
    email: '_test.consent-preserve@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  // Proves buildUserRecord's layered deep-merge: the test seeds this account's doc with
  // real values (api keys, paid subscription, admin role, a custom non-schema field) + a partial
  // attribution, fires /user/signup, and asserts the merge PRESERVES those real/custom values
  // while still filling every schema leaf and applying the signup data on top.
  'signup-merge': {
    id: 'signup-merge',
    uid: '_test-signup-merge',
    email: '_test.signup-merge@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'signup-referred': {
    id: 'signup-referred',
    uid: '_test-signup-referred',
    email: '_test.signup-referred@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'signup-referred-invalid': {
    id: 'signup-referred-invalid',
    uid: '_test-signup-referred-invalid',
    email: '_test.signup-referred-invalid@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  // Signs up so the four onboarding emails can be read back out of the
  // testing-mode capture and the queue: its own account, because the
  // signup is the act under test and no other suite may have spent it.
  'signup-emails': {
    id: 'signup-emails',
    uid: '_test-signup-emails',
    email: '_test.signup-emails@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'signup-referred-disposable': {
    id: 'signup-referred-disposable',
    uid: '_test-signup-referred-disposable',
    email: '_test.signup-referred-disposable@mailinator.com',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
};

module.exports = { SIGNUP_ACCOUNTS };
