/**
 * Test: every request to PayPal, Chargebee and Coinbase carries the key of the
 * instance it is made for, never the one this process holds.
 *
 * The real routes and libraries run up to `globalThis.fetch`, the wire, and the
 * webhook case writes the emulator. Each compare is a boolean, since a failed one
 * must not print a key.
 */
const PayPal = require('../../dist/omega/libraries/payment/providers/paypal.js');
const Chargebee = require('../../dist/omega/libraries/payment/providers/chargebee.js');
const Coinbase = require('../../dist/omega/libraries/payment/providers/coinbase.js');
const instance = require('../../dist/omega/index.js');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const assert = require('node:assert/strict');
const { describe, test, before, after, applyEnv, emulator, SPAWN_TIMEOUT } = require('@omega.js/backend/test');

const onWrite = loadHandler(require.resolve('../../dist/omega/events/firestore/payments-webhooks/on-write.js'));
const route = (action, provider) => require(`../../dist/omega/routes/payments/${action}/providers/${provider}.js`);

/** Each provider's key, holding `key`. */
const keyed = (key) => ({ OMEGA_LICENSE_STATUS: undefined, PAYPAL_CLIENT_SECRET: key, CHARGEBEE_API_KEY: key, COINBASE_COMMERCE_API_KEY: key });

const OWN_KEY = 'key-of-the-instance';

// The process holds a key of its own, so a read of `process.env` shows on the wire.
applyEnv(keyed('key-of-the-process'));

const DAY_MS = 24 * 60 * 60 * 1000;
const UID = '_test-request-per-env';
const RESOURCE_ID = 'RES-1';
const EVENT_ID = '_test-request-per-env-evt';
const SUBSCRIPTION = { id: 'premium', name: 'Premium', type: 'subscription', prices: { monthly: 20 }, paypal: { productId: 'PROD-1' }, chargebee: { itemId: 'premium' } };
const ONE_TIME = { id: 'kit', name: 'Kit', type: 'one-time', prices: { once: 20 } };
const DISCOUNT = { valid: true, code: 'SAVE10', percent: 10, duration: 'once' };
const TRIALING = { status: 'active', trial: { claimed: true, expires: { timestampUNIX: 1 } }, expires: { timestampUNIX: 1 } };
const PAID = { status: 'active', trial: { claimed: false } };

// One body per provider that answers every endpoint the doors below ask for.
const AMOUNT = { value: '20.00', currency_code: 'USD' };
const CYCLES = [{ tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 }, pricing_scheme: { fixed_price: AMOUNT } }];
const PAYPAL_BODY = {
  id: RESOURCE_ID,
  status: 'ACTIVE',
  plan_id: 'PLAN-1',
  parent_payment: 'PAY-1',
  sale_id: RESOURCE_ID,
  amount: AMOUNT,
  billing_cycles: CYCLES,
  plans: [{ id: 'PLAN-1', status: 'ACTIVE', billing_cycles: CYCLES }],
  // Past the full-refund window, so a refund reads the subscription and its plan
  transactions: [{ id: 'CAP-1', status: 'COMPLETED', time: new Date(Date.now() - (10 * DAY_MS)).toISOString(), amount_with_breakdown: { gross_amount: AMOUNT } }],
  purchase_units: [{ payments: { captures: [{ id: 'CAP-1', status: 'COMPLETED', amount: AMOUNT }] } }],
  links: [{ rel: 'approve', href: 'https://paypal.test/approve' }],
};
const INVOICE = { id: RESOURCE_ID, amount_paid: 2000, currency_code: 'USD', paid_at: Math.floor(Date.now() / 1000) };
const HOSTED_PAGE = { id: 'hp-1', url: 'https://chargebee.test/hp-1', content: { subscription: { id: RESOURCE_ID } }, pass_thru_content: JSON.stringify({ uid: UID, orderId: 'ORDER-1' }) };
const CHARGEBEE_BODY = {
  subscription: { id: RESOURCE_ID, customer_id: 'cus-1', status: 'active' },
  invoice: INVOICE,
  list: [{ invoice: INVOICE, hosted_page: HOSTED_PAGE }],
  hosted_page: HOSTED_PAGE,
  credit_note: { id: 'cn-1', subscription_id: RESOURCE_ID, total: 2000 },
  portal_session: { access_url: 'https://chargebee.test/portal' },
};
const COINBASE_BODY = { data: { id: RESOURCE_ID, code: 'CODE', hosted_url: 'https://coinbase.test/charge', timeline: [{ status: 'NEW' }] } };

const calls = [];

/** The Basic credentials a request carries, decoded, or null. */
const basicOf = ({ headers }) => (headers.Authorization?.startsWith('Basic ') ? Buffer.from(headers.Authorization.slice(6), 'base64').toString() : null);

/** The stand-in wire: it records each request and answers the provider's body. */
async function standInFetch(url, init = {}) {
  const { host, pathname } = new URL(url);

  calls.push({ host, pathname, init });

  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  if (pathname === '/v1/oauth2/token') {
    const secret = basicOf(init).split(':')[1];

    // The instance's account is a sandbox one and the process's a live one, so
    // the host of a later request says whose login it runs on
    return (host.includes('sandbox') === (secret === OWN_KEY)) ? answer({ access_token: secret, expires_in: 3600 }) : answer({}, 401);
  }

  if (host.endsWith('paypal.com')) {
    return answer(PAYPAL_BODY);
  }

  if (host.endsWith('chargebee.com')) {
    // A coupon nobody made yet, so the intent creates it
    return pathname.startsWith('/api/v2/coupons/') ? answer({ message: 'not found' }, 404) : answer(CHARGEBEE_BODY);
  }

  return answer(COINBASE_BODY);
}

/** Open each door and check that every request it made carries the instance's key. */
async function checkDoors(doors, keyOf) {
  for (const [name, open] of Object.entries(doors)) {
    calls.length = 0;

    await open();

    assert.strictEqual(calls.length > 0, true, `${name} reaches the provider`);
    assert.strictEqual(calls.every((call) => keyOf(call) === OWN_KEY), true, `${name} sends the instance's own key on every request`);
    assert.strictEqual(calls.some(({ init }) => 'env' in init), false, `${name} hands its env to no request`);
  }
}

describe('Each provider request carries the key of its own instance', () => {
  const realFetch = globalThis.fetch;
  let ctx;
  let webhook;

  /** What every route provider is handed, with `extra` on top. */
  const asked = (extra) => ({ uid: UID, resourceId: RESOURCE_ID, orderId: 'ORDER-1', frequency: 'monthly', confirmationUrl: 'https://brand.test/ok', cancelUrl: 'https://brand.test/no', ctx, ...extra });

  before(async () => {
    // First: it boots the same instance, on the process's own env
    await emulator();
    globalThis.fetch = standInFetch;

    const omega = ownOmega({ instance, env: keyed(OWN_KEY) });

    webhook = {
      id: EVENT_ID,
      provider: 'chargebee',
      status: 'pending',
      raw: { id: EVENT_ID, content: { subscription: { id: RESOURCE_ID } } },
      event: { type: 'subscription_changed', category: 'subscription', resourceType: 'subscription', resourceId: RESOURCE_ID },
      metadata: { created: { timestampUNIX: Math.floor(Date.now() / 1000) } },
    };

    omega.config.payment.providers.paypal.clientId = 'client-id';
    omega.config.payment.providers.chargebee.site = 'brand-test';

    ({ ctx } = ownContext(omega));
  });

  after(() => {
    globalThis.fetch = realFetch;
  });

  test('paypal, on its own login and host', async () => {
    const onSandbox = [];

    await checkDoors({
      'a subscription lookup': () => PayPal.fetchResource('subscription', RESOURCE_ID, { ctx }),
      'an order capture': () => PayPal.fetchResource('order', RESOURCE_ID, { ctx }),
      'a capture lookup': () => PayPal.fetchResource('capture', RESOURCE_ID, { ctx }),
      'a sale lookup': () => PayPal.fetchResource('sale', RESOURCE_ID, { ctx }),
      'a refund lookup': () => PayPal.getRefundDetails({ id: RESOURCE_ID }, { refundId: 'REF-1', resourceType: 'sale', ctx }),
      'a subscription intent': () => route('intent', 'paypal').createIntent(asked({ product: SUBSCRIPTION, productId: 'premium' })),
      'a one-time intent': () => route('intent', 'paypal').createIntent(asked({ product: ONE_TIME, productId: 'kit' })),
      'a plan switch': () => route('plan', 'paypal').switchPlan(asked({ product: SUBSCRIPTION, subscription: PAID })),
      'a cancel': () => route('cancel', 'paypal').cancelAtPeriodEnd(asked({ subscription: PAID })),
      'a refund': () => route('refund', 'paypal').processRefund(asked()),
      'a one-time refund': () => route('refund', 'paypal').processOneTimeRefund(asked()),
    }, ({ host, pathname, init }) => {
      if (pathname === '/v1/oauth2/token') {
        return basicOf(init).split(':')[1];
      }

      onSandbox.push(host.includes('sandbox'));
      return init.headers.Authorization.slice('Bearer '.length);
    });

    assert.strictEqual(onSandbox.every(Boolean), true, 'every request goes to the host the instance logged in at');
  });

  test('chargebee, the webhook backfill included', async (t) => {
    const { admin } = await ownFirestore({
      docs: { [`payments-webhooks/${EVENT_ID}`]: webhook, [`users/${UID}`]: { subscription: { payment: { resourceId: RESOURCE_ID } } } },
      authUids: [UID],
    });

    ctx.omega.firebase.admin = admin;

    await checkDoors({
      'a subscription lookup': () => Chargebee.fetchResource('subscription', RESOURCE_ID, { ctx }),
      'an invoice lookup': () => Chargebee.fetchResource('invoice', RESOURCE_ID, { ctx }),
      'a refund lookup': () => Chargebee.getRefundDetails({ id: RESOURCE_ID }, { raw: { content: { credit_note: { id: 'cn-1' } } }, resourceType: 'subscription', ctx }),
      'a webhook that names its buyer from the hosted page': async () => {
        const snapshot = { data: () => webhook };

        await onWrite({ ctx, change: { before: snapshot, after: snapshot }, context: { params: { eventId: EVENT_ID } } });
        // The backfill runs beside the webhook, and the customer is its last write
        await t.waitFor(() => assert.strictEqual(calls.some(({ pathname }) => pathname.endsWith('/customers/cus-1')), true, 'the backfill reaches the customer'), { timeout: SPAWN_TIMEOUT });
      },
      'a discounted subscription intent': () => route('intent', 'chargebee').createIntent(asked({ product: SUBSCRIPTION, productId: 'premium', discount: DISCOUNT })),
      'a one-time intent': () => route('intent', 'chargebee').createIntent(asked({ product: ONE_TIME, productId: 'kit' })),
      'a plan switch': () => route('plan', 'chargebee').switchPlan(asked({ product: SUBSCRIPTION })),
      'a trial cancel': () => route('cancel', 'chargebee').cancelAtPeriodEnd(asked({ subscription: TRIALING })),
      'a paid cancel': () => route('cancel', 'chargebee').cancelAtPeriodEnd(asked({ subscription: PAID })),
      'an uncancel': () => route('uncancel', 'chargebee').uncancel(asked()),
      'a portal session': () => route('portal', 'chargebee').createPortalSession(asked()),
      'a refund': () => route('refund', 'chargebee').processRefund(asked()),
      'a one-time refund': () => route('refund', 'chargebee').processOneTimeRefund(asked()),
    }, ({ init }) => basicOf(init).split(':')[0]);
  });

  test('coinbase', async () => {
    await checkDoors({
      'a charge lookup': () => Coinbase.fetchResource('charge', RESOURCE_ID, { ctx }),
      'an intent': () => route('intent', 'coinbase').createIntent(asked({ product: ONE_TIME, productId: 'kit' })),
    }, ({ init }) => init.headers['X-CC-Api-Key']);
  });
});
