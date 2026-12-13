/**
 * The marketing journeys' own personas: each suite that writes consent.marketing
 * gets an account of its own, since revoked consent persists for the rest of the
 * run and trips the email library's consent gate on every later sync of that
 * account. account-table.js seeds them among its journey accounts.
 */

const MARKETING_ACCOUNTS = {
  // The SendGrid/Beehiiv revoke-event tests (test/routes/marketing/webhook) write
  // consent.marketing.status='revoked' to this account again and again.
  'journey-webhook-revoke': {
    id: 'journey-webhook-revoke',
    uid: '_test-journey-webhook-revoke',
    email: '_test.journey-webhook-revoke@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Webb', last: 'Revoke' } },
    },
  },
  // The live-provider sync round-trip (test/email/marketing/contact-lifecycle, extended mode
  // only). The `_test.allow_*` prefix bypasses the `_test.*` marketing block so sync()
  // reaches real SendGrid/Beehiiv; the suite's cleanup DELETE mirrors revoked consent
  // here, never onto the shared `consent-granted` sentinel.
  'journey-marketing-sync': {
    id: 'journey-marketing-sync',
    uid: '_test-journey-marketing-sync',
    email: '_test.allow_journey-marketing-sync@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Lifecycle', last: 'Sync' } },
    },
  },
  // The account-page consent toggle (test/routes/marketing/email-preferences): its
  // authenticated cases revoke then grant consent.marketing.
  'journey-email-preferences': {
    id: 'journey-email-preferences',
    uid: '_test-journey-email-preferences',
    email: '_test.journey-email-preferences@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Toggle', last: 'Preferences' } },
    },
  },
};

module.exports = { MARKETING_ACCOUNTS };
