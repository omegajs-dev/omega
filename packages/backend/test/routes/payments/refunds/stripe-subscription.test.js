/**
 * Test: the Stripe refund provider refunds a subscription's latest payment.
 *
 * In the stated API version an invoice names no `payment_intent`: what paid it is the
 * paid entry of its `payments`, and the period paid for is on the subscription's item,
 * never the invoice's own period, which is the one before. The amount back is what the
 * rest of the period is worth, and the subscription is cancelled at once.
 *
 * Stripe's answers are the one stand-in (_webhook-harness.js's stripeAccount), in the
 * shape of the stated version; the provider runs for real against them.
 */
const stripeRefund = require('../../../../dist/omega/routes/payments/refund/providers/stripe.js');
const { stripeAccount, withStripe } = require('../../../lib/_webhook-harness.js');
const { subscriptionItems } = require('../../../../dist/omega/libraries/payment/providers/test.js');
const { ownOmega, ownContext } = require('../../../lib/_own-omega.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-stripe-refund-uid';
const SUBSCRIPTION_ID = 'sub_test_stripe_refund';
const INVOICE_ID = 'in_test_stripe_refund';
const PAID_INTENT = 'pi_test_stripe_refund_paid';
const FAILED_INTENT = 'pi_test_stripe_refund_failed';
const PAID_CENTS = 1000;
const DAY = 86400;

/** A Stripe account holding the subscription, its period on its item, and its latest invoice paid by `payments` */
function account({ periodStart, payments }) {
  const nowUNIX = Math.floor(Date.now() / 1000);
  const start = nowUNIX - periodStart;

  return stripeAccount({
    subscriptions: [{
      id: SUBSCRIPTION_ID,
      status: 'active',
      metadata: { uid: UID },
      start_date: start,
      latest_invoice: INVOICE_ID,
      items: subscriptionItems({ product: '_test_premium', interval: 'month', periodStart: start, periodEnd: start + 30 * DAY, unitAmount: PAID_CENTS, currency: 'usd' }),
    }],
    charges: [{ id: 'ch_test_stripe_refund', amount: PAID_CENTS, currency: 'usd', payment_intent: PAID_INTENT }],
    invoices: [{
      id: INVOICE_ID,
      status: 'paid',
      billing_reason: 'subscription_cycle',
      amount_paid: PAID_CENTS,
      currency: 'usd',
      created: start,
      status_transitions: { finalized_at: start, paid_at: start },
      // The invoice's own period is the one before the period it paid for
      period_start: start - 30 * DAY,
      period_end: start,
      parent: { type: 'subscription_details', subscription_details: { subscription: SUBSCRIPTION_ID, metadata: { uid: UID } } },
      payments: payments.map((payment) => payment(start)),
    }],
  });
}

// An entry of the invoice's `payments`, made at the period's start
const paid = (intent) => (at) => ({ status: 'paid', amount_paid: PAID_CENTS, amount_requested: PAID_CENTS, currency: 'usd', created: at, status_transitions: { paid_at: at, canceled_at: null }, payment: { type: 'payment_intent', payment_intent: intent } });
const failed = (intent) => (at) => ({ status: 'canceled', amount_paid: null, amount_requested: PAID_CENTS, currency: 'usd', created: at, status_transitions: { paid_at: null, canceled_at: at }, payment: { type: 'payment_intent', payment_intent: intent } });

/** The subscription as the user's doc holds it */
function subscription() {
  return {
    product: { id: 'premium', name: 'Premium' },
    status: 'active',
    payment: { provider: 'stripe', resourceId: SUBSCRIPTION_ID, frequency: 'monthly', unitAmount: 1000, currency: 'USD' },
  };
}

function refund(stripe) {
  const { ctx } = ownContext(ownOmega());

  return withStripe(stripe, () => stripeRefund.processRefund({ resourceId: SUBSCRIPTION_ID, uid: UID, subscription: subscription(), ctx }));
}

describe('The Stripe refund provider refunds the payment the latest invoice was paid by', () => {
  test('a subscription paid today is refunded in full and cancelled', async () => {
    const stripe = account({ periodStart: 3600, payments: [paid(PAID_INTENT)] });

    const result = await refund(stripe);
    const refunds = stripe.called('refunds.create').map((call) => call.args[0]);

    assert.strictEqual(refunds.length, 1, 'one refund is made');
    assert.strictEqual(refunds[0].payment_intent, PAID_INTENT, 'of the payment the invoice names in its payments');
    assert.ok(refunds[0].amount === undefined || refunds[0].amount === PAID_CENTS, `in full, got ${refunds[0].amount}`);
    assert.strictEqual(result.full, true, 'and the route is told so');
    assert.strictEqual(result.unitAmount, 1000, 'with what came back');
    assert.deepStrictEqual(stripe.called('subscriptions.cancel').map((call) => call.args[0]), [SUBSCRIPTION_ID], 'the subscription is cancelled');
  });

  test('a subscription 15 days into its 30-day period gets half back, by the period on its item', async () => {
    const stripe = account({ periodStart: 15 * DAY, payments: [paid(PAID_INTENT)] });

    const result = await refund(stripe);
    const [made] = stripe.called('refunds.create').map((call) => call.args[0]);

    // Day rounding may move it by one day's worth either way: 1/30 of the payment
    assert.ok(made.amount >= 450 && made.amount <= 550, `half of ${PAID_CENTS} comes back, got ${made.amount}`);
    assert.strictEqual(made.payment_intent, PAID_INTENT, 'from the payment that paid for the period');
    assert.strictEqual(result.full, false, 'a part refund is not a full one');
    assert.strictEqual(result.unitAmount, made.amount, 'and the route is told the number Stripe was asked for');
  });

  test('of an invoice with a failed payment and a paid one, the paid one is refunded', async () => {
    const stripe = account({ periodStart: 3600, payments: [failed(FAILED_INTENT), paid(PAID_INTENT)] });

    await refund(stripe);

    assert.deepStrictEqual(stripe.called('refunds.create').map((call) => call.args[0].payment_intent), [PAID_INTENT], 'a declined attempt moved no money to give back');
  });

  test('an invoice with no paid payment fails with today\'s message and refunds nothing', async () => {
    const stripe = account({ periodStart: 3600, payments: [failed(FAILED_INTENT)] });

    await assert.rejects(refund(stripe), /No payment found for the latest invoice/, 'nothing was paid, so nothing can be refunded');
    assert.deepStrictEqual(stripe.called('refunds.create'), [], 'and no refund is attempted');
  });
});
