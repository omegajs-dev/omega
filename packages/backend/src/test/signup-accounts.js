/**
 * The signup suites' accounts: every account a signup suite signs up. The seed makes each a
 * person and nothing more, neither agreed nor finished, since signing up is the act under
 * test. account-table.js seeds them first among its journey accounts.
 */

const SIGNUP_ACCOUNTS = {
  // The two `consent-*` allow-accounts keep the `_test.allow_*` prefix so the
  // EXTENDED-mode lifecycle test can round-trip SendGrid + Beehiiv (it
  // establishes its own consent state, so no seed is needed).
  'consent-granted': {
    id: 'consent-granted',
    uid: '_test-allow-consent-granted',
    email: '_test.allow_consent-granted@{domain}',
  },
  'consent-declined': {
    id: 'consent-declined',
    uid: '_test-allow-consent-declined',
    email: '_test.allow_consent-declined@{domain}',
  },
  'consent-missing': {
    id: 'consent-missing',
    uid: '_test-consent-missing',
    email: '_test.consent-missing@{domain}',
  },
  // Proves the never-downgrade guard: the test seeds this account's doc with already-
  // granted consent, then sends a request without it and asserts the grant is
  // preserved. Dedicated account so the seeded state is isolated.
  'consent-preserve': {
    id: 'consent-preserve',
    uid: '_test-consent-preserve',
    email: '_test.consent-preserve@{domain}',
  },
  // Proves the browser's request touches its own fields alone: the test seeds this account's
  // doc with real values (paid subscription, admin role, a custom non-schema field) and a
  // partial attribution, and asserts they stay while the browser's part lands beside them.
  'signup-merge': {
    id: 'signup-merge',
    uid: '_test-signup-merge',
    email: '_test.signup-merge@{domain}',
  },
  'signup-referred': {
    id: 'signup-referred',
    uid: '_test-signup-referred',
    email: '_test.signup-referred@{domain}',
  },
  'signup-referred-invalid': {
    id: 'signup-referred-invalid',
    uid: '_test-signup-referred-invalid',
    email: '_test.signup-referred-invalid@{domain}',
  },
  // Signs up so the four onboarding emails can be read back out of the
  // testing-mode capture and the queue: its own account, because the
  // signup is the act under test and no other suite may have spent it.
  'signup-emails': {
    id: 'signup-emails',
    uid: '_test-signup-emails',
    email: '_test.signup-emails@{domain}',
  },
  'signup-referred-disposable': {
    id: 'signup-referred-disposable',
    uid: '_test-signup-referred-disposable',
    email: '_test.signup-referred-disposable@mailinator.com',
  },
};

module.exports = { SIGNUP_ACCOUNTS };
