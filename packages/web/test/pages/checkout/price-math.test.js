/**
 * Checkout client pricing: calculatePrices() is the order summary's money
 * math (subtotal/discount/trial/total/recurring), and productPrice() the one
 * reader of a catalog price, which fails naming the product when the price is
 * not there instead of reading it as free. Both are browser modules, so each
 * case runs them in a page of its own; a plan selling one cadence opens the
 * real page.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test } = require('@omega.js/web/test');
const { brandPage } = require('../../lib/brand-page.js');
const { bootCheckout, checkoutModules } = require('../../lib/checkout-boot.js');
const { CORE_DIR } = require('../../lib/web-target.js');
const { SUBSCRIPTION_CADENCES } = require('../../../dist/vendor/config/index.js');

const MODULES = {
  pricing: path.join(CORE_DIR, 'js', 'pages', 'payment', 'checkout', 'modules', 'pricing.js'),
  config: path.join(CORE_DIR, 'js', 'libs', 'payment-config.js'),
};

/** The two price modules in the case's own page, each call answered from there. */
async function priceModules() {
  const { call } = await brandPage({ modules: MODULES });

  return {
    calculatePrices: (input) => call(({ pricing }, given) => pricing.calculatePrices(given), input),
    productPrice: (product, key) => call(({ config }, given, asked) => config.productPrice(given, asked), product, key),
  };
}

describe('checkout-pricing', () => {
  test('one-time product: prices.once drives subtotal and total', async () => {
    const { calculatePrices } = await priceModules();
    const prices = await calculatePrices({
      product: { id: 'launch-kit', type: 'one-time', prices: { once: 9.99 } },
      frequency: 'annually', // URL default: must be ignored for one-time
      discountPercent: 0,
      trialEligible: false,
    });

    assert.strictEqual(prices.subtotal, 9.99, 'subtotal comes from prices.once');
    assert.strictEqual(prices.total, 9.99, 'total due today matches');
    assert.strictEqual(prices.trialDiscountAmount, 0, 'one-time products never trial');
  });

  test('productPrice: a real 0 price answers 0, never a missing price', async () => {
    const { productPrice } = await priceModules();

    assert.strictEqual(await productPrice({ id: 'starter', type: 'subscription', prices: { monthly: 0 } }, 'monthly'), 0);
  });

  test('productPrice: a price the product does not name fails, naming the product and the key', async () => {
    const { productPrice } = await priceModules();

    await assert.rejects(
      productPrice({ id: 'starter', type: 'subscription', prices: { monthly: 5 } }, 'annually'),
      { message: 'Product "starter" has no "annually" price' },
    );
  });

  test('a plan sold only annually opens offering annual billing alone, reading no other cadence', async (t) => {
    // The URL asks for a cadence the plan does not sell: the page must neither
    // read that price nor offer its tile.
    const yearly = { id: 'yearly', name: 'Yearly', type: 'subscription', prices: { annually: 50 } };
    const { look, pay } = await bootCheckout(t, { search: '?product=yearly&frequency=monthly', product: yearly });

    const seen = await look();
    assert.strictEqual(seen.error, null, 'the page opened without an error');
    assert.strictEqual(seen.cadence, 'annually', 'annual billing is picked');

    const { checkout } = seen.paints.findLast((paint) => paint.checkout);
    assert.deepStrictEqual(checkout.frequencies, { daily: false, weekly: false, monthly: false, annually: true }, 'annual is the one cadence offered');
    assert.deepStrictEqual([checkout.pricing.dailyPrice, checkout.pricing.weeklyPrice, checkout.pricing.monthlyPrice], [null, null, null], 'an unsold cadence\'s tile price is null');

    assert.strictEqual((await pay()).frequency, 'annually', 'and the buyer is sent to pay on it');
  });

  test('the checkout offers config\'s cadences, in config\'s order', async () => {
    const { call } = await checkoutModules();

    assert.deepStrictEqual(await call(({ state }) => state.FREQUENCIES), SUBSCRIPTION_CADENCES);
  });

  test('subscription: frequency price + free trial zeroes today, recurring stays', async () => {
    const { calculatePrices } = await priceModules();
    const product = { id: 'premium', type: 'subscription', trial: { days: 14 }, prices: { monthly: 9.99, annually: 99.99 } };

    const annual = await calculatePrices({ product, frequency: 'annually', discountPercent: 0, trialEligible: true });
    assert.strictEqual(annual.subtotal, 99.99, 'annual price selected by frequency');
    assert.strictEqual(annual.total, 0, 'trial makes today free');
    assert.strictEqual(annual.trialDiscountAmount, 99.99, 'trial credit equals the price');
    assert.strictEqual(annual.recurring, 99.99, 'recurring unaffected by the trial');

    const monthly = await calculatePrices({ product, frequency: 'monthly', discountPercent: 0, trialEligible: false });
    assert.strictEqual(monthly.total, 9.99, 'no trial: today = the cycle price');
  });

  test('discount percent: a once code comes off today only, the renewal stays list price', async () => {
    // The receipt never reduces BOTH lines: the backend never honors a discounted
    // renewal for a `duration: 'once'` code (a once Stripe coupon, "first payment
    // only" in the terms line). Due-today carries the discount; recurring is
    // list price.
    const { calculatePrices } = await priceModules();
    const product = { id: 'premium', type: 'subscription', prices: { monthly: 10 } };
    const prices = await calculatePrices({ product, frequency: 'monthly', discountPercent: 20, discountDuration: 'once', trialEligible: false });

    assert.strictEqual(prices.discountAmount, 2, '20% of $10');
    assert.strictEqual(prices.total, 8, 'total due today carries the discount');
    assert.strictEqual(prices.recurring, 10, 'the renewal is list price: a once code does not ride');
  });

  test('discount amount: a once code comes off today only, exactly as a percent does', async () => {
    // The server issues flat codes too: `{ amount: 10 }` with no percent key.
    // The amount shape mirrors the percent shape's math deliberately, so it
    // keeps the same rule.
    const { calculatePrices } = await priceModules();
    const product = { id: 'premium', type: 'subscription', prices: { monthly: 25 } };
    const prices = await calculatePrices({ product, frequency: 'monthly', discountAmount: 10, discountDuration: 'once', trialEligible: false });

    assert.strictEqual(prices.discountAmount, 10, 'the code\'s face value comes off');
    assert.strictEqual(prices.total, 15, 'total due today carries the discount');
    assert.strictEqual(prices.recurring, 25, 'the renewal is list price, exactly as the percent shape');
  });

  test('an absent duration is read as `once`: the receipt never promises an unhonored renewal', async () => {
    // A code that reaches the page without a duration gets the conservative read
    // in BOTH shapes: discount today, list price at renewal.
    const { calculatePrices } = await priceModules();
    const product = { id: 'premium', type: 'subscription', prices: { monthly: 10 } };

    const percent = await calculatePrices({ product, frequency: 'monthly', discountPercent: 20, trialEligible: false });
    assert.strictEqual(percent.total, 8, 'today still carries it');
    assert.strictEqual(percent.recurring, 10, 'the renewal stays list price');

    const amount = await calculatePrices({ product, frequency: 'monthly', discountAmount: 4, trialEligible: false });
    assert.strictEqual(amount.total, 6, 'today still carries it');
    assert.strictEqual(amount.recurring, 10, 'the renewal stays list price');
  });

  test('a recurring-duration code does ride every cycle: duration is read, not assumed', async () => {
    // Proves the rule is the code's own `duration`, not a hardcoded "never".
    const { calculatePrices } = await priceModules();
    const product = { id: 'premium', type: 'subscription', prices: { monthly: 10 } };

    const forever = await calculatePrices({ product, frequency: 'monthly', discountPercent: 20, discountDuration: 'forever', trialEligible: false });
    assert.strictEqual(forever.total, 8, 'today carries it');
    assert.strictEqual(forever.recurring, 8, 'and so does the renewal');

    const repeating = await calculatePrices({ product, frequency: 'monthly', discountAmount: 4, discountDuration: 'repeating', trialEligible: false });
    assert.strictEqual(repeating.recurring, 6, 'a repeating code rides the renewal too');
  });

  test('a discount never becomes a credit: it is capped at the price', async () => {
    // $10 off a $4.99 product is free, never negative four cents owed back.
    const { calculatePrices } = await priceModules();
    const product = { id: 'credits', type: 'one-time', prices: { once: 4.99 } };
    const prices = await calculatePrices({ product, frequency: 'monthly', discountAmount: 10, trialEligible: false });

    assert.strictEqual(prices.discountAmount, 4.99, 'the discount stops at the subtotal');
    assert.strictEqual(prices.total, 0, 'the floor is free, not a negative total');
  });
});
