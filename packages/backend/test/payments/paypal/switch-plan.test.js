/**
 * Test: PayPal switchPlan(), which TWIN a plan change revises onto.
 *
 * The twin is a property of the TARGET product, not of the subscriber: a
 * trialing switcher carries the trial only when the product they move to
 * configures trial days, a paying switcher always lands on the no-trial twin,
 * and a trial-less product has one plan for everybody. The HTTP calls are the
 * one thing stubbed; the plan the revise is asked for is what is under test.
 */
const provider = require('../../../dist/omega/routes/payments/plan/providers/paypal.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { withPayPalRequest, requestReturning, paypalPlanList } = require('../../lib/_webhook-harness.js');

const TRIAL_PRODUCT = { id: 'premium', name: 'Premium', type: 'subscription', trial: { days: 7 }, unitAmount: { monthly: 2000 }, paypal: { productId: 'PROD-PREMIUM' } };
const PLAIN_PRODUCT = { id: 'proof-press', name: 'Proof Press', type: 'subscription', unitAmount: { monthly: 500 }, paypal: { productId: 'PROD-PROOF' } };

const NOW = 1_700_000_000;
const TRIALING = { status: 'active', trial: { claimed: true, expires: { timestampUNIX: NOW } }, expires: { timestampUNIX: NOW } };
const PAYING = { status: 'active', trial: { claimed: false }, expires: { timestampUNIX: NOW + 86400 * 30 } };

function plan(id, value, trialDays, currency = 'USD') {
  const cycles = [];

  if (trialDays > 0) {
    cycles.push({ tenure_type: 'TRIAL', sequence: 1, total_cycles: trialDays, frequency: { interval_unit: 'DAY', interval_count: 1 }, pricing_scheme: { fixed_price: { value: '0', currency_code: currency } } });
  }

  cycles.push({ tenure_type: 'REGULAR', sequence: cycles.length + 1, total_cycles: 0, frequency: { interval_unit: 'MONTH', interval_count: 1 }, pricing_scheme: { fixed_price: { value: value, currency_code: currency } } });

  return { id, status: 'ACTIVE', billing_cycles: cycles };
}

const PLAN_LISTS = {
  [paypalPlanList('PROD-PREMIUM')]: { plans: [plan('P-PREMIUM-TRIAL', '20.00', 7), plan('P-PREMIUM', '20.00', 0)] },
  [paypalPlanList('PROD-PROOF')]: { plans: [plan('P-PROOF', '5.00', 0), plan('P-PROOF-EUR', '5.00', 0, 'EUR')] },
};

const REVISE = '/v1/billing/subscriptions/I-TEST/revise';

/** Run a switch against the fixed plan lists, at a brand that sells in `currency`, and return the plan id the revise asked for */
async function switchTo(product, subscription, currency = 'USD') {
  const calls = [];
  const request = requestReturning({ ...PLAN_LISTS, [REVISE]: {} }, calls);
  const { ctx } = ownContext(ownOmega({ config: { payment: { currency, products: [TRIAL_PRODUCT, PLAIN_PRODUCT] } } }));

  await withPayPalRequest(request, () => provider.switchPlan({ resourceId: 'I-TEST', uid: '_test-switcher', subscription, product, frequency: 'monthly', ctx }));

  const revise = calls.find((call) => call.endpoint === REVISE);

  return revise ? JSON.parse(revise.options.body).plan_id : null;
}

describe('PayPal switchPlan(): the twin a plan change lands on', () => {
  test('a-trialing-switcher-carries-the-trial-onto-a-trial-products-trial-twin', async () => {
    assert.strictEqual(await switchTo(TRIAL_PRODUCT, TRIALING), 'P-PREMIUM-TRIAL', 'The trial rides over');
  });

  test('a-paying-switcher-lands-on-the-no-trial-twin', async () => {
    assert.strictEqual(await switchTo(TRIAL_PRODUCT, PAYING), 'P-PREMIUM', 'No free cycle for a paying customer');
  });

  test('a-trialing-switcher-onto-a-trial-less-product-takes-its-one-plan', async () => {
    // No manage run will ever mint a trial twin for a product with no trial
    // days, so asking for one would 500 every such switch
    assert.strictEqual(await switchTo(PLAIN_PRODUCT, TRIALING), 'P-PROOF', 'The trial ends; the switch still works');
  });

  test('a-switch-lands-on-the-plan-in-the-brands-currency', async () => {
    assert.strictEqual(await switchTo(PLAIN_PRODUCT, PAYING, 'EUR'), 'P-PROOF-EUR', 'The euro plan, though the dollar one of the same number comes first');
  });
});
