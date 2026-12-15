/**
 * Test: Stripe invoiceOfCharge(), the one way from a charge to its subscription.
 *
 * The stated API version took `invoice` off a charge and `subscription` off an invoice.
 * A subscription's charge is paid through a PaymentIntent the invoice lists among its
 * payments, so the invoice is found by that PaymentIntent, and the invoice's `parent`
 * names the subscription. A one-time purchase is paid by no invoice.
 *
 * Only Stripe's answers are stand-ins, in the shape of the stated version.
 */
const Stripe = require('../../../dist/omega/libraries/payment/providers/stripe.js');
const { stripeAccount, withStripe } = require('../../lib/_webhook-harness.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const SUBSCRIPTION_ID = 'sub_test_invoice_of_charge';
const INVOICE_ID = 'in_test_invoice_of_charge';
const INTENT_ID = 'pi_test_invoice_of_charge';

/** A charge paid through `intent` */
function charge(id, intent) {
  return { id: id, object: 'charge', amount: 999, currency: 'usd', payment_intent: intent, metadata: {} };
}

/** An account holding one subscription invoice, paid by INTENT_ID */
function accountWithSubscriptionInvoice() {
  return stripeAccount({
    invoices: [{
      id: INVOICE_ID,
      billing_reason: 'subscription_cycle',
      parent: { type: 'subscription_details', subscription_details: { subscription: SUBSCRIPTION_ID, metadata: {} } },
      payments: [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: INTENT_ID } }],
    }],
  });
}

function context() {
  return ownContext(ownOmega()).ctx;
}

describe('Stripe invoiceOfCharge()', () => {
  test('a subscription\'s charge answers its invoice, which names the subscription', async () => {
    const invoice = await withStripe(accountWithSubscriptionInvoice(), () => {
      return Stripe.invoiceOfCharge(charge('ch_test_subscription', INTENT_ID), { ctx: context() });
    });

    assert.strictEqual(invoice?.id, INVOICE_ID, 'the invoice the charge\'s PaymentIntent paid');
    assert.strictEqual(invoice.parent.subscription_details.subscription, SUBSCRIPTION_ID, 'and its parent names the subscription');
  });

  test('a charge whose PaymentIntent was expanded answers the same invoice', async () => {
    // A charge from fetchResource('charge') carries its PaymentIntent whole
    const expanded = charge('ch_test_subscription', { id: INTENT_ID, object: 'payment_intent', metadata: {} });

    const invoice = await withStripe(accountWithSubscriptionInvoice(), () => {
      return Stripe.invoiceOfCharge(expanded, { ctx: context() });
    });

    assert.strictEqual(invoice?.id, INVOICE_ID, 'the lookup is by the PaymentIntent\'s id, however the charge carries it');
  });

  test('a one-time purchase\'s charge answers null', async () => {
    const invoice = await withStripe(accountWithSubscriptionInvoice(), () => {
      return Stripe.invoiceOfCharge(charge('ch_test_one_time', 'pi_test_one_time'), { ctx: context() });
    });

    assert.strictEqual(invoice, null, 'no invoice lists that PaymentIntent, so there is no subscription behind it');
  });
});
