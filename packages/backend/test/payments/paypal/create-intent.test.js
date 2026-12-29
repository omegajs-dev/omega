/**
 * Test: PayPal createIntent(), what each checkout is created at.
 *
 * Neither a v2 Order nor a subscription carries a coupon object, so a validated
 * code comes off the order price here, and a subscription's discounted first
 * period rides as a setup fee while the plan's own cycles start a period later.
 * A product with trial days carries TWIN plans per interval, one with the TRIAL
 * cycle and one without: WHICH PLAN is subscribed to decides the trial.
 *
 * The HTTP call is the one thing stubbed: a real order needs live credentials.
 */
const intentProvider = require('../../../dist/omega/routes/payments/intent/providers/paypal.js');
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { withPayPalRequest, requestReturning, paypalPlanList } = require('../../lib/_webhook-harness.js');

const UID = '_test-paypal-buyer';
const ORDER_ID = '_test-order-paypal-1';
const CONFIRMATION_URL = 'https://example.test/payment/confirmation?orderId=_test-order-paypal-1';
const CANCEL_URL = 'https://example.test/payment/checkout?product=launch-kit&payment=cancelled';

const ONE_TIME_PRODUCT = { id: 'launch-kit', name: 'Starter Library', type: 'one-time', unitAmount: { once: 4999 } };
const SUBSCRIPTION_PRODUCT = { id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { monthly: 2000, annually: 20000 }, paypal: { productId: 'PROD-TEST' } };

// What PayPal answers a POST /v2/checkout/orders with
const ORDER_RESPONSE = {
  id: '5O190127TN364715T',
  status: 'PAYER_ACTION_REQUIRED',
  links: [
    { rel: 'self', href: 'https://api-m.paypal.com/v2/checkout/orders/5O190127TN364715T' },
    { rel: 'payer-action', href: 'https://www.paypal.com/checkoutnow?token=5O190127TN364715T' },
  ],
};

// The plans the manager's payment walk creates: ONE infinite REGULAR cycle each, so
// a discount cannot ride a cycle override (it would re-price every renewal). A trial
// twin per interval sits in this one list too, since both share the catalog product:
// the checkout picks by trial-cycle presence.
const PLANS_RESPONSE = {
  plans: [
    {
      id: 'P-TEST-MONTHLY',
      status: 'ACTIVE',
      billing_cycles: [
        { tenure_type: 'REGULAR', sequence: 1, total_cycles: 0, frequency: { interval_unit: 'MONTH', interval_count: 1 }, pricing_scheme: { fixed_price: { value: '20.00', currency_code: 'USD' } } },
      ],
    },
    {
      id: 'P-TEST-MONTHLY-TRIAL',
      status: 'ACTIVE',
      billing_cycles: [
        { tenure_type: 'TRIAL', sequence: 1, total_cycles: 7, frequency: { interval_unit: 'DAY', interval_count: 1 }, pricing_scheme: { fixed_price: { value: '0', currency_code: 'USD' } } },
        { tenure_type: 'REGULAR', sequence: 2, total_cycles: 0, frequency: { interval_unit: 'MONTH', interval_count: 1 }, pricing_scheme: { fixed_price: { value: '20.00', currency_code: 'USD' } } },
      ],
    },
    {
      id: 'P-TEST-ANNUAL',
      status: 'ACTIVE',
      billing_cycles: [
        { tenure_type: 'REGULAR', sequence: 1, total_cycles: 0, frequency: { interval_unit: 'YEAR', interval_count: 1 }, pricing_scheme: { fixed_price: { value: '200.00', currency_code: 'USD' } } },
      ],
    },
    {
      id: 'P-TEST-ANNUAL-TRIAL',
      status: 'ACTIVE',
      billing_cycles: [
        { tenure_type: 'TRIAL', sequence: 1, total_cycles: 7, frequency: { interval_unit: 'DAY', interval_count: 1 }, pricing_scheme: { fixed_price: { value: '0', currency_code: 'USD' } } },
        { tenure_type: 'REGULAR', sequence: 2, total_cycles: 0, frequency: { interval_unit: 'YEAR', interval_count: 1 }, pricing_scheme: { fixed_price: { value: '200.00', currency_code: 'USD' } } },
      ],
    },
  ],
};

// A trial product, sharing SUBSCRIPTION_PRODUCT's catalog product (so both
// twins above are its plans)
const TRIAL_PRODUCT = { ...SUBSCRIPTION_PRODUCT, trial: { days: 7 } };

// What PayPal answers a POST /v1/billing/subscriptions with
const SUBSCRIPTION_RESPONSE = {
  id: 'I-BW452GLLEP1G',
  status: 'APPROVAL_PENDING',
  links: [
    { rel: 'self', href: 'https://api-m.paypal.com/v1/billing/subscriptions/I-BW452GLLEP1G' },
    { rel: 'approve', href: 'https://www.paypal.com/webapps/billing/subscriptions?ba_token=BA-1' },
  ],
};

const { ctx } = ownContext(ownOmega());

/**
 * PayPal answering each endpoint the checkout asks for with its fixture: the plan list of
 * catalog product `productId` with `plans` (a body, or a function called)
 */
function paypalAnswering(calls, { productId = SUBSCRIPTION_PRODUCT.paypal.productId, plans = PLANS_RESPONSE } = {}) {
  return requestReturning({
    '/v2/checkout/orders': ORDER_RESPONSE,
    '/v1/billing/subscriptions': SUBSCRIPTION_RESPONSE,
    [paypalPlanList(productId)]: plans,
  }, calls);
}

function createIntent({ plans, ...options }, calls) {
  return withPayPalRequest(paypalAnswering(calls, { plans }), () => {
    return intentProvider.createIntent({
      uid: UID,
      orderId: ORDER_ID,
      product: ONE_TIME_PRODUCT,
      productId: ONE_TIME_PRODUCT.id,
      frequency: 'once',
      trial: false,
      discount: null,
      confirmationUrl: CONFIRMATION_URL,
      cancelUrl: CANCEL_URL,
      ctx,
      ...options,
    });
  });
}

/** The amount the order was actually created at */
function amountOf(call) {
  return JSON.parse(call.options.body).purchase_units[0].amount.value;
}

/** Ask for a monthly subscription instead of the one-time buy */
function createSubscriptionIntent(options, calls) {
  return createIntent({
    product: SUBSCRIPTION_PRODUCT,
    productId: SUBSCRIPTION_PRODUCT.id,
    frequency: 'monthly',
    ...options,
  }, calls);
}

/** The body of the POST /v1/billing/subscriptions call */
function subscriptionBody(calls) {
  const call = calls.find(c => c.endpoint === '/v1/billing/subscriptions');

  return call ? JSON.parse(call.options.body) : null;
}

/** A plan list from a product the manager has not re-walked yet: trial twin only */
function trialTwinOnlyRequest(calls, productId) {
  return paypalAnswering(calls, {
    productId,
    plans: () => ({ plans: structuredClone(PLANS_RESPONSE.plans.filter(p => p.billing_cycles.some(c => c.tenure_type === 'TRIAL'))) }),
  });
}

/** How many days out a subscription's own billing was told to start */
function daysUntil(startTime) {
  return (new Date(startTime).getTime() - Date.now()) / 86400000;
}

describe('PayPal createIntent(): what the buyer is charged today', () => {
  test('charges-the-list-price-with-no-discount', async () => {
    const calls = [];
    await createIntent({}, calls);

    assert.strictEqual(calls.length, 1, 'Exactly one API call');
    assert.strictEqual(calls[0].endpoint, '/v2/checkout/orders', 'A one-time buy is a v2 Order');
    assert.strictEqual(amountOf(calls[0]), '49.99', 'The full price, undiscounted');
  });

  test('a-validated-discount-comes-off-the-order', async () => {
    // The confirmation URL quotes this same number, so charging the list
    // price here sold a $49.99 order against a $44.99 receipt
    const calls = [];
    await createIntent({ discount: { valid: true, code: 'SAVE10', percent: 10, unitAmount: 0 } }, calls);

    assert.strictEqual(amountOf(calls[0]), '44.99', '10% off $49.99');
  });

  test('a-flat-discount-comes-off-too', async () => {
    const calls = [];
    await createIntent({ discount: { valid: true, code: 'WELCOME10OFF', percent: 0, unitAmount: 1000 } }, calls);

    assert.strictEqual(amountOf(calls[0]), '39.99', '$10 off $49.99');
  });

  test('a-subscription-with-no-code-pays-the-plan-price', async () => {
    const calls = [];
    await createSubscriptionIntent({}, calls);

    const body = subscriptionBody(calls);

    assert.strictEqual(body.plan_id, 'P-TEST-MONTHLY', 'The plan the manager created for $20.00 monthly');
    assert.strictEqual(body.plan, undefined, 'Nothing overridden: the plan charges its own $20.00 today');
    assert.strictEqual(body.start_time, undefined, 'Nothing to defer: PayPal starts the plan now');
  });

  test('a-percent-code-discounts-the-subscriptions-first-period', async () => {
    // The confirmation URL quotes this same number for a subscription, so a
    // full-price plan charge here sold $20.00 against an $18.00 receipt
    const calls = [];
    await createSubscriptionIntent({ discount: { valid: true, code: 'SAVE10', percent: 10, unitAmount: 0 } }, calls);

    const body = subscriptionBody(calls);

    assert.strictEqual(body.plan.payment_preferences.setup_fee.value, '18.00', '10% off $20.00, charged at approval');
    assert.strictEqual(body.plan.payment_preferences.setup_fee.currency_code, 'USD', 'The plan currency');
    assert.strictEqual(body.plan.billing_cycles, undefined, 'The plan cycles stand, so every renewal is still $20.00');
    assert.ok(daysUntil(body.start_time) >= (27), 'The plan bills a month out, so today is the discounted fee alone');
    assert.ok(daysUntil(body.start_time) <= (32), 'The plan bills a month out, so today is the discounted fee alone');
  });

  test('a-flat-code-discounts-the-subscription-too', async () => {
    const calls = [];
    await createSubscriptionIntent({ discount: { valid: true, code: 'WELCOME10OFF', percent: 0, unitAmount: 1000 } }, calls);

    assert.strictEqual(subscriptionBody(calls).plan.payment_preferences.setup_fee.value, '10.00', '$10 off $20.00');
  });

  test('fifteen-percent-off-9-99-is-8-49-on-both-paths', async () => {
    const discount = { valid: true, code: 'WELCOME15', percent: 15, duration: 'once' };
    const plan = {
      id: 'P-TEST-999',
      status: 'ACTIVE',
      billing_cycles: [
        { tenure_type: 'REGULAR', sequence: 1, total_cycles: 0, frequency: { interval_unit: 'MONTH', interval_count: 1 }, pricing_scheme: { fixed_price: { value: '9.99', currency_code: 'USD' } } },
      ],
    };
    const orderCalls = [];
    const subscriptionCalls = [];

    await createIntent({ product: { ...ONE_TIME_PRODUCT, unitAmount: { once: 999 } }, discount }, orderCalls);
    await createSubscriptionIntent({ product: { ...SUBSCRIPTION_PRODUCT, unitAmount: { monthly: 999 } }, plans: { plans: [plan] }, discount }, subscriptionCalls);

    const body = subscriptionBody(subscriptionCalls);

    assert.strictEqual(amountOf(orderCalls[0]), '8.49', 'The one-time order');
    assert.strictEqual(body.plan.payment_preferences.setup_fee.value, '8.49', 'The first period of the plan');
    assert.strictEqual(body.plan_id, 'P-TEST-999', 'The plan at 9.99, which every renewal is charged by');
    assert.strictEqual(body.plan.billing_cycles, undefined, 'And its cycles stand');
  });

  test('half-of-19-99-is-10-00-since-half-a-cent-goes-up', async () => {
    // The page and the address after it work out the same 10.00
    const calls = [];
    await createIntent({ product: { ...ONE_TIME_PRODUCT, unitAmount: { once: 1999 } }, discount: { valid: true, code: 'HALF', percent: 50, duration: 'once' } }, calls);

    assert.strictEqual(amountOf(calls[0]), '10.00');
  });

  test('an-annual-code-defers-billing-a-year', async () => {
    const calls = [];
    await createSubscriptionIntent({ frequency: 'annually', discount: { valid: true, code: 'SAVE10', percent: 10, unitAmount: 0 } }, calls);

    const body = subscriptionBody(calls);

    assert.strictEqual(body.plan_id, 'P-TEST-ANNUAL', 'The annual plan');
    assert.strictEqual(body.plan.payment_preferences.setup_fee.value, '180.00', '10% off $200.00');
    assert.ok(daysUntil(body.start_time) >= (360), 'A period out is a YEAR here, not a month');
    assert.ok(daysUntil(body.start_time) <= (370), 'A period out is a YEAR here, not a month');
  });

  test('a-discounted-plan-starts-one-utc-month-out-in-any-zone', async (t) => {
    // The zone belongs to the whole process, so the case sets it and puts it back;
    // Los Angeles moves its clocks on Mar 8, between the two dates
    t.after(applyEnv({ TZ: 'America/Los_Angeles' }));
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-02-20T07:30:00.000Z') });
    const calls = [];
    await createSubscriptionIntent({ discount: { valid: true, code: 'SAVE10', percent: 10, unitAmount: 0 } }, calls);

    assert.strictEqual(subscriptionBody(calls).start_time, '2026-03-20T07:30:00.000Z', 'one UTC month after now, not an hour early from a local-time step');
  });

  test('a-free-trial-charges-nothing-today-even-with-a-code', async () => {
    // The confirmation URL quotes $0 for a trial, and a setup fee would be a
    // real charge on day zero against that quote
    const calls = [];
    await createSubscriptionIntent({ product: TRIAL_PRODUCT, trial: true, discount: { valid: true, code: 'SAVE10', percent: 10, unitAmount: 0 } }, calls);

    const body = subscriptionBody(calls);

    assert.strictEqual(body.plan_id, 'P-TEST-MONTHLY-TRIAL', 'The TRIAL twin: the free cycle lives on the plan');
    assert.strictEqual(body.plan, undefined, 'No setup fee: the plan trial cycle charges nothing today');
    assert.strictEqual(body.start_time, undefined, 'The trial cycle starts immediately');
  });

  test('a-trial-product-bought-without-the-trial-takes-the-no-trial-twin', async () => {
    // Skipping the trial is a PLAN choice: the no-trial twin has no free
    // cycle on it, so the buyer is charged the plan's price at approval and
    // reads as paying from day one
    const calls = [];
    await createSubscriptionIntent({ product: TRIAL_PRODUCT, trial: false }, calls);

    const body = subscriptionBody(calls);

    assert.strictEqual(body.plan_id, 'P-TEST-MONTHLY', 'The skip-trial twin, not the one carrying the TRIAL cycle');
    assert.strictEqual(body.plan, undefined, 'No override: the plan charges its own $20.00 today');
    assert.strictEqual(body.start_time, undefined, 'No trial cycle to outrun, so nothing is deferred');
  });

  test('a-returning-buyers-code-discounts-a-trial-products-first-period', async () => {
    // A trial product carries no discount carve-out: the winback codes
    // target exactly this buyer, and the confirmation page quotes $16.00
    const calls = [];
    await createSubscriptionIntent({ product: TRIAL_PRODUCT, trial: false, discount: { valid: true, code: 'COMEBACK20', percent: 20, unitAmount: 0 } }, calls);

    const body = subscriptionBody(calls);

    assert.strictEqual(body.plan_id, 'P-TEST-MONTHLY', 'Still the skip-trial twin');
    assert.strictEqual(body.plan.payment_preferences.setup_fee.value, '16.00', '20% off $20.00, charged at approval');
    assert.ok(daysUntil(body.start_time) >= (27), 'The plan bills a month out, so today is the discounted fee alone');
    assert.ok(daysUntil(body.start_time) <= (32), 'The plan bills a month out, so today is the discounted fee alone');
  });

  test('a-trial-product-with-no-skip-trial-twin-yet-refuses-loudly', async () => {
    // The manager mints the twin; until that walk runs there is no plan to
    // sell a trial-skipping buyer, and a silent fall back to the trial twin
    // would hand them a free period they were not owed
    const calls = [];
    const product = { ...TRIAL_PRODUCT, paypal: { productId: 'PROD-TRIAL-ONLY' } };

    let threw = null;

    try {
      await withPayPalRequest(trialTwinOnlyRequest(calls, product.paypal.productId), () => intentProvider.createIntent({
        uid: UID,
        orderId: ORDER_ID,
        product,
        productId: product.id,
        frequency: 'monthly',
        trial: false,
        discount: null,
        confirmationUrl: CONFIRMATION_URL,
        cancelUrl: CANCEL_URL,
        ctx,
      }));
    } catch (e) {
      threw = e;
    }

    assert.ok(threw, 'A missing twin refuses the checkout');
    assert.match(threw.message, /No active PayPal plan/, 'The existing plan-lookup refusal');
    assert.match(threw.message, /without a trial/, 'And it names the twin that is missing, so the fix is a manage run');
    assert.strictEqual(subscriptionBody(calls), null, 'Nothing was created');
  });
});
