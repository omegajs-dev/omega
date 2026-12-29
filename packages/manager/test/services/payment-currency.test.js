/**
 * The payment walk for a brand that sells in its own currency: what each payment
 * service is asked to make, what goes off sale when a brand changes its currency,
 * and a currency one service cannot take. Each service's client is real and builds
 * its request; the list it writes into stands in for the service, so nothing is sent.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv, captureConsole } = require('@omega.js/devkit/test');
const { stripVTControlCharacters } = require('node:util');

const { StripeAPI } = require('../../src/services/payment/lib/stripe-api.js');
const { PayPalAPI } = require('../../src/services/payment/lib/paypal-api.js');
const { ChargebeeAPI } = require('../../src/services/payment/lib/chargebee-api.js');
const {
  BRAND_ID, BRAND_NAME, CONVERGED_IDS, brandConfig, fakeStripe, fakePaypal, fakeChargebee,
  stripeConverged, paypalPlan, paypalConverged, chargebeeConverged, runService,
} = require('../lib/payment-fixture.js');

// No case may meet a real key of this machine's shell
applyEnv({ STRIPE_SECRET_KEY: undefined, PAYPAL_CLIENT_SECRET: undefined, CHARGEBEE_API_KEY: undefined, COINBASE_COMMERCE_API_KEY: undefined });

/** A plan with a trial and a thing bought once, both known to every payment service. */
const sells = (monthly, once) => [
  { id: 'plus', name: 'Plus', type: 'subscription', trial: { days: 14 }, unitAmount: { monthly }, ...CONVERGED_IDS.plus },
  { id: 'credits', name: 'Credits', type: 'one-time', unitAmount: { once }, ...CONVERGED_IDS.credits },
];

/** The config of a brand that sells those in `currency`. */
const sellingIn = (currency, products, payment = {}) => brandConfig({ products, payment: { currency, ...payment } });

/**
 * The three payment services with what stands there: each a list a run reads, adds to
 * and turns off, a new row as the real client asked for it.
 */
function servicesWith({ prices = [], plans = [], itemPrices = [] } = {}) {
  const at = structuredClone({ prices, plans, itemPrices });

  const stripe = new StripeAPI('sk_test_fixture_payment_currency');
  stripe.stripe.prices.create = async (params) => {
    at.prices.push({ id: `price_new_${at.prices.length}`, active: true, ...params });
    return at.prices.at(-1);
  };
  const paypal = new PayPalAPI('fixture-client-id', 'fixture-client-secret');
  paypal.makeRequest = async (method, path, body) => {
    at.plans.push({ id: `P-NEW-${at.plans.length}`, status: 'ACTIVE', ...body });
    return at.plans.at(-1);
  };
  const chargebee = new ChargebeeAPI('fixture-site', 'fixture-key');
  chargebee.makeRequest = async (method, path, params) => {
    at.itemPrices.push({ status: 'active', ...params });
    return { item_price: at.itemPrices.at(-1) };
  };

  return {
    at,
    apis: {
      stripe: fakeStripe({
        ...stripeConverged(),
        listPricesForProduct: (id) => at.prices.filter(({ product }) => product === id),
        createRecurringPrice: (...args) => stripe.createRecurringPrice(...args),
        createOneTimePrice: (...args) => stripe.createOneTimePrice(...args),
        archivePrice: (id) => Object.assign(at.prices.find((price) => price.id === id), { active: false }),
      }),
      paypal: fakePaypal({
        ...paypalConverged(),
        listPlansForProduct: (id) => at.plans.filter((plan) => plan.product_id === id),
        createPlan: (options) => paypal.createPlan(options),
        deactivatePlan: (id) => Object.assign(at.plans.find((plan) => plan.id === id), { status: 'INACTIVE' }),
      }),
      chargebee: fakeChargebee({
        ...chargebeeConverged(),
        listItemPricesForItem: (id) => at.itemPrices.filter((price) => price.item_id === id),
        createItemPrice: (options) => chargebee.createItemPrice(options),
      }),
    },
  };
}

/** What is on sale now at each service, in the words a request names a price by. */
const onSale = ({ prices, plans, itemPrices }) => ({
  stripe: prices.filter(({ active }) => active).map((price) => [price.product, price.unit_amount, price.currency]).sort(),
  paypal: plans.filter(({ status }) => status === 'ACTIVE')
    .map(({ billing_cycles: cycles }) => cycles.map((cycle) => [cycle.tenure_type, cycle.pricing_scheme.fixed_price.value, cycle.pricing_scheme.fixed_price.currency_code]))
    .sort((a, b) => b.length - a.length),
  chargebee: itemPrices.map((price) => [price.id, price.price, price.currency_code]).sort(),
});

const changesOf = (apis) => Object.values(apis).flatMap((api) => api.mutations());

describe('payment-currency', () => {
  test('a brand in euros has each price made in euros at every service, a PayPal trial\'s free cycle too', async () => {
    const { at, apis } = servicesWith();

    await runService(sellingIn('EUR', sells(999, 4999)), { ...apis, confirmed: true });

    assert.deepStrictEqual(onSale(at), {
      stripe: [['prod_credits', 4999, 'eur'], ['prod_plus', 999, 'eur']],
      paypal: [[['TRIAL', '0', 'EUR'], ['REGULAR', '9.99', 'EUR']], [['REGULAR', '9.99', 'EUR']]],
      chargebee: [[`${BRAND_ID}-plus-monthly-eur`, 999, 'EUR']],
    });
  });

  test('a brand in yen has 1000 made as 1000 yen: the whole number at Stripe and Chargebee, the text with no cents at PayPal', async () => {
    const { at, apis } = servicesWith();

    await runService(sellingIn('JPY', sells(1000, 5000)), { ...apis, confirmed: true });

    assert.deepStrictEqual(onSale(at), {
      stripe: [['prod_credits', 5000, 'jpy'], ['prod_plus', 1000, 'jpy']],
      paypal: [[['TRIAL', '0', 'JPY'], ['REGULAR', '1000', 'JPY']], [['REGULAR', '1000', 'JPY']]],
      chargebee: [[`${BRAND_ID}-plus-monthly-jpy`, 1000, 'JPY']],
    });
  });

  test('a brand that goes from dollars to euros at the same number: the dollar prices go off sale, the euro ones are made, Chargebee\'s old one is not touched, and a second run changes nothing', async () => {
    const plan = (...args) => ({ ...paypalPlan(...args), product_id: 'PROD-PLUS' });
    const inDollars = { id: `${BRAND_ID}-plus-monthly`, item_id: `${BRAND_ID}-plus`, price: 999, currency_code: 'USD', status: 'active', trial_period: 14, external_name: `${BRAND_NAME} - Plus (Monthly)` };
    const { at, apis } = servicesWith({
      prices: [
        { id: 'price_m', product: 'prod_plus', active: true, recurring: { interval: 'month' }, unit_amount: 999, currency: 'usd' },
        { id: 'price_o', product: 'prod_credits', active: true, unit_amount: 4999, currency: 'usd' },
      ],
      plans: [plan('P-M', 'MONTH', '9.99', 14), plan('P-M-NT', 'MONTH', '9.99', 0)],
      itemPrices: [inDollars],
    });
    const config = sellingIn('EUR', sells(999, 4999));

    await runService(config, { ...apis, confirmed: true });

    assert.deepStrictEqual(onSale(at), {
      stripe: [['prod_credits', 4999, 'eur'], ['prod_plus', 999, 'eur']],
      paypal: [[['TRIAL', '0', 'EUR'], ['REGULAR', '9.99', 'EUR']], [['REGULAR', '9.99', 'EUR']]],
      chargebee: [[`${BRAND_ID}-plus-monthly`, 999, 'USD'], [`${BRAND_ID}-plus-monthly-eur`, 999, 'EUR']],
    });
    assert.deepStrictEqual(at.itemPrices[0], inDollars);

    const made = changesOf(apis).length;
    await runService(config, { ...apis, confirmed: true });
    assert.deepStrictEqual(changesOf(apis).slice(made), []);
  });

  // ─── A currency one service cannot take ───
  // What turns the two on in a brand's config: each one's public key, whatever this machine holds beside it
  const ON = { stripe: { publishableKey: 'pk_test_fixture' }, paypal: { clientId: 'client-id-fixture' } };
  const inWon = (providers) => sellingIn('KRW', sells(12000, 50000), { providers });

  for (const [what, reached, options] of [
    ['with both within reach', ['stripe', 'paypal'], {}],
    ['on a machine that has no PayPal secret', ['stripe'], {}],
    ['in a run of Stripe alone', ['stripe', 'paypal'], { provider: 'stripe' }],
  ]) {
    test(`a brand with PayPal and Stripe on, in a currency PayPal cannot take, is stopped with PayPal's name and nothing is made anywhere, ${what}`, async (t) => {
      const lines = captureConsole(t, ['log', 'warn', 'error']);
      const { apis } = servicesWith();
      const given = Object.fromEntries(reached.map((provider) => [provider, apis[provider]]));

      const result = await runService(inWon(ON), { ...given, confirmed: true, ...(options.provider ? { options } : {}) });

      assert.strictEqual(result.status, 'error');
      const told = lines.map(stripVTControlCharacters).join('\n');
      assert.ok(told.includes('PayPal takes no KRW, and payment.currency says KRW. Nothing was made at any payment service. Choose another currency, or turn PayPal off with payment.providers.paypal: false'), told);
      assert.deepStrictEqual(changesOf(apis), []);
    });
  }

  for (const [what, paypal] of [['turned off', false], ['never set up', { clientId: null }]]) {
    test(`with PayPal ${what}, a brand in that currency has its prices made at Stripe`, async () => {
      const { at, apis } = servicesWith();

      const result = await runService(inWon({ ...ON, paypal }), { stripe: apis.stripe, confirmed: true });

      assert.strictEqual(result.status, 'success', result.reason);
      assert.deepStrictEqual(onSale(at).stripe, [['prod_credits', 50000, 'krw'], ['prod_plus', 12000, 'krw']]);
    });
  }
});
