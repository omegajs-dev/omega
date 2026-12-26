/**
 * The static personas: established accounts every seed creates with fixed
 * properties, the lifecycle states QA signs in as, and the sign-in lanes' own
 * personas at the end. account-table.js seeds them before the journey accounts.
 */

const { getCycleExpires, getTrialExpires, getPastExpires, getDaysAgo } = require('./persona-dates.js');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { getTestPayment } = require('./persona-subscription.js');
const { USAGE_SPREAD } = require('./persona-usage.js');
const { LANE_ACCOUNTS } = require('./lane-accounts.js');

/**
 * Static test accounts, always created with fixed properties; the backend and
 * consuming projects both rely on them. Shape: { id, uid, email, palette,
 * properties }. `email` may carry the {domain} placeholder (resolved at runtime);
 * `properties` merges into the user doc once the persona has signed up.
 * `palette` is the label the dev palette's account switcher offers the persona
 * under: this seed is the ONE owner of that roster (routes/test/roster hands it
 * over), so a human-facing persona carries a label and machinery (the fixtures
 * an automated suite drives) carries none and stays off the palette roster.
 * The sign-in lanes' own personas live in lane-accounts.js and join at the end.
 * Premium accounts MUST set a future subscription.expires and status 'active'.
 */
const STATIC_ACCOUNTS = {
  admin: {
    id: 'admin',
    uid: '_test-admin',
    email: '_test.admin@{domain}',
    palette: 'Admin',
    properties: {
      roles: { admin: true },
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Admin', last: 'User' } },
    },
  },
  basic: {
    id: 'basic',
    uid: '_test-basic',
    email: '_test.basic@{domain}',
    palette: 'Basic',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      personal: { name: { first: 'Alex', last: 'Basic' } },
    },
  },
  // The steady-state PAYING subscriber QA signs in as, subscribed a year ago and
  // billed on its current cycle. It carries the whole provider record a real
  // purchase leaves: the billing panel offers its winback pitch only where a
  // provider and resource exist (core/js/pages/dashboard/account/sections/billing.js).
  'premium-active': {
    id: 'premium-active',
    uid: '_test-premium-active',
    email: '_test.premium-active@{domain}',
    palette: 'Premium',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium' }, status: 'active', expires: getCycleExpires(), cancellation: { pending: false }, payment: getTestPayment('premium-active') },
    },
  },
  // Mid-trial: claimed, nothing charged, the term ending when the trial does.
  // Status is `active`, not "trialing": the unified transforms map a provider's
  // trialing status to active (stripe.js resolveStatus), and the trial block
  // carries the fact routes/payments/cancel/_is-trialing.js reads.
  'premium-trialing': {
    id: 'premium-trialing',
    uid: '_test-premium-trialing',
    email: '_test.premium-trialing@{domain}',
    palette: 'Trialing',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium' }, status: 'active', expires: getTrialExpires(), cancellation: { pending: false }, trial: { claimed: true, expires: getTrialExpires(), outcome: null }, payment: getTestPayment('premium-trialing', { startDate: stamp() }) },
    },
  },
  // A former subscriber: bought two years ago, the term ran out a year ago. The
  // purchase record stays behind it, which makes it a WINBACK candidate rather
  // than a stranger, and is what a real lapsed account looks like.
  'premium-expired': {
    id: 'premium-expired',
    uid: '_test-premium-expired',
    email: '_test.premium-expired@{domain}',
    palette: 'Expired',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium' }, status: 'cancelled', expires: getPastExpires(), cancellation: { pending: false }, payment: getTestPayment('premium-expired', { startDate: getPastExpires(2) }) },
    },
  },
  // A subscriber whose renewal card failed: the provider suspended the term it
  // had already dated, and the last thing to write the subscription was the
  // failed invoice (getLastWrite).
  'premium-suspended': {
    id: 'premium-suspended',
    uid: '_test-premium-suspended',
    email: '_test.premium-suspended@{domain}',
    palette: 'Suspended',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium' }, status: 'suspended', expires: getCycleExpires(), cancellation: { pending: false }, payment: getTestPayment('premium-suspended') },
    },
  },
  // Cancellation scheduled: still paid, still served, ending when the term does
  // (resolveSeededSubscription dates `cancellation.date` off that term).
  'premium-cancelling': {
    id: 'premium-cancelling',
    uid: '_test-premium-cancelling',
    email: '_test.premium-cancelling@{domain}',
    palette: 'Cancelling',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium' }, status: 'active', expires: getCycleExpires(), cancellation: { pending: true }, payment: getTestPayment('premium-cancelling') },
    },
  },
  // Post-refund end state: the refund webhook cancels the subscription (the
  // refund itself lives on the ORDER doc), leaving a cancelled test-provider sub.
  // It names NO order: buildOrderFixture writes `requests.refund: null`, which
  // would contradict the one fact this persona carries.
  refunded: {
    id: 'refunded',
    uid: '_test-refunded',
    email: '_test.refunded@{domain}',
    palette: 'Refunded',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium', name: 'Premium' }, status: 'cancelled', expires: getDaysAgo(4), cancellation: { pending: false }, payment: getTestPayment('refunded', { order: false, startDate: getDaysAgo(5) }) },
    },
  },
  // The USAGE persona, the one deliberate exception to one persona, one purpose:
  // its spread lives on DIFFERENT features of one account (untouched, half spent,
  // day cap hit, month cap hit, override credits), each telling one story. The
  // features are the brand catalog's, so a smaller catalog seeds fewer cards.
  'usage-spread': {
    id: 'usage-spread',
    uid: '_test-usage-spread',
    email: '_test.usage-spread@{domain}',
    palette: 'Usage',
    properties: {
      roles: {},
      subscription: { product: { id: 'premium' }, status: 'active', expires: getCycleExpires(), cancellation: { pending: false }, payment: getTestPayment('usage-spread') },
      usage: USAGE_SPREAD,
    },
  },
  delete: {
    id: 'delete',
    uid: '_test-delete',
    email: '_test.delete@{domain}',
    properties: {
      roles: {},
      // Active subscription - deletion should be blocked initially
      subscription: { product: { id: 'premium' }, status: 'active', expires: getCycleExpires(), cancellation: { pending: false }, payment: getTestPayment('delete') },
    },
  },
  'delete-by-admin': {
    id: 'delete-by-admin',
    uid: '_test-delete-by-admin',
    email: '_test.delete-by-admin@{domain}',
    properties: {
      roles: {},
      // No subscription - can be deleted immediately by admin
    },
  },
  referrer: {
    id: 'referrer',
    uid: '_test-referrer',
    email: '_test.referrer@{domain}',
    palette: 'Referrer',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
      affiliate: { code: 'TESTREF', referrals: [] },
    },
  },
  // The account that CAME IN through the referrer's code; its
  // `attribution.affiliate` is resolved off the referrer's own record
  // (buildInboundReferral). Not the journey `signup-referred` account, which
  // EARNS its referral live in the signup suite.
  referred: {
    id: 'referred',
    uid: '_test-referred',
    email: '_test.referred@{domain}',
    palette: 'Referred',
    properties: {
      roles: {},
      subscription: { product: { id: 'basic' }, status: 'active' },
    },
  },
  ...LANE_ACCOUNTS,
};

module.exports = { STATIC_ACCOUNTS };
