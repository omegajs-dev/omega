/**
 * Test: what each payment service is asked to charge and to give back for a brand that
 * sells in another currency than the US dollar, and what a plan that runs is stored at.
 *
 * The setting is `payment.currency` alone. Each case boots an instance of its own
 * with it and runs the real checkout of each provider, up to the one thing replaced:
 * the call to the payment service, a cloud that would need live credentials. A refund
 * runs the real route over a Firestore of its own, since the order is what remembers it.
 */
const {
  stripeAccount, withStripe, withPayPalRequest, withChargebeeRequest, withCoinbaseRequest, requestReturning, paypalPlanList, stripeError, stamp,
  subscriptionPayload, paidSubscription, subscriberDocs, runTrigger,
} = require('../lib/_webhook-harness.js');
const { subscriptionItems } = require('../../dist/omega/libraries/payment/providers/test.js');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const discountCodes = require('../../dist/omega/libraries/payment/discount-codes.js');
const { recordingResponse, buildUser, callHandler } = require('../lib/_route-harness.js');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const guestPost = loadHandler(require.resolve('../../dist/omega/routes/handler/post/post.js'));
const refundRoute = loadHandler(require.resolve('../../dist/omega/routes/payments/refund/post.js'));
const intentOf = (provider) => require(`../../dist/omega/routes/payments/intent/providers/${provider}.js`);

const UID = '_test-currency-buyer';
const ORDER_ID = '2424-7171-1212';
const RESOURCE_ID = 'SUB-TEST-CURRENCY';

// The 30-day period a plan in dollars was paid for
const PERIOD = { start: Date.parse('2026-03-01T00:00:00.000Z') / 1000, end: Date.parse('2026-03-31T00:00:00.000Z') / 1000 };

const PLAN = {
  id: 'premium',
  name: 'Premium',
  type: 'subscription',
  unitAmount: { monthly: 999 },
  stripe: { productId: 'prod_test_premium' },
  paypal: { productId: 'PROD-TEST' },
  chargebee: { itemId: 'premium-item' },
};
const KIT = { id: 'launch-kit', name: 'Launch Kit', type: 'one-time', unitAmount: { once: 4999 } };

const PAYPAL_PLANS = paypalPlanList('PROD-TEST');
const NEW_SUBSCRIPTION_PAGE = '/hosted_pages/checkout_new_for_items';
const ONE_TIME_PAGE = '/hosted_pages/checkout_one_time_for_items';

/** The ctx of a buyer at a brand that sells in `currency` */
function buyerAt(currency, exchange = {}) {
  const omega = ownOmega({ config: { payment: { currency, products: [PLAN, KIT] } } });

  return ownContext(omega, exchange, { user: { auth: { uid: UID, email: `${UID}@example.com` } } }).ctx;
}

/** The provider's own checkout of `product`, at a brand that sells in `currency` */
function checkout(provider, { product = PLAN, currency = 'EUR', code = null } = {}) {
  return intentOf(provider).createIntent({
    uid: UID,
    orderId: ORDER_ID,
    product,
    productId: product.id,
    frequency: product.type === 'subscription' ? 'monthly' : 'once',
    trial: false,
    discount: code && discountCodes.validate(code),
    confirmationUrl: 'https://example.com/success',
    cancelUrl: 'https://example.com/cancel',
    ctx: buyerAt(currency),
  });
}

/** A Stripe account with `prices` on sale and no coupon yet; `asked` keeps the coupon and the session it is asked for */
function stripeWith(prices, asked) {
  return {
    prices: { list: () => prices },
    customers: { search: async () => ({ data: [{ id: 'cus_test_currency' }] }) },
    coupons: {
      retrieve: async (id) => { throw stripeError('missing', `No such coupon: '${id}'`); },
      create: async (params) => { asked.coupon = params; return params; },
    },
    checkout: {
      sessions: {
        create: async (params) => { asked.session = params; return { id: 'cs_test_currency', url: 'https://checkout.example/cs_test_currency' }; },
      },
    },
  };
}

const stripePrice = (currency) => ({ id: `price_test_${currency}`, unit_amount: 999, currency, recurring: { interval: 'month' }, product: 'prod_test_premium' });

/** A Chargebee site with no coupon yet, each call recorded in `calls` */
function chargebeeSite(calls) {
  return requestReturning({
    // Chargebee answers a create with the coupon it was sent, the call just recorded
    '/coupons': () => ({ coupon: calls.at(-1).options.body }),
    [NEW_SUBSCRIPTION_PAGE]: { hosted_page: { id: 'hp_test_plan', url: 'https://chargebee.example/hp' } },
    [ONE_TIME_PAGE]: { hosted_page: { id: 'hp_test_kit', url: 'https://chargebee.example/hp' } },
  }, calls, { provider: 'chargebee' });
}

const paypalPlan = (currency) => ({
  id: `P-${currency}`,
  status: 'ACTIVE',
  billing_cycles: [{ tenure_type: 'REGULAR', sequence: 1, total_cycles: 0, frequency: { interval_unit: 'MONTH', interval_count: 1 }, pricing_scheme: { fixed_price: { value: '9.99', currency_code: currency } } }],
});

/** PayPal with `plans` on sale, each call recorded in `calls` */
function paypalWith(plans, calls) {
  return requestReturning({
    [PAYPAL_PLANS]: { plans },
    '/v1/billing/subscriptions': { id: 'I-TEST', links: [{ rel: 'approve', href: 'https://paypal.example/approve' }] },
    '/v2/checkout/orders': { id: 'ORDER-TEST', links: [{ rel: 'payer-action', href: 'https://paypal.example/pay' }] },
  }, calls);
}

/** Coinbase Commerce, each call recorded in `calls` */
function coinbase(calls) {
  return requestReturning({ '/charges': { data: { id: 'charge-test', code: 'TESTCODE', hosted_url: 'https://coinbase.example/charge' } } }, calls, { provider: 'coinbase' });
}

/** The body `endpoint` was asked with, PayPal's from its JSON text */
function bodyOf(calls, endpoint) {
  const body = calls.find((call) => call.endpoint === endpoint)?.options.body;

  return typeof body === 'string' ? JSON.parse(body) : body;
}

/**
 * Refund a plan of 9.99 dollars a month through the real route, halfway through its
 * month, at a brand that sells in euros now
 * @param {object} t - The case, which holds the clock at the middle of the period
 * @param {string} provider - The payment service the plan is with
 * @param {function(function): Promise} around - Runs what it is given with that service stood in for
 * @returns {Promise<{ answer: object, stored: object }>} What the page is told, and what the order holds
 */
async function refundHalfway(t, provider, around) {
  const own = await ownFirestore();
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-16T00:00:00.000Z') });

  const sent = await around(() => callHandler({
    omega: ownOmega({ config: { payment: { currency: 'EUR', products: [PLAN, KIT] } }, admin: own.admin }),
    handler: refundRoute,
    functionName: 'payments-refund',
    user: buildUser({
      auth: { uid: UID, email: `${UID}@example.com` },
      subscription: {
        product: { id: 'premium', name: 'Premium' },
        status: 'active',
        cancellation: { pending: true, date: stamp(PERIOD.end) },
        expires: stamp(PERIOD.end),
        payment: { provider, resourceId: RESOURCE_ID, orderId: ORDER_ID, frequency: 'monthly', unitAmount: 999, currency: 'USD', startDate: stamp(PERIOD.start) },
      },
    }),
    data: { confirmed: true, reason: 'Too expensive', feedback: null, orderId: null },
  }));

  assert.strictEqual(sent.code, 200, JSON.stringify(sent.body));

  return { answer: sent.body.refund, stored: (await own.read(`payments-orders/${ORDER_ID}`)).requests.refund };
}

/** Half of 999 is 499.5, and half a cent goes up */
function assertHalfInDollars(answer, stored) {
  assert.strictEqual(answer.unitAmount, 500, 'the page is told the whole number');
  assert.strictEqual(answer.currency, 'USD', 'and the currency the plan was paid in, in capital letters');
  assert.strictEqual(answer.full, false);
  assert.strictEqual(stored.unitAmount, 500, 'the order holds the same number');
  assert.strictEqual(stored.currency, 'USD', 'and the same currency');
}

describe('A brand that sells in another currency: what each payment service is asked to charge', () => {
  // ─── The price on sale ───
  test('stripe-takes-the-price-in-the-brands-currency-and-never-the-same-number-in-dollars', async () => {
    const asked = {};

    await withStripe(stripeWith([stripePrice('usd'), stripePrice('eur')], asked), () => checkout('stripe'));
    assert.strictEqual(asked.session.line_items[0].price, 'price_test_eur', 'the euro price, though the dollar one comes first');

    const dollarsOnly = {};
    await assert.rejects(withStripe(stripeWith([stripePrice('usd')], dollarsOnly), () => checkout('stripe')), /No active Stripe price/);
    assert.strictEqual(dollarsOnly.session, undefined, 'and with a dollar price alone nothing is sold');
  });

  test('paypal-takes-the-plan-in-the-brands-currency-and-never-the-same-number-in-dollars', async () => {
    const calls = [];

    await withPayPalRequest(paypalWith([paypalPlan('USD'), paypalPlan('EUR')], calls), () => checkout('paypal'));
    assert.strictEqual(bodyOf(calls, '/v1/billing/subscriptions').plan_id, 'P-EUR', 'the euro plan, though the dollar one comes first');

    const dollarsOnly = [];
    await assert.rejects(withPayPalRequest(paypalWith([paypalPlan('USD')], dollarsOnly), () => checkout('paypal')), /No active PayPal plan/);
    assert.strictEqual(bodyOf(dollarsOnly, '/v1/billing/subscriptions'), undefined, 'and with a dollar plan alone nothing is sold');
  });

  test('chargebee-names-the-price-and-the-one-time-charge-in-the-brands-currency', async () => {
    const calls = [];

    await withChargebeeRequest(chargebeeSite(calls), async () => {
      await checkout('chargebee');
      await checkout('chargebee', { product: KIT });
    });

    assert.deepStrictEqual(bodyOf(calls, NEW_SUBSCRIPTION_PAGE).subscription_items.item_price_id, ['premium-item-monthly-eur']);
    assert.deepStrictEqual(bodyOf(calls, ONE_TIME_PAGE).charges.amount, [4999]);
    assert.strictEqual(bodyOf(calls, ONE_TIME_PAGE).currency_code, 'EUR');
  });

  // ─── The amounts omega works out itself ───
  test('paypals-setup-fee-is-in-the-brands-currency', async () => {
    const calls = [];

    await withPayPalRequest(paypalWith([paypalPlan('EUR')], calls), () => checkout('paypal', { code: 'WELCOME15' }));

    assert.deepStrictEqual(bodyOf(calls, '/v1/billing/subscriptions').plan.payment_preferences.setup_fee, { currency_code: 'EUR', value: '8.49' }, '15% off 9.99');
  });

  test('a-one-time-charge-is-in-the-brands-currency-at-paypal-and-coinbase', async () => {
    const calls = [];

    await withPayPalRequest(paypalWith([], calls), () => checkout('paypal', { product: KIT }));
    await withCoinbaseRequest(coinbase(calls), () => checkout('coinbase', { product: KIT }));

    assert.deepStrictEqual(bodyOf(calls, '/v2/checkout/orders').purchase_units[0].amount, { currency_code: 'EUR', value: '49.99' });
    assert.deepStrictEqual(bodyOf(calls, '/charges').local_price, { amount: '49.99', currency: 'EUR' });
  });

  test('a-currency-with-no-cents-is-charged-in-whole-units', async () => {
    const calls = [];
    const product = { ...KIT, unitAmount: { once: 1000 } };

    await withPayPalRequest(paypalWith([], calls), () => checkout('paypal', { product, currency: 'JPY' }));
    await withCoinbaseRequest(coinbase(calls), () => checkout('coinbase', { product, currency: 'JPY' }));

    assert.deepStrictEqual(bodyOf(calls, '/v2/checkout/orders').purchase_units[0].amount, { currency_code: 'JPY', value: '1000' });
    assert.deepStrictEqual(bodyOf(calls, '/charges').local_price, { amount: '1000', currency: 'JPY' });
  });

  // ─── The coupons ───
  test('a-flat-codes-coupon-names-its-currency-at-stripe-and-chargebee', async () => {
    const asked = {};
    const calls = [];

    await withStripe(stripeWith([stripePrice('eur')], asked), () => checkout('stripe', { code: 'WELCOME10OFF' }));
    await withChargebeeRequest(chargebeeSite(calls), () => checkout('chargebee', { code: 'WELCOME10OFF' }));

    assert.strictEqual(asked.coupon.id, 'BEM_WELCOME10OFF_1000EUROFF_ONCE');
    assert.strictEqual(asked.coupon.amount_off, 1000);
    assert.strictEqual(asked.coupon.currency, 'eur');

    const coupon = bodyOf(calls, '/coupons');

    assert.strictEqual(coupon.id, 'BEM_WELCOME10OFF_1000EUROFF_ONCE');
    assert.strictEqual(coupon.discount_amount, 1000);
    assert.strictEqual(coupon.currency_code, 'EUR');
  });

  test('a-code-in-per-cent-keeps-its-id-in-every-currency', async () => {
    const asked = {};
    const calls = [];

    await withStripe(stripeWith([stripePrice('eur')], asked), () => checkout('stripe', { code: 'WELCOME15' }));
    await withChargebeeRequest(chargebeeSite(calls), () => checkout('chargebee', { code: 'WELCOME15' }));

    assert.strictEqual(asked.coupon.id, 'BEM_WELCOME15_15OFF_ONCE');
    assert.strictEqual(bodyOf(calls, '/coupons').id, 'BEM_WELCOME15_15OFF_ONCE');
  });

  // ─── The guest post ───
  test('a-guest-posts-invoice-is-in-the-brands-currency', async (t) => {
    const sent = [];

    t.mock.method(globalThis, 'fetch', async (address, { body }) => {
      sent.push(JSON.parse(body));

      return Response.json({ href: 'https://api-m.paypal.com/v2/invoicing/invoices/INV2-TEST' });
    });

    const res = recordingResponse();
    const ctx = buyerAt('EUR', { req: { method: 'POST', headers: {}, query: {}, body: {} }, res });

    await guestPost({
      ctx,
      omega: ctx.omega,
      user: { authenticated: true, roles: { admin: true } },
      data: { url: 'a-guest-post', title: 'A guest post', invoiceEmail: 'writer@example.com', invoiceUnitAmount: 7000, invoiceNote: '', sendNotification: false },
      analytics: ctx.analytics,
    });

    assert.strictEqual(res.sent.code, 200, JSON.stringify(res.sent.body));

    const invoice = sent.find(({ command }) => command === 'v2/invoicing/invoices').body;

    assert.strictEqual(invoice.detail.currency_code, 'EUR');
    assert.deepStrictEqual(invoice.items[0].unit_amount, { currency_code: 'EUR', value: '70.00' });
  });
});

describe('A brand that sells in another currency now: what a plan bought in dollars gives back', () => {
  test('half-a-month-comes-back-from-stripe-in-the-payments-currency', async (t) => {
    const stripe = stripeAccount({
      subscriptions: [{ id: RESOURCE_ID, status: 'active', latest_invoice: 'in_test_currency', items: subscriptionItems({ product: 'prod_test_premium', interval: 'month', periodStart: PERIOD.start, periodEnd: PERIOD.end, unitAmount: 999, currency: 'usd' }) }],
      invoices: [{ id: 'in_test_currency', status: 'paid', amount_paid: 999, currency: 'usd', created: PERIOD.start, status_transitions: { paid_at: PERIOD.start }, payments: [{ status: 'paid', amount_paid: 999, currency: 'usd', payment: { type: 'payment_intent', payment_intent: 'pi_test_currency' } }] }],
      charges: [{ id: 'ch_test_currency', amount: 999, currency: 'usd', payment_intent: 'pi_test_currency' }],
    });

    const { answer, stored } = await refundHalfway(t, 'stripe', (run) => withStripe(stripe, run));

    assert.strictEqual(stripe.called('refunds.create')[0].args[0].amount, 500);
    assertHalfInDollars(answer, stored);
  });

  test('half-a-month-comes-back-from-chargebee-in-the-payments-currency', async (t) => {
    const calls = [];
    const site = requestReturning({
      [`/subscriptions/${RESOURCE_ID}`]: { subscription: { id: RESOURCE_ID, status: 'active', current_term_start: PERIOD.start, current_term_end: PERIOD.end } },
      [`/invoices?subscription_id[is]=${RESOURCE_ID}&status[is]=paid&sort_by[desc]=date&limit=1`]: { list: [{ invoice: { id: 'inv_test_currency', amount_paid: 999, currency_code: 'USD', paid_at: PERIOD.start } }] },
      '/invoices/inv_test_currency/refund': { invoice: { id: 'inv_test_currency' } },
      [`/subscriptions/${RESOURCE_ID}/cancel_for_items`]: { subscription: { id: RESOURCE_ID, status: 'cancelled' } },
    }, calls, { provider: 'chargebee' });

    const { answer, stored } = await refundHalfway(t, 'chargebee', (run) => withChargebeeRequest(site, run));

    assert.deepStrictEqual(bodyOf(calls, '/invoices/inv_test_currency/refund'), { refund_amount: 500 });
    assertHalfInDollars(answer, stored);
  });

  test('half-a-month-comes-back-from-paypal-in-the-payments-currency', async (t) => {
    const calls = [];
    const paypal = requestReturning({
      [`/v1/billing/subscriptions/${RESOURCE_ID}/transactions?start_time=2025-03-16T00:00:00.000Z&end_time=2026-03-16T00:00:00.000Z`]: {
        transactions: [{ id: 'CAPTURE-TEST', status: 'COMPLETED', time: '2026-03-01T00:00:00Z', amount_with_breakdown: { gross_amount: { value: '9.99', currency_code: 'USD' } } }],
      },
      [`/v1/billing/subscriptions/${RESOURCE_ID}`]: { id: RESOURCE_ID, status: 'ACTIVE', billing_info: { next_billing_time: '2026-03-31T00:00:00Z' } },
      '/v2/payments/captures/CAPTURE-TEST/refund': { id: 'REFUND-TEST' },
      [`/v1/billing/subscriptions/${RESOURCE_ID}/cancel`]: {},
    }, calls);

    const { answer, stored } = await refundHalfway(t, 'paypal', (run) => withPayPalRequest(paypal, run));

    assert.deepStrictEqual(bodyOf(calls, '/v2/payments/captures/CAPTURE-TEST/refund').amount, { value: '5.00', currency_code: 'USD' });
    assertHalfInDollars(answer, stored);
  });

  test('a-thing-bought-once-comes-back-whole-in-the-payments-currency', async () => {
    const refundOf = (provider, around) => around(() => require(`../../dist/omega/routes/payments/refund/providers/${provider}.js`)
      .processOneTimeRefund({ resourceId: 'BUY-TEST', uid: UID, order: { id: ORDER_ID }, ctx: buyerAt('EUR') }));
    const whole = { unitAmount: 4999, currency: 'USD', full: true };

    const askedOfStripe = [];
    const stripe = {
      checkout: { sessions: { retrieve: async (id) => ({ id, payment_intent: 'pi_test_once' }) } },
      refunds: { create: async (params) => { askedOfStripe.push(params); return { id: 're_test_once', amount: 4999, currency: 'usd' }; } },
    };
    assert.deepStrictEqual(await refundOf('stripe', (run) => withStripe(stripe, run)), whole);
    assert.deepStrictEqual(askedOfStripe, [{ payment_intent: 'pi_test_once', reason: 'requested_by_customer' }], 'Stripe gives a payment back whole when it is told no amount');

    const askedOfChargebee = [];
    const site = requestReturning({
      '/invoices/BUY-TEST': { invoice: { id: 'BUY-TEST', amount_paid: 4999, currency_code: 'USD' } },
      '/invoices/BUY-TEST/refund': { invoice: { id: 'BUY-TEST' } },
    }, askedOfChargebee, { provider: 'chargebee' });
    assert.deepStrictEqual(await refundOf('chargebee', (run) => withChargebeeRequest(site, run)), whole);
    assert.deepStrictEqual(bodyOf(askedOfChargebee, '/invoices/BUY-TEST/refund'), { refund_amount: 4999 });

    const askedOfPaypal = [];
    const paypal = requestReturning({
      '/v2/checkout/orders/BUY-TEST': { id: 'BUY-TEST', purchase_units: [{ payments: { captures: [{ id: 'CAPTURE-ONCE', status: 'COMPLETED', amount: { value: '49.99', currency_code: 'USD' } }] } }] },
      '/v2/payments/captures/CAPTURE-ONCE/refund': { id: 'REFUND-ONCE' },
    }, askedOfPaypal);
    assert.deepStrictEqual(await refundOf('paypal', (run) => withPayPalRequest(paypal, run)), whole);
    assert.deepStrictEqual(bodyOf(askedOfPaypal, '/v2/payments/captures/CAPTURE-ONCE/refund').amount, { value: '49.99', currency_code: 'USD' });
  });
});

/**
 * Send an event of a plan through the real pipeline, at a brand that sells it at 4.99 dollars
 * @param {object} price - The amount and the currency of the plan's price, as Stripe names them
 * @returns {Promise<{ stored: object[], warnings: string[] }>} The price the account and the order hold then, and each warning that names the plan
 */
async function planEvent(price) {
  const payload = subscriptionPayload({ uid: UID, orderId: ORDER_ID, resourceId: RESOURCE_ID });
  Object.assign(payload.items.data[0].price, price);

  // What was stored before is neither of the two prices, so a write shows
  const before = paidSubscription({ resourceId: RESOURCE_ID, orderId: ORDER_ID, provider: 'test' });
  before.payment.unitAmount = 299;

  const { store, calls } = await runTrigger({
    uid: UID,
    orderId: ORDER_ID,
    resourceId: RESOURCE_ID,
    eventId: '_test-evt-currency-plan',
    payload,
    seed: subscriberDocs({ uid: UID, orderId: ORDER_ID, resourceId: RESOURCE_ID, provider: 'test', subscription: before }),
  });

  return {
    stored: [store.get(`users/${UID}`).subscription.payment, store.get(`payments-orders/${ORDER_ID}`).unified.payment].map(({ unitAmount, currency }) => ({ unitAmount, currency })),
    warnings: calls.filter(({ level, line }) => level === 'warn' && line.includes(RESOURCE_ID)).map(({ line }) => line),
  };
}

describe('What the account and the order hold of a plan that runs', () => {
  test('its-own-price-and-currency-and-never-what-the-brand-sells-it-for-now', async () => {
    const { stored, warnings } = await planEvent({ unit_amount: 799, currency: 'eur' });

    assert.deepStrictEqual(stored, [{ unitAmount: 799, currency: 'EUR' }, { unitAmount: 799, currency: 'EUR' }]);
    assert.deepStrictEqual(warnings, []);
  });

  test('the-configs-price-where-its-own-names-no-single-amount-with-one-line-that-says-so', async () => {
    // A price in tiers, made by hand at Stripe: a currency and no `unit_amount`
    const { stored, warnings } = await planEvent({ unit_amount: null, currency: 'eur' });

    assert.deepStrictEqual(stored, [{ unitAmount: 499, currency: 'USD' }, { unitAmount: 499, currency: 'USD' }], 'the number and its own currency, never the euro of the plan');
    assert.strictEqual(warnings.length, 1, warnings.join('\n'));
  });
});
