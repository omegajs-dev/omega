/**
 * The flows lane's billing journeys: test/e2e/flows.serial.test.js drives a REAL browser
 * through upgrade, cancel, a declined renewal and a trial, one DEDICATED persona
 * per journey, shared with no other journey or lane. Unlike every other journey
 * account they are ESTABLISHED users (signup-processed, legal consent granted):
 * the frontend consent guard signs a processed-but-unconsented doc out on its
 * NEXT page load, and a browser journey spans several. account-table.js seeds
 * them last among its journey accounts.
 */

const { getCycleExpires, getPastExpires } = require('./persona-dates.js');
const { seededConsent } = require('./persona-consent.js');

const FLOWS_ACCOUNTS = {
  // Trial-INELIGIBLE by design, since it proves the DIRECT paid path. Eligibility
  // is a query on payments-orders (owner == uid, type == 'subscription'), so the
  // lane stands `orderId` up as a lapsed purchase beside this seed: subscribed two
  // years ago, the term ran out a year ago, back on basic.
  'journey-flows-upgrade': {
    id: 'journey-flows-upgrade',
    uid: '_test-journey-flows-upgrade',
    email: '_test.journey-flows-upgrade@{domain}',
    palette: 'Journey: Upgrade',
    properties: {
      roles: {},
      subscription: {
        product: { id: 'basic' },
        status: 'cancelled',
        expires: getPastExpires(),
        cancellation: { pending: false },
        payment: { provider: 'test', resourceId: 'sub_test_journey_flows_upgrade', orderId: '_test-order-journey-flows-upgrade', startDate: getPastExpires(2) },
      },
      personal: { name: { first: 'Jules', last: 'Upgrade' } },
      flags: { signupProcessed: true },
      consent: seededConsent(),
    },
  },
  // The one journey that starts PAID: the cancel route needs an active paid
  // subscription older than 24 hours with provider details, so the start state is
  // seeded rather than bought. `orderId` names the purchase record the lane
  // stands up, which the test cancel provider reads the product id off.
  'journey-flows-cancel': {
    id: 'journey-flows-cancel',
    uid: '_test-journey-flows-cancel',
    email: '_test.journey-flows-cancel@{domain}',
    palette: 'Journey: Cancel',
    properties: {
      roles: {},
      subscription: {
        product: { id: 'premium' },
        status: 'active',
        expires: getCycleExpires(),
        cancellation: { pending: false },
        payment: { provider: 'test', resourceId: 'sub_test_journey_flows_cancel', orderId: '_test-order-journey-flows-cancel', startDate: getPastExpires() },
      },
      personal: { name: { first: 'Kit', last: 'Cancel' } },
      flags: { signupProcessed: true },
      consent: seededConsent(),
    },
  },
  // Trial-INELIGIBLE the same way: a declined RENEWAL is a PAYER's event, so its
  // checkout must land a paid subscription, not a trial. Same lapsed-history
  // shape as the upgrade persona, with its own order (eligibility is per-owner).
  'journey-flows-failure': {
    id: 'journey-flows-failure',
    uid: '_test-journey-flows-failure',
    email: '_test.journey-flows-failure@{domain}',
    palette: 'Journey: Failure',
    properties: {
      roles: {},
      subscription: {
        product: { id: 'basic' },
        status: 'cancelled',
        expires: getPastExpires(),
        cancellation: { pending: false },
        payment: { provider: 'test', resourceId: 'sub_test_journey_flows_failure', orderId: '_test-order-journey-flows-failure', startDate: getPastExpires(2) },
      },
      personal: { name: { first: 'Robin', last: 'Failure' } },
      flags: { signupProcessed: true },
      consent: seededConsent(),
    },
  },
  'journey-flows-trial': {
    id: 'journey-flows-trial',
    uid: '_test-journey-flows-trial',
    email: '_test.journey-flows-trial@{domain}',
    palette: 'Journey: Trial',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Quinn', last: 'Trial' } },
      flags: { signupProcessed: true },
      consent: seededConsent(),
    },
  },
};

module.exports = { FLOWS_ACCOUNTS };
