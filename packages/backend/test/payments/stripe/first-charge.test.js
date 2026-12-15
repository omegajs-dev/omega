/**
 * Test: Stripe isFirstCharge(), whether a charge was its subscription's first.
 *
 * A subscription's purchase is reported when it starts, so its first paid invoice
 * must not be reported again as a renewal. Stripe says which invoice that is: the one
 * whose `billing_reason` is `subscription_create`. A subscription's charge on Stripe is
 * its invoice, so the charge id asked about is the invoice's.
 *
 * Only Stripe's answers are stand-ins (_webhook-harness.js's stripeAccount).
 */
const Stripe = require('../../../dist/omega/libraries/payment/providers/stripe.js');
const { stripeAccount, withStripe, subscriptionPayload } = require('../../lib/_webhook-harness.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const SUBSCRIPTION_ID = 'sub_test_first_charge';
const FIRST_INVOICE = 'in_test_first_charge_create';
const RENEWAL_INVOICE = 'in_test_first_charge_cycle';

/** An invoice of the subscription, billed for `reason` */
function invoice(id, reason) {
  return {
    id: id,
    status: 'paid',
    billing_reason: reason,
    parent: { type: 'subscription_details', subscription_details: { subscription: SUBSCRIPTION_ID, metadata: {} } },
    payments: [],
  };
}

function account(options = {}) {
  return stripeAccount({
    subscriptions: [subscriptionPayload({ uid: '_test-first-charge-uid', orderId: '5470-5470-5470', resourceId: SUBSCRIPTION_ID })],
    invoices: [invoice(FIRST_INVOICE, 'subscription_create'), invoice(RENEWAL_INVOICE, 'subscription_cycle')],
    ...options,
  });
}

function isFirstCharge(stripe, chargeId) {
  const { ctx } = ownContext(ownOmega());
  const subscription = subscriptionPayload({ uid: '_test-first-charge-uid', orderId: '5470-5470-5470', resourceId: SUBSCRIPTION_ID });

  return withStripe(stripe, () => Stripe.isFirstCharge(subscription, chargeId, { ctx }));
}

describe('Stripe isFirstCharge()', () => {
  test('the invoice that created the subscription is its first charge', async () => {
    assert.strictEqual(await isFirstCharge(account(), FIRST_INVOICE), true, 'billing_reason subscription_create');
  });

  test('a renewal invoice is not', async () => {
    assert.strictEqual(await isFirstCharge(account(), RENEWAL_INVOICE), false, 'billing_reason subscription_cycle');
  });

  test('a Stripe that cannot be reached throws, never answering either way', async () => {
    await assert.rejects(isFirstCharge(account({ unreachable: ['*'] }), FIRST_INVOICE), 'the caller decides what an unanswered question means');
  });
});
