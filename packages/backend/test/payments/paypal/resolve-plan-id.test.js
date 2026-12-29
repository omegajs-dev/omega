/**
 * Test: PayPal resolvePlanId(), which TWIN a checkout subscribes to.
 *
 * PayPal puts a trial on the PLAN, never on the subscribe call, so the manager's
 * payment walk mints two active plans per interval on a product that configures
 * trial days: the trial twin (TRIAL cycle + REGULAR) and the skip-trial twin
 * (REGULAR only). Matching by interval + amount alone picked whichever came back
 * first, which is how a buyer who was refused a trial still got a free cycle.
 *
 * The HTTP call is the one thing stubbed (a real plan list needs live PayPal
 * credentials); the matching is what is under test.
 */
const PayPal = require('../../../dist/omega/libraries/payment/providers/paypal.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { withPayPalRequest, requestReturning, paypalPlanList } = require('../../lib/_webhook-harness.js');

const PRODUCT = { id: 'premium', name: 'Premium', type: 'subscription', trial: { days: 7 }, unitAmount: { monthly: 2000 }, paypal: { productId: 'PROD-TEST' } };

/** A monthly plan for PROD-TEST, with or without the TRIAL cycle ahead of the REGULAR one, at PayPal's own `value` and `currency` */
function plan(id, trialDays, { value = '20.00', currency = 'USD' } = {}) {
  const cycles = [];

  if (trialDays > 0) {
    cycles.push({ tenure_type: 'TRIAL', sequence: 1, total_cycles: trialDays, frequency: { interval_unit: 'DAY', interval_count: 1 }, pricing_scheme: { fixed_price: { value: '0', currency_code: currency } } });
  }

  cycles.push({ tenure_type: 'REGULAR', sequence: cycles.length + 1, total_cycles: 0, frequency: { interval_unit: 'MONTH', interval_count: 1 }, pricing_scheme: { fixed_price: { value: value, currency_code: currency } } });

  return { id, status: 'ACTIVE', billing_cycles: cycles };
}

// The trial twin FIRST, so a match on interval + amount alone would pick it
const BOTH_TWINS = [plan('P-TRIAL', 7), plan('P-NO-TRIAL', 0)];

/** Resolve against a fixed plan list, for a brand that sells in `currency` at `unitAmount` a month */
function resolveAgainst(plans, trial, { unitAmount = 2000, currency = 'USD' } = {}) {
  const request = requestReturning({ [paypalPlanList(PRODUCT.paypal.productId)]: { plans: plans } }, []);

  return withPayPalRequest(request, () => PayPal.resolvePlanId({ ...PRODUCT, unitAmount: { monthly: unitAmount } }, 'monthly', trial, { currency }));
}

describe('PayPal resolvePlanId(): the twin a checkout lands on', () => {
  test('a-trial-checkout-takes-the-trial-twin', async () => {
    assert.strictEqual(await resolveAgainst(BOTH_TWINS, true), 'P-TRIAL', 'The plan carrying the free cycle');
  });

  test('a-skip-trial-checkout-takes-the-no-trial-twin', async () => {
    // The trial twin is first in the list and matches interval + amount, so
    // a match on those two alone would pick it
    assert.strictEqual(await resolveAgainst(BOTH_TWINS, false), 'P-NO-TRIAL', 'The plan with no free cycle to skip');
  });

  test('a-product-without-trial-days-still-resolves-its-one-plan', async () => {
    assert.strictEqual(await resolveAgainst([plan('P-ONLY', 0)], false), 'P-ONLY', 'One plan, unchanged');
  });

  test('a-missing-twin-throws-and-names-it', async () => {
    // A trial product the manager has not re-walked has only the trial twin.
    // Falling back to it would hand a returning buyer a free period they
    // were refused, so the lookup refuses instead and the fix is a manage run.
    let threw = null;

    try {
      await resolveAgainst([plan('P-TRIAL', 7)], false);
    } catch (e) {
      threw = e;
    }

    assert.ok(threw, 'No twin, no plan id');
    assert.match(threw.message, /No active PayPal plan/, 'The existing plan-lookup refusal');
    assert.match(threw.message, /without a trial/, 'Naming the twin that is missing');
  });

  test('a-trial-twin-of-the-wrong-length-is-not-the-trial-twin', async () => {
    // The manager matches a trial cycle by presence, so any TRIAL cycle
    // answers a trial checkout; what must never answer it is a plan with
    // none at all
    assert.strictEqual(await resolveAgainst([plan('P-TRIAL-30', 30), plan('P-NO-TRIAL', 0)], true), 'P-TRIAL-30', 'Presence is the match, not the day count');
  });

  test('a-plan-matches-by-its-exact-price', async () => {
    const plans = [plan('P-998', 0, { value: '9.98' }), plan('P-999', 0, { value: '9.99' })];

    assert.strictEqual(await resolveAgainst(plans, false, { unitAmount: 999 }), 'P-999', '9.99 is 999, and 9.98 is another price');
  });

  test('a-plan-of-the-same-number-in-another-currency-is-not-taken', async () => {
    const usd = plan('P-USD', 0, { value: '9.99' });
    const eur = plan('P-EUR', 0, { value: '9.99', currency: 'EUR' });

    assert.strictEqual(await resolveAgainst([usd, eur], false, { unitAmount: 999, currency: 'EUR' }), 'P-EUR', 'The euro plan, though the dollar one comes first');
    await assert.rejects(resolveAgainst([usd], false, { unitAmount: 999, currency: 'EUR' }), /No active PayPal plan/, 'A dollar plan alone sells nothing in euros');
  });

  test('a-plan-past-the-first-page-is-found', async () => {
    // PayPal answers 20 plans at a time, and keeps those that went off sale in the list
    const offSale = Array.from({ length: 20 }, (_, i) => ({ ...plan(`P-OFF-SALE-${i}`, 0), status: 'INACTIVE' }));
    const pages = [offSale, [plan('P-PAGE-2', 0), ...offSale.slice(1)], [plan('P-PAGE-3', 0, { value: '30.00' })]];
    const asked = [];
    const request = async (endpoint) => {
      const query = new URL(endpoint, 'https://paypal.test').searchParams;
      const page = Number(query.get('page') || 1);

      asked.push(`${query.get('product_id')} page ${page}`);

      return { plans: structuredClone(pages[page - 1] || []), total_items: 41, total_pages: 3 };
    };
    const resolveAt = (unitAmount) => withPayPalRequest(request, () => PayPal.resolvePlanId({ ...PRODUCT, unitAmount: { monthly: unitAmount } }, 'monthly', false, { currency: 'USD' }));

    assert.strictEqual(await resolveAt(2000), 'P-PAGE-2');
    assert.deepStrictEqual(asked, ['PROD-TEST page 1', 'PROD-TEST page 2'], 'Page after page of this product alone, until a plan fits');

    asked.length = 0;
    await assert.rejects(resolveAt(5000), /No active PayPal plan/, 'A price no page holds is refused as before');
    assert.deepStrictEqual(asked, ['PROD-TEST page 1', 'PROD-TEST page 2', 'PROD-TEST page 3'], 'Once every page was read');
  });
});
