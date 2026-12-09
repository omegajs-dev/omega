/**
 * The cancel, portal and refund routes' validation accounts, each seeded in the
 * one distinct subscription state its guard refuses, then the refund and
 * webhook-resolution journeys. account-table.js seeds them among its journey
 * accounts.
 */

const { getCycleExpires, getPastExpires, getDaysAgo } = require('./persona-dates.js');

const PAYMENT_VALIDATION_ACCOUNTS = {
  // Dedicated accounts for cancel validation tests: each needs a distinct, non-conflicting subscription state
  'cancel-no-provider': {
    id: 'cancel-no-provider',
    uid: '_test-cancel-no-provider',
    email: '_test.cancel-no-provider@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium', name: 'Premium' }, status: 'active', expires: getCycleExpires(), cancellation: { pending: false }, payment: { provider: null, resourceId: null } },
    },
  },
  'cancel-already-pending': {
    id: 'cancel-already-pending',
    uid: '_test-cancel-already-pending',
    email: '_test.cancel-already-pending@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium', name: 'Premium' }, status: 'active', expires: getCycleExpires(), cancellation: { pending: true }, payment: { provider: 'stripe', resourceId: 'sub_test_fake' } },
    },
  },
  'cancel-unknown-provider': {
    id: 'cancel-unknown-provider',
    uid: '_test-cancel-unknown-provider',
    email: '_test.cancel-unknown-provider@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium', name: 'Premium' }, status: 'active', expires: getCycleExpires(), cancellation: { pending: false }, payment: { provider: 'unknown-provider', resourceId: 'sub_test_fake' } },
    },
  },
  'cancel-too-young': {
    id: 'cancel-too-young',
    uid: '_test-cancel-too-young',
    email: '_test.cancel-too-young@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium', name: 'Premium' }, status: 'active', expires: getCycleExpires(), cancellation: { pending: false }, payment: { provider: 'test', resourceId: 'sub_test_fake', startDate: { timestamp: new Date().toISOString(), timestampUNIX: Math.floor(Date.now() / 1000) } } },
    },
  },
  'cancel-suspended': {
    id: 'cancel-suspended',
    uid: '_test-cancel-suspended',
    email: '_test.cancel-suspended@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium', name: 'Premium' }, status: 'suspended', expires: getPastExpires(), cancellation: { pending: false }, payment: { provider: 'test', resourceId: 'sub_test_suspended', startDate: getPastExpires() } },
    },
  },
  // A paid subscriber whose order doc never existed: payment.orderId stays null,
  // so the cancel provider has to resolve the plan's product from the subscription itself.
  'cancel-no-order': {
    id: 'cancel-no-order',
    uid: '_test-cancel-no-order',
    email: '_test.cancel-no-order@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium', name: 'Premium' }, status: 'active', expires: getCycleExpires(), cancellation: { pending: false }, payment: { provider: 'test', resourceId: 'sub_test_no_order', startDate: getPastExpires() } },
    },
  },
  // Dedicated accounts for portal validation tests
  'portal-no-provider': {
    id: 'portal-no-provider',
    uid: '_test-portal-no-provider',
    email: '_test.portal-no-provider@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium', name: 'Premium' }, status: 'active', expires: getCycleExpires(), payment: { provider: null, resourceId: null } },
    },
  },
  'portal-unknown-provider': {
    id: 'portal-unknown-provider',
    uid: '_test-portal-unknown-provider',
    email: '_test.portal-unknown-provider@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium', name: 'Premium' }, status: 'active', expires: getCycleExpires(), payment: { provider: 'unknown-provider', resourceId: 'sub_test_fake' } },
    },
  },
  // Dedicated accounts for refund validation tests
  'refund-active-no-cancel': {
    id: 'refund-active-no-cancel',
    uid: '_test-refund-active-no-cancel',
    email: '_test.refund-active-no-cancel@{domain}',
    properties: {
      roles: {},
      // A RECENT purchase: this fixture must be refused for having no cancellation,
      // so its payment stays well inside the refund window the guard behind that
      // one would apply.
      subscription: { product: { id: 'premium', name: 'Premium' }, status: 'active', expires: getCycleExpires(), cancellation: { pending: false }, payment: { provider: 'test', resourceId: 'sub_test_fake', startDate: getDaysAgo(3) } },
    },
  },
  'refund-no-provider': {
    id: 'refund-no-provider',
    uid: '_test-refund-no-provider',
    email: '_test.refund-no-provider@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium', name: 'Premium' }, status: 'cancelled', expires: getPastExpires(), cancellation: { pending: false }, payment: { provider: null, resourceId: null } },
    },
  },
  'refund-unknown-provider': {
    id: 'refund-unknown-provider',
    uid: '_test-refund-unknown-provider',
    email: '_test.refund-unknown-provider@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium', name: 'Premium' }, status: 'cancelled', expires: getPastExpires(), cancellation: { pending: false }, payment: { provider: 'unknown-provider', resourceId: 'sub_test_fake' } },
    },
  },
  'refund-expired-payment': {
    id: 'refund-expired-payment',
    uid: '_test-refund-expired-payment',
    email: '_test.refund-expired-payment@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium', name: 'Premium' }, status: 'cancelled', expires: getPastExpires(), cancellation: { pending: false }, payment: { provider: 'test', resourceId: 'sub_test_fake', startDate: getPastExpires() } },
    },
  },
  // A paid subscriber, pending cancellation, whose order doc never existed:
  // payment.orderId stays null, so the refund provider has to resolve the plan's
  // product from the subscription itself.
  'refund-no-order': {
    id: 'refund-no-order',
    uid: '_test-refund-no-order',
    email: '_test.refund-no-order@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium', name: 'Premium' }, status: 'active', expires: getCycleExpires(), cancellation: { pending: true }, payment: { provider: 'test', resourceId: 'sub_test_refund_no_order', startDate: { timestamp: new Date().toISOString(), timestampUNIX: Math.floor(Date.now() / 1000) } } },
    },
  },
  'route-refund-success': {
    id: 'route-refund-success',
    uid: '_test-route-refund-success',
    email: '_test.route-refund-success@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  // Journey: refund webhook transition (charge.refunded fires payment-refunded transition)
  'journey-payments-refund-webhook': {
    id: 'journey-payments-refund-webhook',
    uid: '_test-journey-payments-refund-webhook',
    email: '_test.journey-payments-refund-webhook@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  // Journey: one-time purchase refunded end-to-end (buy with the test provider, refund it)
  'journey-payments-one-time-refund': {
    id: 'journey-payments-one-time-refund',
    uid: '_test-journey-payments-one-time-refund',
    email: '_test.journey-payments-one-time-refund@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  // Journey: UID resolution fallback (webhook without uid in metadata, resolved from fetched resource)
  'journey-payments-uid-resolution': {
    id: 'journey-payments-uid-resolution',
    uid: '_test-journey-payments-uid-resolution',
    email: '_test.journey-payments-uid-resolution@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  // Journey: legacy product ID resolution (webhook with legacy product ID maps to correct product)
  'journey-payments-legacy-product': {
    id: 'journey-payments-legacy-product',
    uid: '_test-journey-payments-legacy-product',
    email: '_test.journey-payments-legacy-product@{domain}',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
};

module.exports = { PAYMENT_VALIDATION_ACCOUNTS };
