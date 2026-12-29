/**
 * Checkout client pricing: calculatePrices() is the order summary's money
 * math (subtotal/discount/trial/total/recurring), and productAmount() the one
 * reader of a catalog price, which fails naming the product when the price is
 * not there instead of reading it as free. Both are browser modules, so each
 * case runs them in a page of its own; a flat code and a plan selling one
 * cadence go through the page's own state.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test } = require('@omega.js/web/test');
const { brandPage } = require('../../lib/brand-page.js');
const { bootCheckout, checkoutModules } = require('../../lib/checkout-boot.js');
const { CORE_DIR } = require('../../lib/web-target.js');
const { SUBSCRIPTION_CADENCES } = require('../../../dist/vendor/config/index.js');
// The backend's own sum of a code is this function
const { afterDiscount } = require('../../../dist/vendor/config/amounts.js');

const MODULES = {
  pricing: path.join(CORE_DIR, 'js', 'pages', 'payment', 'checkout', 'modules', 'pricing.js'),
  config: path.join(CORE_DIR, 'js', 'libs', 'payment-config.js'),
};

/** The two price modules in the case's own page, each call answered from there. */
async function priceModules() {
  const { call } = await brandPage({ modules: MODULES });

  return {
    call,
    calculatePrices: (input) => call(({ pricing }, given) => pricing.calculatePrices(given), input),
    productAmount: (product, key) => call(({ config }, given, asked) => config.productAmount(given, asked), product, key),
  };
}

/** What the receipt of `product` reads once a flat code the server answers so is applied. */
async function receiptWith(product, code) {
  const { bindings, applyCode } = await checkoutModules();
  await bindings({ product, frequency: product.type === 'subscription' ? 'monthly' : 'once' });
  const { checkout, order } = (await applyCode(code.code, { valid: true, ...code })).bindings;

  return { off: checkout.discount.amount, total: order.total, terms: order.termsText };
}

describe('checkout-pricing', () => {
  test('one-time product: unitAmount.once drives subtotal and total', async () => {
    const { calculatePrices } = await priceModules();
    const { subtotal, total, recurring } = await calculatePrices({
      product: { id: 'launch-kit', type: 'one-time', trial: { days: 14 }, unitAmount: { once: 999 } },
      frequency: 'annually', // URL default: must be ignored for one-time
      discountPercent: 0,
      trialEligible: true, // and a one-time product never trials
    });

    assert.deepStrictEqual({ subtotal, total, recurring }, { subtotal: 999, total: 999, recurring: 999 });
  });

  test('productAmount: a real 0 price answers 0, never a missing price', async () => {
    const { productAmount } = await priceModules();

    assert.strictEqual(await productAmount({ id: 'starter', type: 'subscription', unitAmount: { monthly: 0 } }, 'monthly'), 0);
  });

  test('productAmount: a price the product does not name fails, naming the product and the key', async () => {
    const { productAmount } = await priceModules();

    await assert.rejects(
      productAmount({ id: 'starter', type: 'subscription', unitAmount: { monthly: 500 } }, 'annually'),
      { message: 'Product "starter" has no "annually" price' },
    );
  });

  test('the total of every price from 1 to 5,000 with every code from 1% to 100% is the number the backend charges', async () => {
    const { call } = await priceModules();
    const totals = await call(({ pricing }) => {
      const found = [];
      for (let once = 1; once <= 5000; once += 1) {
        const product = { id: 'kit', type: 'one-time', unitAmount: { once } };
        for (let discountPercent = 1; discountPercent <= 100; discountPercent += 1) {
          found.push(pricing.calculatePrices({ product, frequency: 'once', discountPercent, discountDuration: 'once', trialEligible: false }).total);
        }
      }
      return found;
    });

    const wrong = totals.flatMap((total, index) => {
      const [unitAmount, percent] = [Math.floor(index / 100) + 1, (index % 100) + 1];
      const charged = afterDiscount(unitAmount, { percent });
      return total === charged ? [] : [`${unitAmount} with ${percent}%: the page says ${total}, the backend ${charged}`];
    });
    assert.strictEqual(totals.length, 500000);
    assert.deepStrictEqual(wrong.slice(0, 10), []);
  });

  test('a plan sold only annually opens offering annual billing alone, reading no other cadence', async (t) => {
    // The URL asks for a cadence the plan does not sell: the page must neither
    // read that price nor offer its tile.
    const yearly = { id: 'yearly', name: 'Yearly', type: 'subscription', unitAmount: { annually: 5000 } };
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
    const product = { id: 'premium', type: 'subscription', trial: { days: 14 }, unitAmount: { monthly: 999, annually: 9999 } };

    const annual = await calculatePrices({ product, frequency: 'annually', discountPercent: 0, trialEligible: true });
    assert.strictEqual(annual.subtotal, 9999, 'annual price selected by frequency');
    assert.strictEqual(annual.total, 0, 'trial makes today free');
    assert.strictEqual(annual.recurring, 9999, 'recurring unaffected by the trial');

    const monthly = await calculatePrices({ product, frequency: 'monthly', discountPercent: 0, trialEligible: false });
    assert.strictEqual(monthly.total, 999, 'no trial: today = the cycle price');
  });

  test('discount percent: a once code comes off today only, the renewal stays list price', async () => {
    // The receipt never reduces BOTH lines: the backend never honors a discounted
    // renewal for a `duration: 'once'` code (a once Stripe coupon, "first payment
    // only" in the terms line). Due-today carries the discount; recurring is
    // list price.
    const { calculatePrices } = await priceModules();
    const product = { id: 'premium', type: 'subscription', unitAmount: { monthly: 1000 } };
    const prices = await calculatePrices({ product, frequency: 'monthly', discountPercent: 20, discountDuration: 'once', trialEligible: false });

    assert.strictEqual(prices.total, 800, '20% of $10 comes off what is due today');
    assert.strictEqual(prices.recurring, 1000, 'the renewal is list price: a once code does not ride');
  });

  test('discount amount: a once code comes off today only, exactly as a percent does', async () => {
    // The server issues flat codes too: `{ unitAmount: 1000 }` with no percent
    // key. The flat shape mirrors the percent shape's math deliberately, so it
    // keeps the same rule.
    const receipt = await receiptWith({ id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { monthly: 2500 } }, { code: 'WELCOME10OFF', unitAmount: 1000, duration: 'once' });

    assert.deepStrictEqual([receipt.off, receipt.total], ['$10.00', '$15.00'], 'the code\'s face value comes off today');
    assert.match(receipt.terms, /renew on .* for \$25\.00/, 'the renewal is list price, exactly as the percent shape');
  });

  test('an absent duration is read as `once`: the receipt never promises an unhonored renewal', async () => {
    // A code that reaches the page without a duration gets the conservative read
    // in BOTH shapes: discount today, list price at renewal.
    const { calculatePrices } = await priceModules();
    const product = { id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { monthly: 1000 } };

    const percent = await calculatePrices({ product, frequency: 'monthly', discountPercent: 20, trialEligible: false });
    assert.strictEqual(percent.total, 800, 'today still carries it');
    assert.strictEqual(percent.recurring, 1000, 'the renewal stays list price');

    const flat = await receiptWith(product, { code: 'FOUROFF', unitAmount: 400 });
    assert.strictEqual(flat.total, '$6.00', 'today still carries it');
    assert.match(flat.terms, /renew on .* for \$10\.00/, 'the renewal stays list price');
  });

  test('a recurring-duration code does ride every cycle: duration is read, not assumed', async () => {
    // Proves the rule is the code's own `duration`, not a hardcoded "never".
    const { calculatePrices } = await priceModules();
    const product = { id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { monthly: 1000 } };

    const forever = await calculatePrices({ product, frequency: 'monthly', discountPercent: 20, discountDuration: 'forever', trialEligible: false });
    assert.strictEqual(forever.total, 800, 'today carries it');
    assert.strictEqual(forever.recurring, 800, 'and so does the renewal');

    const repeating = await receiptWith(product, { code: 'FOUROFF', unitAmount: 400, duration: 'repeating' });
    assert.match(repeating.terms, /renew on .* for \$6\.00/, 'a repeating code rides the renewal too');
  });

  test('a discount never becomes a credit: it is capped at the price', async () => {
    // $10 off a $4.99 product is free, never five dollars owed back.
    const receipt = await receiptWith({ id: 'credits', name: 'Credits', type: 'one-time', unitAmount: { once: 499 } }, { code: 'WELCOME10OFF', unitAmount: 1000, duration: 'once' });

    assert.deepStrictEqual([receipt.off, receipt.total], ['$4.99', '$0.00'], 'the discount stops at the subtotal, and the floor is free');
  });
});
