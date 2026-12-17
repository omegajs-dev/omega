/**
 * Suite-exclusive machinery: the healthy accounts each suite drives, declared
 * here rather than minted mid-test, so everything exists up front with both
 * halves in sync (auth user + doc). Each is named for its suite, carries no
 * palette label, and starts free. Deliberately BROKEN states stay out: the guard
 * suites that need half a pair build it themselves. account-table.js seeds them
 * among its journey accounts.
 */

const { getCycleExpires, getPastExpires } = require('./persona-dates.js');
const { getTestPayment } = require('./persona-subscription.js');

const MACHINERY_ACCOUNTS = {
  'journey-payments-winback': {
    id: 'journey-payments-winback',
    uid: '_test-journey-payments-winback',
    email: '_test.journey-payments-winback@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Wren', last: 'Winback' } },
    },
  },
  'journey-payments-winback-decline': {
    id: 'journey-payments-winback-decline',
    uid: '_test-journey-payments-winback-decline',
    email: '_test.journey-payments-winback-decline@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Wade', last: 'Decline' } },
    },
  },
  'journey-payments-plan-switch': {
    id: 'journey-payments-plan-switch',
    uid: '_test-journey-payments-plan-switch',
    email: '_test.journey-payments-plan-switch@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Sasha', last: 'Switch' } },
    },
  },
  'journey-payments-plan-switch-trial': {
    id: 'journey-payments-plan-switch-trial',
    uid: '_test-journey-payments-plan-switch-trial',
    email: '_test.journey-payments-plan-switch-trial@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Sage', last: 'Switch' } },
    },
  },
  'journey-payments-uncancel': {
    id: 'journey-payments-uncancel',
    uid: '_test-journey-payments-uncancel',
    email: '_test.journey-payments-uncancel@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Uma', last: 'Uncancel' } },
    },
  },
  'journey-payments-abandoned': {
    id: 'journey-payments-abandoned',
    uid: '_test-journey-payments-abandoned',
    email: '_test.journey-payments-abandoned@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Avery', last: 'Abandon' } },
    },
  },
  'journey-payments-dispute': {
    id: 'journey-payments-dispute',
    uid: '_test-journey-payments-dispute',
    email: '_test.journey-payments-dispute@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Dana', last: 'Dispute' } },
    },
  },
  // The two webhook suites DELETE this doc first: the pipeline writes a doc from
  // scratch only for a uid with an auth user, the half the seed owns. The
  // chargebee suite proves the opposite half: with the provider unreachable,
  // nothing recreates the doc at all.
  'webhook-chargebee-unreachable': {
    id: 'webhook-chargebee-unreachable',
    uid: '_test-webhook-chargebee-unreachable',
    email: '_test.webhook-chargebee-unreachable@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'webhook-retry-sweep': {
    id: 'webhook-retry-sweep',
    uid: '_test-webhook-retry-sweep',
    email: '_test.webhook-retry-sweep@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'webhook-dedup-race': {
    id: 'webhook-dedup-race',
    uid: '_test-webhook-dedup-race',
    email: '_test.webhook-dedup-race@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'webhook-endpoint': {
    id: 'webhook-endpoint',
    uid: '_test-webhook-endpoint',
    email: '_test.webhook-endpoint@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  // Dedicated accounts for user resolve tests: must not be reused by other tests
  'resolve-premium-active': {
    id: 'resolve-premium-active',
    uid: '_test-resolve-premium-active',
    email: '_test.resolve-premium-active@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium' }, status: 'active', expires: getCycleExpires(), cancellation: { pending: false }, payment: getTestPayment('resolve-premium-active') },
    },
  },
  'resolve-premium-expired': {
    id: 'resolve-premium-expired',
    uid: '_test-resolve-premium-expired',
    email: '_test.resolve-premium-expired@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium' }, status: 'cancelled', expires: getPastExpires(), cancellation: { pending: false }, payment: getTestPayment('resolve-premium-expired', { startDate: getPastExpires(2) }) },
    },
  },
};

module.exports = { MACHINERY_ACCOUNTS };
