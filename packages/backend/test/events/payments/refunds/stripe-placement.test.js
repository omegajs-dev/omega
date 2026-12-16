/**
 * Test: a Stripe refund is placed by Stripe's record, never by its payload.
 *
 * `charge.refunded` arrives as its charge. Whether that charge paid a subscription's
 * invoice is asked of Stripe (invoiceOfCharge), so the version a webhook endpoint was
 * made in, which decides whether the payload names an invoice at all, never decides
 * where the refund lands. A lookup Stripe cannot answer defers the event.
 *
 * The real trigger runs over a Firestore of the case's own (_webhook-harness.js), fed
 * the document the webhook route writes; Stripe's answers are the one stand-in.
 */
const { stripeAccount, stripeRefund } = require('../../../lib/_webhook-harness.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-stripe-placement-uid';
const ORDER_ID = '5450-5450-5450';
const SUBSCRIPTION_ID = 'sub_test_stripe_placement';
const INVOICE_ID = 'in_test_stripe_placement';
const EVENT_ID = '_test-stripe-placement-evt';

const { refundedCharge, subscriptionAccount, subscriberDocs, oneTimeOrder, deliver } = stripeRefund({
  uid: UID,
  orderId: ORDER_ID,
  subscriptionId: SUBSCRIPTION_ID,
  invoiceId: INVOICE_ID,
  chargeId: 'ch_test_stripe_placement',
  intentId: 'pi_test_stripe_placement',
  checkoutId: 'cs_test_stripe_placement',
  refundId: 're_test_stripe_placement',
  eventId: EVENT_ID,
});

/** The charge.refunded envelope the webhook route receives, carrying `payload` */
function chargeRefunded(payload) {
  return { id: EVENT_ID, type: 'charge.refunded', data: { object: payload } };
}

/** The payload a charge.refunded carries, without what the stated version dropped */
function payloadOf(charge) {
  const { refunds, ...rest } = charge;

  return { object: 'charge', ...rest, refunds: { object: 'list', data: refunds } };
}

describe('A Stripe refund lands where Stripe\'s record says the charge belongs', () => {
  for (const [name, extra] of [['names no invoice', {}], ['still names the old invoice and subscription', { invoice: 'in_test_payload_says', subscription: 'sub_test_payload_says' }]]) {
    test(`a subscription's charge whose payload ${name} is that subscription's refund`, async () => {
      const { store } = await deliver({ stripe: subscriptionAccount(), envelope: chargeRefunded({ ...payloadOf(refundedCharge({})), ...extra }), seed: subscriberDocs() });
      const event = store.get(`payments-webhooks/${EVENT_ID}`);

      assert.strictEqual(event.status, 'completed', `the event completes, got ${event.status}: ${event.error || 'no error'}`);
      assert.strictEqual(event.event.category, 'subscription', 'the refund is a subscription\'s');
      assert.strictEqual(event.event.resourceType, 'subscription', 'its resource is the subscription');
      assert.strictEqual(event.event.resourceId, SUBSCRIPTION_ID, 'the one the charge\'s invoice names');
      assert.strictEqual(event.event.chargeId, INVOICE_ID, 'and the invoice is the charge it reverses');
      assert.strictEqual(event.transition, 'payment-refunded', 'so the subscription\'s refund is what is detected');
    });
  }

  test('a one-time purchase\'s charge stays a one-time refund', async () => {
    const stripe = stripeAccount({ charges: [refundedCharge({ uid: UID, orderId: ORDER_ID, productId: 'premium' })] });
    const { store } = await deliver({ stripe, envelope: chargeRefunded(payloadOf(refundedCharge({ uid: UID, orderId: ORDER_ID, productId: 'premium' }))), seed: oneTimeOrder() });
    const event = store.get(`payments-webhooks/${EVENT_ID}`);

    assert.strictEqual(event.status, 'completed', `the event completes, got ${event.status}: ${event.error || 'no error'}`);
    assert.strictEqual(event.event.category, 'one-time', 'no invoice was paid by it');
    assert.strictEqual(event.event.resourceType, 'charge', 'so the charge stays its resource');
    assert.strictEqual(event.transition, 'purchase-refunded', 'and the purchase\'s refund is detected');
    assert.strictEqual(store.get(`payments-orders/${ORDER_ID}`).unified.status, 'refunded', 'on the purchase it reverses');
  });

  test('a Stripe that cannot be reached for the lookup defers the event to the retry sweep', async () => {
    // The owner is known, so nothing but the unanswered lookup can fail the event
    const { store } = await deliver({
      stripe: subscriptionAccount({ unreachable: ['invoicePayments.list', 'invoices.list', 'invoices.retrieve'] }),
      envelope: chargeRefunded(payloadOf(refundedCharge({ uid: UID }))),
      seed: subscriberDocs(),
      owner: UID,
    });
    const event = store.get(`payments-webhooks/${EVENT_ID}`);

    assert.strictEqual(event.status, 'failed', 'an unanswered lookup is never a one-time purchase');
    assert.match(event.error || '', /invoice/i, `the failure names the lookup of the charge's invoice, got: ${event.error}`);
    assert.notStrictEqual(event.deadLetter, true, 'and never terminal: the retry sweep puts it back');
    assert.strictEqual(event.retryCount, 1, 'this attempt is counted toward the ladder');
    assert.strictEqual(store.get(`users/${UID}`).subscription.status, 'active', 'nothing is written meanwhile');
  });
});
