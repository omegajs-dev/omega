/**
 * Test: Stripe getRefundDetails().
 *
 * The refund's amount, currency and reason come off Stripe's own record of the
 * charge, never out of the webhook envelope: the one-time refund path already
 * fetched it, and the subscription path (whose fetched resource is the SUBSCRIPTION)
 * reads it back by the charge id the payload names. The id is an identifier, the
 * trust level every lookup starts from; the numbers are Stripe's.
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

    assert.strictEqual(details.amount, '9.99', 'The amount comes off the fetched charge');
    assert.strictEqual(details.currency, 'USD', 'The currency comes off the fetched charge');
    assert.strictEqual(details.reason, 'requested_by_customer', 'The reason comes off the fetched charge');
    assert.deepStrictEqual(stripe.called('charges.retrieve'), [], 'A charge already in hand is not fetched again');
  });

  test('looks-the-charge-up-when-the-resource-is-not-one', async () => {
    // The subscription refund path: the resource is the subscription, which
    // carries no refund fields at all, so the charge is read back by the id
    // the envelope names. Stripe lists a charge's refunds only when asked to.
    const { refunds, ...refunded } = charge(999, 'requested_by_customer');
    const stripe = stripeAccount({
      charges: [{ ...refunded, refunds: refunds.data }],
      invoices: [{
        id: 'in_test_refund_details',
        parent: { type: 'subscription_details', subscription_details: { subscription: SUBSCRIPTION_ID, metadata: {} } },
        payments: [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: INTENT_ID } }],
      }],
    });
    const subscription = { id: SUBSCRIPTION_ID, object: 'subscription', status: 'active' };
    const { ctx } = ownContext(ownOmega());

    const details = await withStripe(stripe, () => {
      return Stripe.getRefundDetails(subscription, { raw: envelope(99999, 'fraudulent'), eventType: 'charge.refunded', resourceType: 'subscription', ctx });
    });

    assert.deepStrictEqual([...new Set(stripe.called('charges.retrieve').map((call) => call.args[0]))], [CHARGE_ID], 'By the id the payload names: an identifier, nothing more');
    assert.strictEqual(details.amount, '9.99', 'The amount is Stripe\'s, not the envelope\'s');
    assert.strictEqual(details.reason, 'requested_by_customer', 'And so is the reason, off the refunds Stripe was asked to list');
  });

  test('a-failed-charge-lookup-throws-rather-than-answering-with-the-payload', async () => {
    // An amount that cannot be verified is not written at all. The account
    // holds no such charge, so Stripe answers it as missing.
    const { ctx } = ownContext(ownOmega());
    let threw = null;

    try {
      await withStripe(stripeAccount(), () => {
        return Stripe.getRefundDetails({ id: SUBSCRIPTION_ID, object: 'subscription' }, { raw: envelope(99999, 'fraudulent'), eventType: 'charge.refunded', resourceType: 'subscription', ctx });
      });
    } catch (e) {
      threw = e;
    }

    assert.ok(threw, 'A failed lookup must throw');
    assert.strictEqual(threw.notFound, true, 'A charge Stripe does not have is a terminal miss, classified by the same seam');
    assert.strictEqual(threw.resourceType, 'charge', 'The failure names the lookup that missed');
  });

  test('an-unrefunded-charge-reports-no-amount', async () => {
    const details = Stripe.toRefundDetails({ id: CHARGE_ID, object: 'charge', currency: 'eur' });

    assert.strictEqual(details.amount, null, 'Nothing came back, so no amount is reported');
    assert.strictEqual(details.currency, 'EUR', 'The charge\'s own currency still comes through');
    assert.strictEqual(details.reason, null, 'And no reason is invented');
  });
});
