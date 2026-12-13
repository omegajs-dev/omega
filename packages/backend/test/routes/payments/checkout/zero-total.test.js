/**
 * Test: a code that covers the WHOLE price never reaches PayPal or Coinbase.
 *
 * Their prices are computed here and SENT, and `applyToAmount()` floors at zero,
 * a $0.00 order neither API accepts. `chargeableAmount()` (libraries/payment/
 * discount-codes.js) is the ONE place that refuses it, for both providers, its
 * Error coded 400 so the checkout names the code and the price. This suite
 * proves the refusal, its message, its 400, and that no provider call was made;
 * the wire response is an emulator case. The HTTP call is the one stub: a real
 * order needs live credentials.
 */
const paypalIntent = require('../../../../dist/omega/routes/payments/intent/providers/paypal.js');
const coinbaseIntent = require('../../../../dist/omega/routes/payments/intent/providers/coinbase.js');
const PayPal = require('../../../../dist/omega/libraries/payment/providers/paypal.js');
const Coinbase = require('../../../../dist/omega/libraries/payment/providers/coinbase.js');
const discountCodes = require('../../../../dist/omega/libraries/payment/discount-codes.js');
const registry = require('../../../../dist/omega/libraries/payment/providers/index.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-zero-total-buyer';
const ORDER_ID = '_test-order-zero-total';
const CONFIRMATION_URL = 'https://example.test/payment/confirmation?orderId=_test-order-zero-total';
const CANCEL_URL = 'https://example.test/payment/checkout?product=pocket-guide&payment=cancelled';

// The shipped flat-dollar code, and the two prices it can swallow whole: a
// cheap one-time buy and a cheap monthly plan. $9.99 is the interesting one:
// the code is worth MORE than the charge, so applyToAmount() floors it at zero.
const AMOUNT_CODE = 'WELCOME10OFF';
const CHEAP_ONE_TIME = { id: 'pocket-guide', name: 'Pocket Guide', type: 'one-time', prices: { once: 9.99 } };
const CHEAP_PLAN = { id: 'pocket-plan', name: 'Pocket Plan', type: 'subscription', prices: { monthly: 10 }, paypal: { productId: 'PROD-TEST' } };
const TRIAL_PLAN = { ...CHEAP_PLAN, trial: { days: 7 } };

// What PayPal answers each endpoint with, if it is ever reached at all
const PLANS_RESPONSE = {
  plans: [
    {
      id: 'P-TEST-MONTHLY',
      status: 'ACTIVE',
      billing_cycles: [
        { tenure_type: 'REGULAR', sequence: 1, total_cycles: 0, frequency: { interval_unit: 'MONTH', interval_count: 1 }, pricing_scheme: { fixed_price: { value: '10.00', currency_code: 'USD' } } },
      ],
    },
    {
      id: 'P-TEST-MONTHLY-TRIAL',
      status: 'ACTIVE',
      billing_cycles: [
        { tenure_type: 'TRIAL', sequence: 1, total_cycles: 7, frequency: { interval_unit: 'DAY', interval_count: 1 }, pricing_scheme: { fixed_price: { value: '0', currency_code: 'USD' } } },
        { tenure_type: 'REGULAR', sequence: 2, total_cycles: 0, frequency: { interval_unit: 'MONTH', interval_count: 1 }, pricing_scheme: { fixed_price: { value: '10.00', currency_code: 'USD' } } },
      ],
    },
  ],
};
const ORDER_RESPONSE = {
  id: '5O190127TN364715T',
  status: 'PAYER_ACTION_REQUIRED',
  links: [{ rel: 'payer-action', href: 'https://www.paypal.com/checkoutnow?token=5O190127TN364715T' }],
};
const SUBSCRIPTION_RESPONSE = {
  id: 'I-BW452GLLEP1G',
  status: 'APPROVAL_PENDING',
  links: [{ rel: 'approve', href: 'https://www.paypal.com/webapps/billing/subscriptions?ba_token=BA-1' }],
};
const CHARGE_RESPONSE = {
  data: {
    id: '00000000-0000-4000-8000-000000000001',
    code: 'ABCD1234',
    hosted_url: 'https://commerce.coinbase.com/charges/ABCD1234',
  },
};

/** A logger the provider can talk to, with no omega behind it */
function testCtx() {
  const lines = [];

  return { lines, log: (line) => lines.push(line), warn: (line) => lines.push(line), error: (line) => lines.push(line) };
}

/** Run fn with both libraries' HTTP call replaced by a recorder, restored afterwards */
async function withProviderCalls(fn) {
  const calls = [];
  const realPayPal = PayPal.request;
  const realCoinbase = Coinbase.request;

  PayPal.request = async (endpoint, options) => {
    calls.push({ provider: 'paypal', endpoint, options });

    if (endpoint.startsWith('/v1/billing/plans')) {
      return JSON.parse(JSON.stringify(PLANS_RESPONSE));
    }

    if (endpoint.startsWith('/v1/billing/subscriptions')) {
      return JSON.parse(JSON.stringify(SUBSCRIPTION_RESPONSE));
    }

    return JSON.parse(JSON.stringify(ORDER_RESPONSE));
  };

  Coinbase.request = async (endpoint, options) => {
    calls.push({ provider: 'coinbase', endpoint, options });

    return JSON.parse(JSON.stringify(CHARGE_RESPONSE));
  };

  try {
    return { calls, result: await fn(calls), error: null };
  } catch (e) {
    return { calls, result: null, error: e };
  } finally {
    PayPal.request = realPayPal;
    Coinbase.request = realCoinbase;
  }
}

/** One checkout attempt against a provider module, with the HTTP calls recorded */
function checkout(provider, { product, frequency, trial, discount }) {
  return withProviderCalls(() => provider.createIntent({
    uid: UID,
    orderId: ORDER_ID,
    product,
    productId: product.id,
    frequency: frequency || (product.type === 'one-time' ? 'once' : 'monthly'),
    trial: !!trial,
    discount: discount === undefined ? discountCodes.validate(AMOUNT_CODE) : discount,
    confirmationUrl: CONFIRMATION_URL,
    cancelUrl: CANCEL_URL,
    ctx: testCtx(),
  }));
}

describe('A fully discounted checkout is refused before PayPal or Coinbase is called', () => {
  test('the-code-really-does-cover-these-prices', async () => {
    // Pinned against the discount-codes SSOT, so a repriced code fails here
    // rather than quietly making every case below prove nothing
    assert.strictEqual(discountCodes.DISCOUNT_CODES[AMOUNT_CODE].amount, 10, `${AMOUNT_CODE} should be $10 off`);
    assert.strictEqual(discountCodes.applyToAmount(CHEAP_ONE_TIME.prices.once, discountCodes.validate(AMOUNT_CODE)), 0, '$10 off $9.99 floors at $0');
    assert.strictEqual(discountCodes.applyToAmount(CHEAP_PLAN.prices.monthly, discountCodes.validate(AMOUNT_CODE)), 0, '$10 off $10.00 is exactly $0');
  });

  test('paypal-one-time-refuses-and-creates-no-order', async () => {
    const { calls, error } = await checkout(paypalIntent, { product: CHEAP_ONE_TIME });

    assert.ok(error, 'A $0.00 v2 Order is refused, not sent');
    assert.strictEqual(error.code, 400, 'Coded 400, so the intent route answers the buyer instead of its neutral 500');
    assert.match(error.message, /WELCOME10OFF/, 'The message names the code the buyer entered');
    assert.match(error.message, /\$9\.99/, 'And the price it covered');
    assert.match(error.message, /nothing for PayPal to charge/, 'And says why this payment method cannot be used');
    assert.strictEqual(calls.length, 0, 'PayPal was never called');
  });

  test('paypal-subscription-refuses-before-the-plan-lookup', async () => {
    const { calls, error } = await checkout(paypalIntent, { product: CHEAP_PLAN });

    assert.ok(error, 'A $0.00 setup fee is refused, not sent');
    assert.strictEqual(error.code, 400, 'Coded 400 like the one-time refusal');
    assert.match(error.message, /WELCOME10OFF/, 'The message names the code');
    assert.match(error.message, /\$10\.00/, 'And the period price it covered');
    assert.strictEqual(calls.length, 0, 'Not even the plan lookup ran: PayPal is untouched');
  });

  test('coinbase-refuses-and-creates-no-charge', async () => {
    const { calls, error } = await checkout(coinbaseIntent, { product: CHEAP_ONE_TIME });

    assert.ok(error, 'A $0.00 crypto charge is refused, not sent');
    assert.strictEqual(error.code, 400, 'Coded 400, the same refusal from the same helper');
    assert.match(error.message, /WELCOME10OFF/, 'The message names the code');
    assert.match(error.message, /\$9\.99/, 'And the price it covered');
    assert.match(error.message, /nothing for Coinbase Commerce to charge/, 'And names the method that cannot take it');
    assert.strictEqual(calls.length, 0, 'Coinbase was never called');
  });

  test('a-zero-checkout-on-every-provider-follows-its-descriptor', async () => {
    // The registry decides, never a provider name: a provider whose row
    // takes a $0 charge is handed one, and every other is refused before
    // its API is called, for each product type it sells
    const code = discountCodes.validate(AMOUNT_CODE);

    for (const descriptor of Object.values(registry.PAYMENT_PROVIDERS)) {
      if (descriptor.acceptsZeroCharge) {
        assert.strictEqual(discountCodes.chargeableAmount(CHEAP_ONE_TIME.prices.once, code, { provider: descriptor.id }), 0, `${descriptor.name} takes the $0 checkout`);
        continue;
      }

      const intent = require(`../../../../dist/omega/routes/payments/intent/providers/${descriptor.id}.js`);
      const products = [descriptor.oneTime && CHEAP_ONE_TIME, descriptor.subscriptions && CHEAP_PLAN].filter(Boolean);

      for (const product of products) {
        const { calls, error } = await checkout(intent, { product });

        assert.strictEqual(error?.code, 400, `${descriptor.name} refuses a $0 ${product.type} as a 400, got ${error?.message}`);
        assert.match(error.message, new RegExp(`nothing for ${descriptor.name} to charge`), 'naming the provider');
        assert.strictEqual(calls.length, 0, `${descriptor.name} was never called`);
      }
    }
  });

  test('a-code-that-leaves-something-to-charge-still-sells', async () => {
    // The guard fires on ZERO, never on "discounted": a partial code must
    // still reach both providers
    const partial = { valid: true, code: 'SAVE10', percent: 10, duration: 'once' };

    const order = await checkout(paypalIntent, { product: CHEAP_ONE_TIME, discount: partial });
    assert.strictEqual(order.error, null, `A 10% code still buys, got ${order.error?.message}`);
    assert.strictEqual(JSON.parse(order.calls[0].options.body).purchase_units[0].amount.value, '8.99', '10% off $9.99');

    const charge = await checkout(coinbaseIntent, { product: CHEAP_ONE_TIME, discount: partial });
    assert.strictEqual(charge.error, null, `And still buys in crypto, got ${charge.error?.message}`);
    assert.strictEqual(charge.calls[0].options.body.local_price.amount, '8.99', 'The same discounted charge');

    const subscription = await checkout(paypalIntent, { product: CHEAP_PLAN, discount: partial });
    assert.strictEqual(subscription.error, null, `And a plan's first period still discounts, got ${subscription.error?.message}`);
    const body = JSON.parse(subscription.calls.find(c => c.endpoint === '/v1/billing/subscriptions').options.body);
    assert.strictEqual(body.plan.payment_preferences.setup_fee.value, '9.00', '10% off $10.00, charged at approval');
  });

  test('a-free-trial-charges-nothing-today-and-is-not-this-refusal', async () => {
    // A trial subscription really does charge $0 today, through the plan's
    // own TRIAL cycle rather than an amount we send: so the guard must not
    // read it as a fully discounted checkout
    const { calls, error } = await checkout(paypalIntent, { product: TRIAL_PLAN, trial: true });

    assert.strictEqual(error, null, `A trial checkout is untouched, got ${error?.message}`);

    const body = JSON.parse(calls.find(c => c.endpoint === '/v1/billing/subscriptions').options.body);

    assert.strictEqual(body.plan_id, 'P-TEST-MONTHLY-TRIAL', 'The trial twin, which charges nothing today');
    assert.strictEqual(body.plan, undefined, 'And no setup fee to refuse');
  });

  test('a-priceless-product-keeps-its-own-refusal', async () => {
    // A product configured at no price is a CONFIG hole, not a discounted
    // checkout: every provider already refuses it in its own words, and
    // this guard must not take that sentence over
    const free = { ...CHEAP_ONE_TIME, prices: { once: 0 } };
    const freePlan = { ...CHEAP_PLAN, prices: { monthly: 0 } };

    const order = await checkout(paypalIntent, { product: free, discount: null });
    assert.match(order.error.message, /No one-time price configured/, 'PayPal says what is actually wrong');
    assert.strictEqual(order.error.code, undefined, 'And it is a fault, not a buyer-facing 400');

    const charge = await checkout(coinbaseIntent, { product: free, discount: null });
    assert.match(charge.error.message, /No one-time price configured/, 'Coinbase says the same');

    const subscription = await checkout(paypalIntent, { product: freePlan, discount: null });
    assert.match(subscription.error.message, /No price configured/, 'And the plan lookup keeps its own words');
  });
});
