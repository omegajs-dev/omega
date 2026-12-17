/**
 * The payment walk's two plan-minting clients, PayPal's `createPlan` and Stripe's
 * `createRecurringPrice`, build the billing unit each cadence renews on. Each
 * client is real; only its one call out to the provider is recorded instead of sent.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { PayPalAPI } = require('../../src/services/payment/lib/paypal-api.js');
const { StripeAPI } = require('../../src/services/payment/lib/stripe-api.js');

// The unit each cadence renews on, as PayPal spells it
const PAYPAL_UNITS = [['daily', 'DAY'], ['weekly', 'WEEK'], ['monthly', 'MONTH'], ['annually', 'YEAR']];

// A PayPal client whose request to PayPal is recorded instead of sent
function recordingPayPal() {
  const api = new PayPalAPI('fixture-client-id', 'fixture-client-secret');
  const sent = [];

  api.makeRequest = async (method, path, body) => {
    sent.push({ method, path, body });
    return { id: 'P-NEW' };
  };

  return { api, sent };
}

// A Stripe client whose price create is recorded instead of sent; the SDK builds with no call to Stripe
function recordingStripe() {
  const api = new StripeAPI('sk_test_fixture_payment_clients');
  const sent = [];

  api.stripe.prices.create = async (params) => {
    sent.push(params);
    return { id: 'price_new', ...params };
  };

  return { api, sent };
}

describe('payment-clients', () => {
  test('paypal createPlan: one regular cycle on each cadence\'s unit', async () => {
    for (const [interval, unit] of PAYPAL_UNITS) {
      const { api, sent } = recordingPayPal();

      await api.createPlan({ productId: 'PROD-1', name: `Plus (${interval})`, interval, amount: 9.5 });

      assert.deepStrictEqual(sent.map(({ method, path }) => [method, path]), [['POST', '/v1/billing/plans']]);
      assert.deepStrictEqual(sent[0].body.billing_cycles, [{
        frequency: { interval_unit: unit, interval_count: 1 },
        tenure_type: 'REGULAR',
        sequence: 1,
        total_cycles: 0,
        pricing_scheme: { fixed_price: { value: '9.50', currency_code: 'USD' } },
      }], `${interval} bills on ${unit}`);
    }
  });

  test('paypal createPlan: a trial is a free daily cycle ahead of the regular one', async () => {
    for (const [interval, unit] of PAYPAL_UNITS) {
      const { api, sent } = recordingPayPal();

      await api.createPlan({ productId: 'PROD-1', name: `Plus (${interval})`, interval, amount: 20, trialDays: 14 });

      assert.deepStrictEqual(sent[0].body.billing_cycles, [
        {
          frequency: { interval_unit: 'DAY', interval_count: 1 },
          tenure_type: 'TRIAL',
          sequence: 1,
          total_cycles: 14,
          pricing_scheme: { fixed_price: { value: '0', currency_code: 'USD' } },
        },
        {
          frequency: { interval_unit: unit, interval_count: 1 },
          tenure_type: 'REGULAR',
          sequence: 2,
          total_cycles: 0,
          pricing_scheme: { fixed_price: { value: '20.00', currency_code: 'USD' } },
        },
      ], `a ${interval} trial plan bills on ${unit} after its 14 days`);
    }
  });

  test('paypal createPlan: an unknown cadence throws and mints nothing', async () => {
    const { api, sent } = recordingPayPal();

    await assert.rejects(api.createPlan({ productId: 'PROD-1', name: 'Plus', interval: 'fortnightly', amount: 10 }), { message: 'Unknown cadence "fortnightly"' });
    assert.deepStrictEqual(sent, [], 'no plan reaches PayPal on a guessed unit');
  });

  test('stripe createRecurringPrice: each cadence\'s unit, in cents', async () => {
    const { api, sent } = recordingStripe();

    for (const [interval] of PAYPAL_UNITS) {
      await api.createRecurringPrice('prod_1', 12.34, interval);
    }

    assert.deepStrictEqual(sent, ['day', 'week', 'month', 'year'].map((unit) => ({
      product: 'prod_1',
      unit_amount: 1234,
      currency: 'usd',
      recurring: { interval: unit },
    })));
  });

  test('stripe createRecurringPrice: an unknown cadence throws and creates nothing', async () => {
    const { api, sent } = recordingStripe();

    await assert.rejects(api.createRecurringPrice('prod_1', 10, 'once'), { message: 'Unknown cadence "once"' });
    assert.deepStrictEqual(sent, [], 'no price reaches Stripe on a guessed unit');
  });
});
