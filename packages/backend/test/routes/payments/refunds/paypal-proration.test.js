/**
 * Test: the PayPal refund provider derives its billing period, never guesses it.
 *
 * A prorated refund is `days remaining / days in period × amount`. PayPal
 * exposes no period on a transaction, and a cancelled or suspended subscription
 * drops `next_billing_time` too, so the period is rebuilt from the payment being
 * refunded plus the plan's own REGULAR billing interval; with neither, the
 * refund refuses rather than invent a number.
 *
 * PayPal's HTTP client is the one stand-in: the external boundary, every
 * assertion about the arithmetic on this side of it.
 */
const paypalRefund = require('../../../../dist/omega/routes/payments/refund/providers/paypal.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, applyEnv } = require('@omega.js/backend/test');
const { withPayPalRequest, requestReturning } = require('../../../lib/_webhook-harness.js');

// A stand-in for the PayPal HTTP client: the external boundary. It answers plan
// lookups from the fixture it was built with and records what was asked for.
function paypalClient(plan) {
  const requested = [];

  return {
    requested,
    async request(path) {
      requested.push(path);

      if (plan) {
        return plan;
      }

      throw new Error('PayPal API 404: The specified resource does not exist.');
    },
  };
}

const monthlyPlan = { billing_cycles: [{ tenure_type: 'TRIAL', frequency: { interval_unit: 'DAY', interval_count: 7 } }, { tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 } }] };
const annualPlan = { billing_cycles: [{ tenure_type: 'REGULAR', frequency: { interval_unit: 'YEAR', interval_count: 1 } }] };
const weeklyPlan = { billing_cycles: [{ tenure_type: 'REGULAR', frequency: { interval_unit: 'WEEK', interval_count: 2 } }] };

const PERIOD_START = new Date('2026-03-01T00:00:00.000Z');

function resolve({ sub, plan, periodStart, ctx }) {
  const PayPalLib = paypalClient(plan);

  return paypalRefund.resolvePeriodEnd({
    sub,
    resourceId: 'I-TEST-PRORATION',
    periodStart: periodStart || PERIOD_START,
    PayPalLib,
    ctx,
  });
}

describe('PayPal refund proration: the billing period is derived or refused', () => {
  test('uses-paypals-own-next-billing-time', async () => {
    const { ctx } = await emulator();
    const sub = { plan_id: 'P-TEST', billing_info: { next_billing_time: '2026-04-01T00:00:00.000Z' } };

    const periodEnd = await resolve({ sub, plan: monthlyPlan, ctx });

    assert.strictEqual(periodEnd.toISOString(), '2026-04-01T00:00:00.000Z', "PayPal's own period end wins when it is present");
  });

  test('derives-a-monthly-period-from-the-plan', async () => {
    const { ctx } = await emulator();
    // A cancelled subscription: no next_billing_time, which is the state a refund arrives in
    const sub = { plan_id: 'P-TEST', status: 'CANCELLED', billing_info: {} };

    const periodEnd = await resolve({ sub, plan: monthlyPlan, ctx });

    assert.strictEqual(periodEnd.toISOString(), '2026-04-01T00:00:00.000Z', 'One MONTH after the payment being refunded');
  });

  test('derives-an-annual-period-from-the-plan', async () => {
    const { ctx } = await emulator();
    const sub = { plan_id: 'P-TEST', billing_info: {} };

    const periodEnd = await resolve({ sub, plan: annualPlan, ctx });

    assert.strictEqual(periodEnd.toISOString(), '2027-03-01T00:00:00.000Z', 'One YEAR after the payment being refunded');
  });

  test('honors-the-plans-interval-count', async () => {
    const { ctx } = await emulator();
    const sub = { plan_id: 'P-TEST', billing_info: {} };

    const periodEnd = await resolve({ sub, plan: weeklyPlan, ctx });

    assert.strictEqual(periodEnd.toISOString(), '2026-03-15T00:00:00.000Z', 'Two WEEKs after the payment being refunded');
  });

  test('ignores-the-trial-cycle', async () => {
    const { ctx } = await emulator();
    // monthlyPlan leads with a 7-day TRIAL cycle: the REGULAR one is the billing period
    const sub = { plan_id: 'P-TEST', billing_info: {} };

    const periodEnd = await resolve({ sub, plan: monthlyPlan, ctx });

    assert.strictEqual(periodEnd.toISOString(), '2026-04-01T00:00:00.000Z', 'The REGULAR cycle is the billing interval, not the trial');
  });

  test('refuses-when-the-subscription-has-no-plan', async () => {
    const { ctx } = await emulator();
    const sub = { billing_info: {} };

    await assert.rejects(resolve({ sub, plan: monthlyPlan, ctx }), { message: /billing period cannot be derived/i }, 'No next_billing_time and no plan_id must refuse');
  });

  test('refuses-when-the-plan-has-no-regular-cycle', async () => {
    const { ctx } = await emulator();
    const sub = { plan_id: 'P-TEST', billing_info: {} };
    const trialOnlyPlan = { id: 'P-TEST', billing_cycles: [{ tenure_type: 'TRIAL', frequency: { interval_unit: 'DAY', interval_count: 7 } }] };

    await assert.rejects(resolve({ sub, plan: trialOnlyPlan, ctx }), { message: 'PayPal plan "P-TEST" has no REGULAR billing cycle: the billing period cannot be derived' }, 'A plan with no REGULAR cycle must refuse');
  });

  test('refuses-when-the-plan-lookup-fails', async () => {
    const { ctx } = await emulator();
    const sub = { plan_id: 'P-GONE', billing_info: {} };

    await assert.rejects(resolve({ sub, plan: null, ctx }), { message: /PayPal API 404/ }, 'A failed plan lookup must surface, not fall back to a guess');
  });

  test('refuses-an-unknown-interval-unit', async () => {
    const { ctx } = await emulator();
    const sub = { plan_id: 'P-TEST', billing_info: {} };
    const oddPlan = { id: 'P-TEST', billing_cycles: [{ tenure_type: 'REGULAR', frequency: { interval_unit: 'FORTNIGHT', interval_count: 1 } }] };

    await assert.rejects(resolve({ sub, plan: oddPlan, ctx }), { message: 'PayPal plan "P-TEST": Unknown billing unit "FORTNIGHT"' }, 'An interval unit we cannot convert must refuse');
  });
});

describe('PayPal refund: the transactions it reads', () => {
  test('lists-one-utc-year-back-in-any-zone', async (t) => {
    const { ctx } = await emulator();
    // The zone belongs to the whole process, so the case sets it and puts it back;
    // Los Angeles is on summer time this Mar 8 but was not on the last one
    t.after(applyEnv({ TZ: 'America/Los_Angeles' }));
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-08T12:00:00.000Z') });
    const calls = [];

    await assert.rejects(
      withPayPalRequest(requestReturning({}, calls), () => paypalRefund.processRefund({ resourceId: 'I-TEST-WINDOW', uid: '_test-refund-window', ctx })),
      { message: /PayPal API 404/ },
      'the stand-in answers no list, so the refund stops after asking',
    );

    assert.strictEqual(new URL(calls[0].endpoint, 'https://paypal.test').searchParams.get('start_time'), '2025-03-08T12:00:00.000Z', 'one UTC year before now, not an hour off from a local-time step');
  });
});
