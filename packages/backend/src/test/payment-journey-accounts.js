/**
 * The payment journeys' accounts and the checkout suites' purchasers: each
 * starts free and is driven through its own subscription states by the suite
 * that owns it. account-table.js seeds them among its journey accounts.
 */

const PAYMENT_JOURNEY_ACCOUNTS = {
  'journey-payments-upgrade': {
    id: 'journey-payments-upgrade',
    uid: '_test-journey-payments-upgrade',
    email: '_test.journey-payments-upgrade@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Jordan', last: 'Upgrade' } },
    },
  },
  'journey-payments-cancel': {
    id: 'journey-payments-cancel',
    uid: '_test-journey-payments-cancel',
    email: '_test.journey-payments-cancel@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Casey', last: 'Cancel' } },
    },
  },
  'journey-payments-suspend': {
    id: 'journey-payments-suspend',
    uid: '_test-journey-payments-suspend',
    email: '_test.journey-payments-suspend@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Sam', last: 'Suspend' } },
    },
  },
  'journey-payments-trial': {
    id: 'journey-payments-trial',
    uid: '_test-journey-payments-trial',
    email: '_test.journey-payments-trial@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Taylor', last: 'Trial' } },
    },
  },
  'journey-payments-trial-cancel': {
    id: 'journey-payments-trial-cancel',
    uid: '_test-journey-payments-trial-cancel',
    email: '_test.journey-payments-trial-cancel@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Morgan', last: 'Trial' } },
    },
  },
  'journey-payments-failure': {
    id: 'journey-payments-failure',
    uid: '_test-journey-payments-failure',
    email: '_test.journey-payments-failure@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Riley', last: 'Failure' } },
    },
  },
  'journey-payments-decline': {
    id: 'journey-payments-decline',
    uid: '_test-journey-payments-decline',
    email: '_test.journey-payments-decline@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Dana', last: 'Decline' } },
    },
  },
  'journey-payments-plan-change': {
    id: 'journey-payments-plan-change',
    uid: '_test-journey-payments-plan-change',
    email: '_test.journey-payments-plan-change@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Avery', last: 'Planchg' } },
    },
  },
  'journey-payments-one-time': {
    id: 'journey-payments-one-time',
    uid: '_test-journey-payments-one-time',
    email: '_test.journey-payments-one-time@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'journey-payments-intent': {
    id: 'journey-payments-intent',
    uid: '_test-journey-payments-intent',
    email: '_test.journey-payments-intent@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'journey-payments-cancel-route': {
    id: 'journey-payments-cancel-route',
    uid: '_test-journey-payments-cancel-route',
    email: '_test.journey-payments-cancel-route@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'route-cancel-success': {
    id: 'route-cancel-success',
    uid: '_test-route-cancel-success',
    email: '_test.route-cancel-success@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'route-winback-success': {
    id: 'route-winback-success',
    uid: '_test-route-winback-success',
    email: '_test.route-winback-success@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'journey-payments-portal-route': {
    id: 'journey-payments-portal-route',
    uid: '_test-journey-payments-portal-route',
    email: '_test.journey-payments-portal-route@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'journey-payments-intent-discount': {
    id: 'journey-payments-intent-discount',
    uid: '_test-journey-payments-intent-discount',
    email: '_test.journey-payments-intent-discount@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Drew', last: 'Discount' } },
    },
  },
  'intent-discount-validation': {
    id: 'intent-discount-validation',
    uid: '_test-intent-discount-validation',
    email: '_test.intent-discount-validation@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  // The discount-amounts suite's purchasers, one per case: every case there BUYS
  // a subscription, and the checkout guard refuses a caller who already holds
  // one, so the cases cannot share an account.
  'intent-discount-percent-url': {
    id: 'intent-discount-percent-url',
    uid: '_test-intent-discount-percent-url',
    email: '_test.intent-discount-percent-url@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'intent-discount-percent-payload': {
    id: 'intent-discount-percent-payload',
    uid: '_test-intent-discount-percent-payload',
    email: '_test.intent-discount-percent-payload@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'intent-discount-percent-invoice': {
    id: 'intent-discount-percent-invoice',
    uid: '_test-intent-discount-percent-invoice',
    email: '_test.intent-discount-percent-invoice@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'intent-discount-one-time': {
    id: 'intent-discount-one-time',
    uid: '_test-intent-discount-one-time',
    email: '_test.intent-discount-one-time@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'intent-discount-none': {
    id: 'intent-discount-none',
    uid: '_test-intent-discount-none',
    email: '_test.intent-discount-none@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'intent-discount-trial': {
    id: 'intent-discount-trial',
    uid: '_test-intent-discount-trial',
    email: '_test.intent-discount-trial@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'intent-discount-amount-url': {
    id: 'intent-discount-amount-url',
    uid: '_test-intent-discount-amount-url',
    email: '_test.intent-discount-amount-url@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'intent-discount-amount-payload': {
    id: 'intent-discount-amount-payload',
    uid: '_test-intent-discount-amount-payload',
    email: '_test.intent-discount-amount-payload@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'intent-discount-amount-trial': {
    id: 'intent-discount-amount-trial',
    uid: '_test-intent-discount-amount-trial',
    email: '_test.intent-discount-amount-trial@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  // The zero-total refusal's purchaser. This case is REFUSED before any provider
  // runs, so it buys nothing; it still needs an account of its own, because the
  // route reads a real auth user and user doc before it looks at the price.
  'intent-discount-zero-total': {
    id: 'intent-discount-zero-total',
    uid: '_test-intent-discount-zero-total',
    email: '_test.intent-discount-zero-total@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'journey-payments-intent-attribution': {
    id: 'journey-payments-intent-attribution',
    uid: '_test-journey-payments-intent-attribution',
    email: '_test.journey-payments-intent-attribution@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  'journey-payments-intent-trial': {
    id: 'journey-payments-intent-trial',
    uid: '_test-journey-payments-intent-trial',
    email: '_test.journey-payments-intent-trial@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
};

module.exports = { PAYMENT_JOURNEY_ACCOUNTS };
