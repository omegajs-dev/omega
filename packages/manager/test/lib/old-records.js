/**
 * An old brand, made up by hand: one account for each shape the old backend stored, one of
 * each other record a migration converts, and the config that prices its plans.
 *
 * The old backend has two schemas for an account: the first with a `plan`, the second with a
 * `subscription`. Beside each account stands `was`, what that backend says of it. A plan that is
 * cancelled with days left is not here: the old backend keeps it to its end, and omega ends it.
 */
const { deepMerge } = require('@omega.js/config/merge');
const { stamp } = require('@omega.js/account/stamp');

const { CREATION_TIME, emailOf, legacyAttribution } = require('./migrations-fixtures.js');

const DAY = 24 * 60 * 60;

const NEVER = stamp(0);
const SIGNED_UP = stamp(CREATION_TIME);
const PAID_SINCE = stamp('2024-06-01T00:00:00.000Z');
const LAST_SEEN = stamp('2026-01-20T00:00:00.000Z');
const LONG_OVER = stamp('2024-07-01T00:00:00.000Z');
const NEXT_MONTH = stamp(stamp().timestampUNIX + (20 * DAY));

/** What an old brand sells: the counted features, and the plans that price them. */
const OLD_BRAND = {
  features: {
    credits: { name: 'Credits', usage: { pace: false } },
    exports: { name: 'Exports', usage: { pace: false } },
    support: { name: 'Priority support' },
  },
  payment: {
    products: [
      { id: 'basic', name: 'Basic', type: 'subscription', features: { credits: 10 } },
      { id: 'starter', name: 'Starter', type: 'subscription', features: { credits: 100, exports: 5 } },
      { id: 'premium', name: 'Premium', type: 'subscription', features: { credits: 1000, exports: 50, support: true } },
      { id: 'pro', name: 'Pro', type: 'subscription', features: { credits: -1, support: true } },
    ],
  },
};

const keyOf = (uid) => `key-of-${uid}`;

// What both schemas store alike, but for an `unknown` text: '' in the first, null in the second
const shared = (uid, unknown) => ({
  auth: { uid, email: emailOf(uid), temporary: false },
  roles: { admin: false, betaTester: false, developer: false },
  flags: { signupProcessed: true },
  affiliate: { code: `code-${uid}`, referrals: [] },
  activity: {
    lastActivity: LAST_SEEN,
    created: SIGNED_UP,
    geolocation: { ip: unknown, continent: unknown, country: unknown, region: unknown, city: unknown, latitude: 0, longitude: 0 },
    client: { language: unknown, mobile: false, device: unknown, platform: unknown, browser: unknown, vendor: unknown, runtime: unknown, userAgent: unknown, url: unknown },
  },
  api: { clientId: `client-of-${uid}`, privateKey: keyOf(uid) },
  usage: { requests: { period: 0, total: 0, last: { id: unknown, ...NEVER } } },
  personal: {
    birthday: NEVER,
    gender: unknown,
    location: { country: unknown, region: unknown, city: unknown },
    name: { first: unknown, last: unknown },
    company: { name: unknown, position: unknown },
    telephone: { countryCode: 0, national: 0 },
  },
  oauth2: {},
});

// A free account's `plan`: cancelled, and paid for since the day it was made
const FREE_PLAN = {
  id: 'basic',
  status: 'cancelled',
  expires: NEVER,
  trial: { activated: false, expires: NEVER },
  limits: {},
  payment: {
    processor: null, orderId: null, resourceId: null, frequency: null, active: false,
    startDate: SIGNED_UP,
    updatedBy: { event: { name: null, id: null }, date: SIGNED_UP },
  },
};

// The `subscription` the old backend, and omega too, writes into an account that has none
const EMPTY_SUBSCRIPTION = {
  product: { id: 'basic', name: 'Basic' },
  status: 'active',
  expires: NEVER,
  trial: { claimed: false, expires: NEVER },
  cancellation: { pending: false, date: NEVER },
  payment: {
    processor: null, orderId: null, resourceId: null, frequency: null, price: 0,
    startDate: NEVER,
    updatedBy: { event: { name: null, id: null }, date: NEVER },
  },
};

/** One account and what the old backend says of it, `facts` over those of a free person who did nothing. */
const account = (uid, record, facts = {}) => ({
  record,
  was: {
    plan: 'basic', provider: null, everPaid: false, suspended: false, trialed: false, limits: {}, key: keyOf(uid),
    connections: {}, referrals: [], referredBy: null, ...facts,
  },
});

/** An account of the first schema, `changes` over a free one's. */
const planAccount = (uid, { plan = {}, ...changes }, facts) => account(uid, deepMerge(
  shared(uid, ''),
  { plan: FREE_PLAN },
  { plan, ...changes },
), facts);

/** An account of the second schema, `changes` over a free one's. */
const subscriptionAccount = (uid, { subscription = {}, ...changes }, facts) => account(uid, deepMerge(
  shared(uid, null),
  { subscription: EMPTY_SUBSCRIPTION },
  { subscription, ...changes },
), facts);

/** A monthly payment since PAID_SINCE, as either schema stores it, `more` over it. */
const payment = (processor, orderId, resourceId, more = {}) => ({
  processor, orderId, resourceId, frequency: 'monthly', startDate: PAID_SINCE,
  updatedBy: { event: { name: 'payment', id: `event-${orderId}` }, date: PAID_SINCE },
  ...more,
});

/** Each account made with its own name as the person's id. */
const named = (accounts) => Object.fromEntries(Object.entries(accounts).map(([uid, make]) => [uid, make(uid)]));

const OLD_ACCOUNTS = named({
  // ─── The first schema ───
  'free-plan': (uid) => planAccount(uid, {}),

  'paid-plan': (uid) => planAccount(uid, {
    plan: { id: 'premium', status: 'active', expires: NEXT_MONTH, payment: payment('paypal', 'order-1', 'I-ONE', { active: true }) },
  }, { plan: 'premium', provider: 'paypal', everPaid: true }),

  // Its limit is a plain copy of the plan's own
  'ended-plan': (uid) => planAccount(uid, {
    plan: { id: 'premium', status: 'active', expires: LONG_OVER, limits: { credits: 1000 }, payment: payment('stripe', 'order-2', 'sub_two', { active: true }) },
  }, { provider: 'stripe', everPaid: true }),

  'endless-plan': (uid) => {
    const made = planAccount(uid, {
      plan: { id: 'starter', status: 'active', payment: payment('chargebee', 'order-3', 'cb-three') },
    }, { provider: 'chargebee', everPaid: true });
    delete made.record.plan.expires;
    return made;
  },

  // The old backend sets the end of every suspended plan to 0
  'suspended-plan': (uid) => planAccount(uid, {
    plan: { id: 'premium', status: 'suspended', expires: NEVER, payment: payment('stripe', 'order-13', 'sub_thirteen') },
  }, { provider: 'stripe', everPaid: true, suspended: true }),

  // Where `processor` names no payment service, `method` can
  'method-plan': (uid) => planAccount(uid, {
    plan: { id: 'premium', status: 'active', expires: NEXT_MONTH, payment: payment(null, 'order-14', 'I-FOURTEEN', { method: 'paypal' }) },
  }, { plan: 'premium', provider: 'paypal', everPaid: true }),

  // Nobody can tell what this plan is, so it is told and goes
  'text-plan': (uid) => {
    const made = planAccount(uid, {});
    made.record.plan = 'premium';
    return made;
  },

  // The old backend's own sync writes the empty subscription into an account that has a plan
  'plan-beside-empty': (uid) => planAccount(uid, {
    plan: {
      id: 'starter', status: 'active', expires: NEXT_MONTH, limits: { credits: 5000, exports: 'unlimited' },
      trial: { activated: true, expires: LONG_OVER }, payment: payment('chargebee', 'order-4', 'cb-four', { active: true }),
    },
    subscription: EMPTY_SUBSCRIPTION,
  }, { plan: 'starter', provider: 'chargebee', everPaid: true, trialed: true, limits: { credits: 5000 } }),

  // The plan goes, but the trial and the limit it alone knows of do not
  'plan-beside-paid': (uid) => planAccount(uid, {
    plan: { id: 'starter', status: 'active', expires: LONG_OVER, limits: { credits: 9000 }, trial: { activated: true }, payment: payment('paypal', 'order-5', 'I-FIVE') },
    subscription: deepMerge(EMPTY_SUBSCRIPTION, { product: { id: 'premium', name: 'Premium' }, expires: NEXT_MONTH, limits: { credits: null }, payment: payment('stripe', 'order-6', 'sub_six') }),
  }, { plan: 'premium', provider: 'stripe', everPaid: true, trialed: true, limits: { credits: 9000 } }),

  // The fields nobody reads, and the referrals as an empty object
  'first-years': (uid) => planAccount(uid, {
    plan: {
      trial: { date: NEVER },
      payment: { method: 'card', ignoreUntil: NEVER },
    },
    affiliate: { referrals: {}, referredBy: null },
    created: SIGNED_UP,
    updated: LAST_SEEN,
  }),

  // ─── The second schema ───
  'paid-yearly': (uid) => subscriptionAccount(uid, {
    subscription: { product: { id: 'premium', name: 'Premium' }, expires: NEXT_MONTH, payment: payment('stripe', 'order-7', 'sub_seven', { frequency: 'annually', price: 99 }) },
  }, { plan: 'premium', provider: 'stripe', everPaid: true }),

  'cancelled-at-paypal': (uid) => subscriptionAccount(uid, {
    subscription: {
      product: { id: 'starter', name: 'Starter' }, expires: NEXT_MONTH,
      cancellation: { pending: true, date: NEXT_MONTH }, payment: payment('paypal', 'order-8', 'I-EIGHT'),
    },
  }, { plan: 'starter', provider: 'paypal', everPaid: true }),

  // The empty new name is what omega's defaults write, never an answer
  'both-names': (uid) => subscriptionAccount(uid, {
    subscription: { product: { id: 'premium', name: 'Premium' }, expires: NEXT_MONTH, payment: payment('paypal', 'order-9', 'I-NINE', { provider: null }) },
  }, { plan: 'premium', provider: 'paypal', everPaid: true }),

  'flat-plan': (uid) => {
    const made = subscriptionAccount(uid, {
      subscription: { id: 'starter', name: 'Starter', expires: NEXT_MONTH, payment: payment('stripe', 'order-10', 'sub_ten') },
    }, { plan: 'starter', provider: 'stripe', everPaid: true });
    delete made.record.subscription.product;
    return made;
  },

  // A person who went from starter to pro: only the newer name says so
  'two-plans': (uid) => subscriptionAccount(uid, {
    subscription: { id: 'starter', product: { id: 'pro', name: 'Pro' }, expires: NEXT_MONTH, payment: payment('stripe', 'order-11', 'sub_eleven') },
  }, { plan: 'pro', provider: 'stripe', everPaid: true }),

  // The free product is what the defaults write, never an answer
  'plan-beside-free-product': (uid) => subscriptionAccount(uid, {
    subscription: { id: 'premium', name: 'Premium', expires: NEXT_MONTH, payment: payment('stripe', 'order-15', 'sub_fifteen') },
  }, { plan: 'premium', provider: 'stripe', everPaid: true }),

  // A customer of a plan the brand sells to nobody today, who left
  'left-old-plan': (uid) => subscriptionAccount(uid, {
    subscription: { product: { id: 'old-gold', name: 'Old Gold' }, status: 'cancelled', expires: LONG_OVER, payment: payment('paypal', 'order-16', 'I-SIXTEEN') },
  }, { provider: 'paypal', everPaid: true }),

  'two-trials': (uid) => subscriptionAccount(uid, {
    subscription: { trial: { activated: false, claimed: true, expires: LONG_OVER } },
  }, { trialed: true }),

  // A free account with the status and the start of payment of the first schema
  'free-moved': (uid) => subscriptionAccount(uid, {
    subscription: { status: 'cancelled', payment: { startDate: SIGNED_UP } },
  }),

  'extra-limit': (uid) => subscriptionAccount(uid, {
    subscription: {
      product: { id: 'starter', name: 'Starter' }, expires: NEXT_MONTH, limits: { credits: -1, exports: 5 },
      payment: payment('stripe', 'order-12', 'sub_twelve'),
    },
  }, { plan: 'starter', provider: 'stripe', everPaid: true, limits: { credits: -1 } }),

  connected: (uid) => subscriptionAccount(uid, {
    oauth2: {
      google: {
        code: 'used-sign-in-code',
        token: { access_token: 'access-1', refresh_token: 'refresh-1', token_type: 'Bearer', expires_in: 3599, scope: 'openid email' },
        identity: { sub: 'google-sub-1', email: 'one@fixture-brand.test' },
        updated: LAST_SEEN,
      },
      discord: {
        token: { access_token: 'access-2', refresh_token: 'refresh-2', token_type: 'Bearer', expires_in: 604800, scope: 'identify' },
        identity: { id: 'discord-1', username: 'one' },
        updated: LAST_SEEN,
      },
    },
  }, { connections: { google: { 'google-sub-1': 'refresh-1' }, discord: { 'discord-1': 'refresh-2' } } }),

  // The empty service beside the old one is newer, so the old one goes and is told
  reconnected: (uid) => subscriptionAccount(uid, {
    oauth2: { google: { token: { refresh_token: 'refresh-3' }, identity: { sub: 'google-sub-3' } }, discord: { updated: LAST_SEEN } },
    connections: { google: {} },
  }),

  referrer: (uid) => subscriptionAccount(uid, {
    affiliate: { code: 'REF4567', referrals: [{ uid: 'referred', timestamp: SIGNED_UP.timestamp }, { uid: 'free-moved', timestamp: SIGNED_UP.timestamp }] },
  }, { referrals: ['referred', 'free-moved'] }),

  // The old field holds the referrer's id, today's holds their code
  referred: (uid) => subscriptionAccount(uid, { affiliate: { referrer: 'referrer' } }, { referredBy: 'REF4567' }),

  'from-a-campaign': (uid) => subscriptionAccount(uid, {
    attribution: legacyAttribution(),
    usage: { requests: { period: 3, total: 40 }, exports: { period: 2, total: 9, last: { id: 'request-1', ...LAST_SEEN } } },
  }, { referredBy: legacyAttribution().affiliate.code }),
});

const metadata = { created: PAID_SINCE, updated: PAID_SINCE };
const campaign = legacyAttribution();

/** Every other record a migration converts, by its path. */
const OLD_RECORDS = {
  'notifications/token-1': { token: 'token-1', uid: 'paid-plan', tags: ['general'], created: SIGNED_UP, updated: LAST_SEEN, url: 'https://fixture-brand.test/' },
  'notifications/token-2': { token: 'token-2', owner: { uid: 'connected' }, tags: ['general'], attribution: campaign, created: SIGNED_UP, updated: LAST_SEEN },
  'feedback/feedback-1': { feedback: { rating: 'love', like: 'All of it', dislike: '', comments: '' }, decision: { promptReview: true, reviewURL: null }, owner: { uid: 'paid-plan' }, created: PAID_SINCE },
  'feedback/feedback-2': { feedback: { rating: 'like', like: '', dislike: 'The wait', comments: '' }, decision: { promptReview: false, reviewURL: null }, owner: { uid: null }, created: PAID_SINCE },
  'payments-orders/order-7': {
    id: 'order-7', type: 'subscription', owner: 'paid-yearly', productId: 'premium', processor: 'stripe', resourceId: 'sub_seven',
    unified: { product: { id: 'premium', name: 'Premium' }, status: 'active', expires: NEXT_MONTH, payment: payment('stripe', 'order-7', 'sub_seven', { frequency: 'annually', price: 99 }) },
    attribution: campaign, discount: { code: 'WELCOME10OFF', amount: 10, duration: 'once' }, supplemental: {}, metadata,
  },
  'payments-intents/order-7': {
    id: 'order-7', intentId: 'cs_seven', processor: 'stripe', owner: 'paid-yearly', status: 'completed', productId: 'premium',
    type: 'subscription', frequency: 'annually', trial: false, attribution: campaign, discount: { code: 'WELCOME10OFF', amount: 10, duration: 'once' },
    supplemental: {}, raw: {}, metadata,
  },
  'payments-webhooks/event-order-7': {
    id: 'event-order-7', processor: 'stripe', status: 'completed', raw: {}, owner: 'paid-yearly', error: null, metadata,
    event: { type: 'invoice.paid', category: 'subscription', resourceType: 'subscription', resourceId: 'sub_seven' },
  },
  'payments-disputes/alert-1': {
    id: 'alert-1', provider: 'chargeblast', status: 'pending', match: null, errors: [], error: null, raw: {}, metadata,
    alert: { id: 'alert-1', card: { last4: '4242', brand: 'visa' }, amount: 99, transactionDate: '2024-06-01', processor: 'stripe', subprovider: 'Ethoca', isRefunded: false },
  },
  'payments-disputes/alert-2': {
    id: 'alert-2', provider: 'chargeblast', status: 'resolved', errors: [], error: null, raw: {}, metadata,
    match: { invoiceId: 'in_seven', subscriptionId: 'sub_seven', customerId: 'cus_seven', uid: 'paid-yearly', email: emailOf('paid-yearly'), chargeId: 'ch_seven', refundId: 're_seven', amountRefunded: 9900, currency: 'usd' },
    alert: { id: 'alert-2', card: { last4: '4242', brand: 'visa' }, amount: 99, transactionDate: '2024-06-01', processor: 'stripe', subprovider: 'Ethoca', isRefunded: false },
  },
  'emails/mail-1': { id: 'mail-1', request: { to: [{ email: emailOf('paid-plan') }], cc: [], bcc: [], subject: 'Your order' }, body: { html: '', text: '' }, created: PAID_SINCE },
  'emails-queue/mail-2': { settings: { to: 'free-plan', subject: 'Your checkup', template: 'card' }, sendAt: NEXT_MONTH.timestampUNIX },
};

/** The paths no record of a collection may hold once it is converted, `*` being any name. */
const OLD_NAMES = {
  users: [
    'plan', 'oauth2', 'created', 'updated', 'activity.created', 'activity.lastActivity',
    'subscription.id', 'subscription.name', 'subscription.limits', 'subscription.trial.activated', 'subscription.trial.date',
    'subscription.payment.processor', 'subscription.payment.active', 'subscription.payment.method', 'subscription.payment.ignoreUntil', 'subscription.payment.price',
    'connections.*.code', 'usage.*.period', 'affiliate.referrer', 'affiliate.referredBy', 'attribution.utm',
  ],
  notifications: ['uid', 'owner.uid', 'created', 'updated', 'url', 'attribution.utm'],
  feedback: ['owner.uid'],
  'payments-orders': ['processor', 'unified.payment.processor', 'unified.payment.price', 'discount.amount', 'attribution.utm'],
  'payments-intents': ['processor', 'discount.amount', 'attribution.utm'],
  'payments-webhooks': ['processor'],
  'payments-disputes': ['alert.processor', 'alert.amount', 'match.uid'],
  emails: ['created'],
  'emails-queue': [],
};

module.exports = { OLD_BRAND, OLD_ACCOUNTS, OLD_RECORDS, OLD_NAMES };
