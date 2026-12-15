/**
 * Test: a Stripe renewal whose payload names no subscription lands on it all the same.
 *
 * An invoice event built in an API version older than the stated one carries no
 * `parent`, so its payload cannot say whose renewal it is. The pipeline reads the
 * invoice again through its own client, in the stated version, and the `parent` that
 * answer carries names the subscription.
 *
 * The real trigger runs over a Firestore of the case's own (_webhook-harness.js), fed
 * the document the webhook route writes; Stripe's answers are the one stand-in.
 */
const { runTrigger, stripeAccount, withStripe, subscriptionPayload } = require('../../../lib/_webhook-harness.js');
const stripeWebhook = require('../../../../dist/omega/routes/payments/webhook/providers/stripe.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-invoice-placement-uid';
const ORDER_ID = '5460-5460-5460';
const SUBSCRIPTION_ID = 'sub_test_invoice_placement';
const INVOICE_ID = 'in_test_invoice_placement';
const EVENT_ID = '_test-invoice-placement-evt';

/** The subscriber's documents: an active Premium subscription with its order */
function subscriberDocs() {
  const subscription = {
    product: { id: 'premium', name: 'Premium' },
    status: 'active',
    payment: { provider: 'stripe', resourceId: SUBSCRIPTION_ID, orderId: ORDER_ID, frequency: 'monthly', price: 4.99 },
  };

  return {
    [`users/${UID}`]: { auth: { uid: UID }, subscription: subscription },
    [`payments-orders/${ORDER_ID}`]: { id: ORDER_ID, type: 'subscription', owner: UID, provider: 'stripe', resourceId: SUBSCRIPTION_ID, unified: subscription },
  };
}

describe('A Stripe renewal is placed by Stripe\'s own invoice', () => {
  test('a subscription_cycle invoice with no parent is read again, and the renewal lands on its subscription', async () => {
    // What an endpoint in an older version sends: no `parent`
    const payload = { id: INVOICE_ID, object: 'invoice', billing_reason: 'subscription_cycle', status: 'paid', amount_paid: 499, currency: 'usd', metadata: {} };
    const stripe = stripeAccount({
      subscriptions: [subscriptionPayload({ uid: UID, orderId: ORDER_ID, resourceId: SUBSCRIPTION_ID })],
      invoices: [{
        ...payload,
        parent: { type: 'subscription_details', subscription_details: { subscription: SUBSCRIPTION_ID, metadata: { uid: UID, orderId: ORDER_ID } } },
        payments: [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: 'pi_test_invoice_placement' } }],
      }],
    });
    const envelope = { id: EVENT_ID, type: 'invoice.payment_succeeded', data: { object: payload } };
    const parsed = stripeWebhook.parseWebhook({ body: envelope });

    const { store } = await withStripe(stripe, () => runTrigger({
      uid: parsed.uid,
      orderId: ORDER_ID,
      resourceId: parsed.resourceId,
      eventId: EVENT_ID,
      eventType: parsed.eventType,
      resourceType: parsed.resourceType,
      category: parsed.category,
      chargeId: parsed.chargeId || null,
      provider: 'stripe',
      raw: envelope,
      seed: subscriberDocs(),
      authUids: [UID],
    }));

    const event = store.get(`payments-webhooks/${EVENT_ID}`);

    assert.ok(stripe.called('invoices.retrieve').some((call) => call.args[0] === INVOICE_ID), 'the invoice is read again from Stripe');
    assert.strictEqual(event.status, 'completed', `the event completes, got ${event.status}: ${event.error || 'no error'}`);
    assert.strictEqual(event.event.resourceType, 'subscription', 'its resource is the subscription');
    assert.strictEqual(event.event.resourceId, SUBSCRIPTION_ID, 'the one Stripe\'s invoice names');
    assert.strictEqual(store.get(`payments-orders/${ORDER_ID}`).metadata?.updatedBy?.event?.id, EVENT_ID, 'and the renewal is written onto that subscription\'s order');
  });
});
