/**
 * /payment/checkout: a one-time product's summary line prices what is actually
 * being bought.
 *
 * `frequency` is the URL default (`annually`) for every product, and a one-time
 * product has no `annually` price, so a line priced off it reads "$0.00
 * annually" beside a correct total. `once` is not a cadence: nothing may say a
 * cadence word about it.
 *
 * Each case runs the REAL state module, or the whole page, in a page of its own.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { bootCheckout, checkoutModules, ELIGIBILITY } = require('../../lib/checkout-boot.js');

const CADENCE_WORDS = /daily|weekly|monthly|annually|annual/i;

// The playground's real one-time product: OMEGA Playground's Starter Library,
// the $49.99 buy the live drive found this on.
const ONE_TIME = { id: 'launch-kit', name: 'Starter Library', type: 'one-time', unitAmount: { once: 4999 } };

// The plan beside it, so the fix cannot quiet the cadence line for everyone.
const SUBSCRIPTION = { id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { monthly: 1000, annually: 10000 } };

describe('checkout-one-time-summary', () => {
  test('a one-time product\'s summary line reads the one-time price', async () => {
    const { bindings } = await checkoutModules();
    const bound = await bindings({ product: ONE_TIME, frequency: 'annually' });

    assert.strictEqual(bound.checkout.product.isSubscription, false, 'a one-time buy is not a subscription');
    assert.strictEqual(bound.checkout.pricing.frequencyPaymentText, '$49.99 one-time', 'the line under the product name prices the thing being bought');
    assert.strictEqual(bound.checkout.pricing.subtotal, '$49.99', 'and agrees with the SUBTOTAL row');
    assert.strictEqual(bound.order.total, '$49.99', 'and with TOTAL DUE TODAY');
  });

  test('nothing a one-time summary renders says a cadence word or $0.00', async () => {
    // The whole pricing block is what the summary renders: no value in it may
    // claim a recurring charge that does not exist, or a zero the card will not
    // be charged. Both halves of it: the build-config prices and the money line
    // eligibility settles.
    const { bindings } = await checkoutModules();
    const bound = await bindings({ product: ONE_TIME, frequency: 'annually' });

    for (const [key, value] of Object.entries({ ...bound.checkout.pricing, ...bound.order })) {
      if (typeof value !== 'string' || value === '') {
        continue;
      }

      assert.doesNotMatch(value, CADENCE_WORDS, `${key} claims no billing cycle: ${value}`);
      assert.ok(!value.includes('$0.00'), `${key} quotes no zero amount: ${value}`);
    }

    assert.strictEqual(bound.order.showTerms, false, 'and no subscription terms sentence rides along');
  });

  test('a subscription has its cadence line, annual and monthly alike', async () => {
    const { bindings } = await checkoutModules();

    const annual = await bindings({ product: SUBSCRIPTION, frequency: 'annually' });
    assert.strictEqual(annual.checkout.pricing.frequencyPaymentText, '$100.00 annually', 'the annual cycle still names itself');

    const monthly = await bindings({ product: SUBSCRIPTION, frequency: 'monthly' });
    assert.strictEqual(monthly.checkout.pricing.frequencyPaymentText, '$10.00 monthly', 'and so does the monthly one');
    assert.strictEqual(monthly.checkout.product.isSubscription, true, 'the cadence tiles still render for a plan');
  });

  test('a one-time buy never waits on trial eligibility: its money line paints at once', async (t) => {
    // A one-time product has no trial to be eligible for, so asking the server
    // buys nothing and costs the buyer a shimmering total and a "Checking your
    // plan" placeholder for as long as a cold backend takes to answer.
    const { until, requests } = await bootCheckout(t, {
      search: '?product=launch-kit',
      product: ONE_TIME,
      holdAuth: true,
    });

    const seen = await until(({ paints }) => assert.ok(paints.some((paint) => paint.order), 'the order root is published while even the session is unknown'));
    const { order } = seen.paints.find((paint) => paint.order);
    assert.strictEqual(order.total, '$49.99', 'the total is the one-time price');
    assert.strictEqual(order.showTerms, false, 'and no subscription terms ride along');
    assert.strictEqual(order.trial.show, false, 'nor a trial note');

    await until(({ form, armed }) => assert.deepStrictEqual([form, armed], ['ready', true], 'both gates settle with nobody asked, so the pay buttons are armed'));
    assert.strictEqual(requests(ELIGIBILITY).length, 0, 'the page never asks a question a one-time buy cannot have an answer to');
  });
});
