/**
 * Test: what the REAL providers ask their provider to create for a discount code.
 *
 * A coupon is `percent_off` or `amount_off`, and the seeded code table carries
 * both. A percent-only builder sends `percent_off: undefined` for an amount code,
 * which the provider rejects, failing the checkout at its first step.
 *
 * The provider SDK/HTTP seam is the ONE thing stubbed, because creating a coupon
 * needs a live Stripe/Chargebee account; each provider's real `createIntent()`
 * runs. Same technique as one-time-metadata.test.js.
 */
const { withStripe, withChargebeeRequest, requestReturning, stripeError } = require('../../../lib/_webhook-harness.js');
const stripeIntent = require('../../../../dist/omega/routes/payments/intent/providers/stripe.js');
const chargebeeIntent = require('../../../../dist/omega/routes/payments/intent/providers/chargebee.js');
const discountCodes = require('../../../../dist/omega/libraries/payment/discount-codes.js');
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');
const { ownContext } = require('../../../lib/_own-omega.js');

const UID = '_test-intent-coupon-uid';
const ORDER_ID = '2424-6868-1212';

const PERCENT_CODE = 'WELCOME15';
const AMOUNT_CODE = 'WELCOME10OFF';

// A subscription product carrying BOTH providers' ids — the fixture is data, not
// a stand-in: every branch it drives is real code
const PRODUCT = {
  id: 'premium',
  name: 'Premium',
  type: 'subscription',
  unitAmount: { monthly: 4999 },
  stripe: { productId: 'prod_test_premium' },
  chargebee: { itemId: 'premium-item' },
};
const ONE_TIME_PRODUCT = { id: 'launch-kit', name: 'Launch Kit', type: 'one-time', unitAmount: { once: 4999 } };

/**
 * The ctx a provider receives. `omega` is the runner's REAL one — the coupon
 * builders read the brand's currency off its resolved config.
 */
function buildCtx(omega) {
  return ownContext(omega, {}, { user: { auth: { uid: UID, email: `${UID}@example.com` } } }).ctx;
}

function expectedCurrency(config) {
  return config.payment?.currency || 'USD';
}

// ─── Stripe ──────────────────────────────────────────────────────────────────

/**
 * A stand-in SDK that answers the lookups and records the coupon it was asked
 * for. `couponExists` decides whether retrieve() finds one; a miss throws the
 * SDK's own `resource_missing` error, or `lookupError` when given.
 */
function sdkCapturing(captured, { couponExists = false, lookupError = null } = {}) {
  return {
    prices: {
      list: () => [{ id: 'price_test_monthly', unit_amount: 4999, currency: 'usd', recurring: { interval: 'month' }, product: 'prod_test_premium' }],
    },
    customers: {
      search: async () => ({ data: [{ id: 'cus_test_intent_coupon' }] }),
    },
    coupons: {
      retrieve: async (id) => {
        captured.retrieved = id;

        if (couponExists) {
          return { id };
        }

        throw lookupError || stripeError('missing', `No such coupon: '${id}'`);
      },
      create: async (params, options) => {
        captured.created = params;
        captured.createOptions = options;
        return params;
      },
    },
    checkout: {
      sessions: {
        create: async (params) => {
          captured.session = params;
          return { id: 'cs_test_intent_coupon', url: 'https://checkout.example/cs_test_intent_coupon' };
        },
      },
    },
  };
}

async function stripeCheckout(omega, code, options, captured = {}) {
  await withStripe(sdkCapturing(captured, options), () => stripeIntent.createIntent({
    uid: UID,
    orderId: ORDER_ID,
    product: PRODUCT,
    productId: PRODUCT.id,
    frequency: 'monthly',
    trial: false,
    discount: discountCodes.validate(code),
    confirmationUrl: 'https://example.com/success',
    cancelUrl: 'https://example.com/cancel',
    ctx: buildCtx(omega),
  }));

  return captured;
}

// ─── Chargebee ───────────────────────────────────────────────────────────────

const HOSTED_PAGE_ENDPOINTS = { 'subscription': '/hosted_pages/checkout_new_for_items', 'one-time': '/hosted_pages/checkout_one_time_for_items' };

/**
 * A Chargebee checkout of `product` with `code`, each call recorded in `calls`. Chargebee
 * answers the coupon create and the hosted page, `responses` any other endpoint, and the
 * rest (the coupon lookup) with its own 404.
 */
async function chargebeeCheckout(omega, code, { calls = [], responses = {}, product = PRODUCT } = {}) {
  const page = HOSTED_PAGE_ENDPOINTS[product.type];
  const request = requestReturning({
    // Chargebee answers a create with the coupon it was sent, the call just recorded
    '/coupons': () => ({ coupon: calls[calls.length - 1].options.body }),
    [page]: { hosted_page: { id: 'hp_test_intent_coupon', url: 'https://chargebee.example/hp' } },
    ...responses,
  }, calls, { provider: 'chargebee' });

  await withChargebeeRequest(request, () => chargebeeIntent.createIntent({
    uid: UID,
    orderId: ORDER_ID,
    product: product,
    productId: product.id,
    frequency: product.type === 'subscription' ? 'monthly' : 'once',
    trial: false,
    discount: discountCodes.validate(code),
    confirmationUrl: 'https://example.com/success',
    cancelUrl: 'https://example.com/cancel',
    ctx: buildCtx(omega),
  }));

  const lookup = calls.find((call) => call.endpoint.startsWith('/coupons/'));

  return {
    retrieved: lookup?.endpoint.replace('/coupons/', ''),
    created: calls.find((call) => call.endpoint === '/coupons')?.options.body,
    checkout: calls.find((call) => call.endpoint === page)?.options.body,
  };
}

describe('Payment intent: real-provider coupons for both discount shapes', () => {
  test('stripe-an-amount-code-creates-an-amount_off-coupon-in-cents', async () => {
    const { omega, config } = await emulator();
    const captured = await stripeCheckout(omega, AMOUNT_CODE);
    const created = captured.created;

    assert.ok(created, 'The provider should have created a coupon');
    assert.strictEqual(created.amount_off, 1000, 'Stripe takes amount_off in CENTS: $10 is 1000');
    assert.strictEqual(created.currency, expectedCurrency(config).toLowerCase(), 'Stripe requires a currency alongside amount_off');
    assert.strictEqual('percent_off' in created, false, 'An amount coupon must not carry percent_off at all');
    assert.strictEqual(created.duration, 'once', 'Every code is first-charge only');
    assert.strictEqual(created.id, captured.retrieved, 'The id it created is the id it looked for');
    assert.strictEqual(created.id, 'BEM_WELCOME10OFF_1000USDOFF_ONCE', 'The id names the code, the number and its currency');
    assert.strictEqual(captured.session.discounts[0].coupon, created.id, 'The checkout session applies the coupon it just made');
  });

  test('stripe-a-percent-code-is-unchanged', async () => {
    const { omega } = await emulator();
    const captured = await stripeCheckout(omega, PERCENT_CODE);
    const created = captured.created;

    // The id is byte-identical to what it has always been, so coupons already
    // live in a brand's Stripe account keep resolving instead of being
    // duplicated under a new id
    assert.strictEqual(captured.retrieved, `BEM_${PERCENT_CODE}_15OFF_ONCE`, 'The percent coupon id is unchanged');
    assert.strictEqual(created.percent_off, 15, 'A percent coupon still carries percent_off');
    assert.strictEqual('amount_off' in created, false, 'A percent coupon carries no amount_off');
    assert.strictEqual('currency' in created, false, 'A percent coupon needs no currency');
    assert.strictEqual(created.name, `${PERCENT_CODE} (15% off first payment)`, 'The dashboard label is unchanged');
  });

  test('stripe-the-two-shapes-never-share-a-coupon-id', async () => {
    const { omega } = await emulator();
    const amount = await stripeCheckout(omega, AMOUNT_CODE);
    const percent = await stripeCheckout(omega, PERCENT_CODE);

    assert.notStrictEqual(amount.retrieved, percent.retrieved, 'A $10-off coupon and a 15%-off coupon are different coupons');
  });

  test('stripe-an-existing-amount-coupon-is-reused-not-recreated', async () => {
    const { omega } = await emulator();
    const captured = await stripeCheckout(omega, AMOUNT_CODE, { couponExists: true });

    assert.ok(captured.retrieved, 'It should have looked the coupon up');
    assert.strictEqual(captured.created, undefined, 'An existing coupon is reused, never re-created');
    assert.strictEqual(captured.session.discounts[0].coupon, captured.retrieved, 'The session applies the coupon it found');
  });

  test('stripe-a-coupon-lookup-that-cannot-reach-stripe-fails-the-checkout', async () => {
    const { omega } = await emulator();
    const failure = stripeError('unreachable', 'An error occurred with our connection to Stripe.');
    const captured = {};

    await assert.rejects(stripeCheckout(omega, AMOUNT_CODE, { lookupError: failure }, captured), (e) => e === failure, 'The lookup\'s own error ends the checkout');

    assert.ok(captured.retrieved, 'It looked the coupon up');
    assert.strictEqual(captured.created, undefined, 'A lookup that never answered creates no coupon');
  });

  test('chargebee-an-amount-code-creates-a-fixed_amount-coupon', async () => {
    const { omega, config } = await emulator();
    const captured = await chargebeeCheckout(omega, AMOUNT_CODE);
    const created = captured.created;

    assert.ok(created, 'The provider should have created a coupon');
    assert.strictEqual(created.discount_type, 'fixed_amount', 'A flat-dollar code is a fixed_amount coupon');
    assert.strictEqual(created.discount_amount, 1000, 'Chargebee takes the amount in the currency\'s minor unit: $10 is 1000');
    assert.strictEqual(created.currency_code, expectedCurrency(config).toUpperCase(), 'A fixed_amount coupon names its currency');
    assert.strictEqual('discount_percentage' in created, false, 'An amount coupon must not carry a percentage');
    assert.strictEqual(created.duration_type, 'one_time', 'Every code is first-charge only');
    assert.strictEqual(created.id, captured.retrieved, 'The id it created is the id it looked for');
    assert.strictEqual(created.id, 'BEM_WELCOME10OFF_1000USDOFF_ONCE', 'The id is the one Stripe\'s coupon has');
    assert.strictEqual(captured.checkout.coupon_ids[0], created.id, 'The hosted page applies the coupon it just made');
  });

  test('chargebee-a-one-time-charge-is-the-list-price-with-the-coupon-beside-it', async () => {
    const { omega } = await emulator();
    const { created, checkout } = await chargebeeCheckout(omega, AMOUNT_CODE, { product: ONE_TIME_PRODUCT });

    assert.deepStrictEqual(checkout.charges.amount, [4999], 'Chargebee takes the coupon off on its own page');
    assert.strictEqual(created.discount_amount, 1000);
    assert.deepStrictEqual(checkout.coupon_ids, [created.id]);
  });

  test('chargebee-a-percent-code-is-unchanged', async () => {
    const { omega } = await emulator();
    const captured = await chargebeeCheckout(omega, PERCENT_CODE);
    const created = captured.created;

    assert.strictEqual(captured.retrieved, `BEM_${PERCENT_CODE}_15OFF_ONCE`, 'The percent coupon id is unchanged');
    assert.strictEqual(created.discount_type, 'percentage', 'A percent code is still a percentage coupon');
    assert.strictEqual(created.discount_percentage, 15, 'It still carries its percentage');
    assert.strictEqual('discount_amount' in created, false, 'A percent coupon carries no amount');
    assert.strictEqual('currency_code' in created, false, 'A percent coupon needs no currency');
    assert.strictEqual(created.apply_on, 'invoice_amount', 'Unchanged: the coupon applies to the invoice amount');
  });

  test('chargebee-a-coupon-lookup-that-fails-fails-the-checkout', async () => {
    const { omega } = await emulator();
    const calls = [];
    const lookup = `/coupons/BEM_${PERCENT_CODE}_15OFF_ONCE`;
    const failure = Object.assign(new Error('Chargebee API 503: Service Unavailable'), { statusCode: 503 });
    const lookupFails = () => {
      throw failure;
    };

    await assert.rejects(chargebeeCheckout(omega, PERCENT_CODE, { calls, responses: { [lookup]: lookupFails } }), (e) => e === failure, 'The lookup\'s own error ends the checkout');

    assert.ok(calls.some((call) => call.endpoint === lookup), 'It looked the coupon up');
    assert.strictEqual(calls.some((call) => call.endpoint === '/coupons'), false, 'A lookup that never answered creates no coupon');
  });
});
