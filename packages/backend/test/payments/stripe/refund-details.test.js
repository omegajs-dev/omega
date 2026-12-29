/**
 * Test: Stripe getRefundDetails().
 *
 * The refund's amount, currency and reason come off Stripe's own record of the
 * charge, never out of the webhook envelope: the one-time refund path already
 * fetched it, and the subscription path (whose fetched resource is the SUBSCRIPTION)
 * takes the charge placement read, handed over in `records`.
 *
 * The SDK is the one thing stubbed here: retrieving a charge needs a live Stripe
 * account. Everything under test runs for real.
 */
const Stripe = require('../../../dist/omega/libraries/payment/providers/stripe.js');
const { stripeAccount, withStripe } = require('../../lib/_webhook-harness.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const CHARGE_ID = 'ch_test_refund_details';
const INTENT_ID = 'pi_test_refund_details';
const SUBSCRIPTION_ID = 'sub_test_refund_details';

/** A Stripe charge refunded for `amountCents` */
function charge(amountCents, reason) {
  return {
    id: CHARGE_ID,
    object: 'charge',
    amount_refunded: amountCents,
    currency: 'usd',
    payment_intent: INTENT_ID,
    refunds: { data: [{ id: 're_test', amount: amountCents, currency: 'usd', reason: reason }] },
  };
}

/** The envelope a charge.refunded event arrives in, claiming `amountCents` */
function envelope(amountCents, reason) {
  return { id: 'evt_test', type: 'charge.refunded', data: { object: charge(amountCents, reason) } };
}

describe('Stripe getRefundDetails() reads the charge Stripe answered for', () => {
  test('reads-the-charge-already-in-hand', async () => {
    // The one-time refund path resolves to the charge itself: it is already the
    // provider's answer, so there is nothing to look up a second time.
    const stripe = stripeAccount();
    const { ctx } = ownContext(ownOmega());

    const details = await withStripe(stripe, () => {
      return Stripe.getRefundDetails(charge(999, 'requested_by_customer'), { raw: envelope(99999, 'fraudulent'), eventType: 'charge.refunded', resourceType: 'charge', ctx });
    });

    assert.strictEqual(details.unitAmount, 999, 'The amount comes off the fetched charge');
    assert.strictEqual(details.currency, 'USD', 'The currency comes off the fetched charge');
    assert.strictEqual(details.reason, 'requested_by_customer', 'The reason comes off the fetched charge');
    assert.deepStrictEqual(stripe.called('charges.retrieve'), [], 'A charge already in hand is not fetched again');
  });

  test('takes-the-charge-placement-read', async () => {
    // The subscription refund path: the resource is the subscription, which
    // carries no refund fields at all, so the numbers come off the charge
    // placement read (with its refunds expanded) and Stripe is not asked again.
    const stripe = stripeAccount();
    const subscription = { id: SUBSCRIPTION_ID, object: 'subscription', status: 'active' };
    const records = { charge: charge(999, 'requested_by_customer'), invoice: { id: 'in_test_refund_details', object: 'invoice' } };
    const { ctx } = ownContext(ownOmega());

    const details = await withStripe(stripe, () => {
      return Stripe.getRefundDetails(subscription, { raw: envelope(99999, 'fraudulent'), eventType: 'charge.refunded', resourceType: 'subscription', records, ctx });
    });

    assert.strictEqual(details.unitAmount, 999, 'The amount is Stripe\'s, not the envelope\'s');
    assert.strictEqual(details.currency, 'USD', 'And so is the currency');
    assert.strictEqual(details.reason, 'requested_by_customer', 'And the reason, off the refunds placement listed');
    assert.deepStrictEqual(stripe.calls, [], 'The charge in hand is not read again');
  });

  test('a-subscription-refund-with-no-charge-in-hand-is-a-broken-invariant', async () => {
    // Only placement makes a Stripe refund a subscription's, and placement read the
    // charge: a subscription refund without it was never placed, so it throws
    const stripe = stripeAccount({ charges: [{ ...charge(999, 'requested_by_customer'), refunds: charge(999, 'requested_by_customer').refunds.data }] });
    const { ctx } = ownContext(ownOmega());

    await assert.rejects(withStripe(stripe, () => {
      return Stripe.getRefundDetails({ id: SUBSCRIPTION_ID, object: 'subscription' }, { raw: envelope(99999, 'fraudulent'), eventType: 'charge.refunded', resourceType: 'subscription', records: {}, ctx });
    }), (e) => {
      assert.ok(e.message.includes(`subscription ${SUBSCRIPTION_ID} has no refunded charge in hand`), `the invariant names the subscription: ${e.message}`);
      return true;
    });

    assert.deepStrictEqual(stripe.calls, [], 'Stripe is asked for nothing');
  });

  test('an-unrefunded-charge-reports-no-amount', async () => {
    const details = Stripe.toRefundDetails({ id: CHARGE_ID, object: 'charge', currency: 'eur' });

    assert.strictEqual(details.unitAmount, null, 'Nothing came back, so no amount is reported');
    assert.strictEqual(details.currency, 'EUR', 'The charge\'s own currency still comes through');
    assert.strictEqual(details.reason, null, 'And no reason is invented');
  });
});
