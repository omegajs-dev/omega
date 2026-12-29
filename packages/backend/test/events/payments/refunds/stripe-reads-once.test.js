/**
 * Test: a Stripe webhook run reads each Stripe record once.
 *
 * Placement (`placeEvent()`) reads the refunded charge and the invoice it paid, or an
 * invoice whose payload names no subscription, and hands back what it read. The run's
 * later steps (the resource lookup, the refund's numbers, its linkage check, the
 * first-charge answer) take those records instead of asking Stripe again, and answer
 * exactly what they answered before.
 *
 * The real trigger runs over a Firestore of the case's own (_webhook-harness.js); Stripe's
 * answers are the one stand-in, and its call log is what each count reads.
 */
const { stripeAccount, withStripe, stripeRefund, runTrigger } = require('../../../lib/_webhook-harness.js');
const Stripe = require('../../../../dist/omega/libraries/payment/providers/stripe.js');
const analytics = require('../../../../dist/omega/events/firestore/payments-webhooks/analytics.js');
const stripeWebhook = require('../../../../dist/omega/routes/payments/webhook/providers/stripe.js');
const { ownOmega, ownContext } = require('../../../lib/_own-omega.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-stripe-reads-once-uid';
const OTHER_UID = '_test-stripe-reads-once-other';
const ORDER_ID = '5490-5490-5490';
const SUBSCRIPTION_ID = 'sub_test_stripe_reads_once';
const INVOICE_ID = 'in_test_stripe_reads_once';
const CHARGE_ID = 'ch_test_stripe_reads_once';
const EVENT_ID = '_test-stripe-reads-once-evt';

const { refundedCharge, subscriptionAccount, subscriberDocs, oneTimeOrder, deliver } = stripeRefund({
  uid: UID,
  orderId: ORDER_ID,
  subscriptionId: SUBSCRIPTION_ID,
  invoiceId: INVOICE_ID,
  chargeId: CHARGE_ID,
  intentId: 'pi_test_stripe_reads_once',
  checkoutId: 'cs_test_stripe_reads_once',
  refundId: 're_test_stripe_reads_once',
  eventId: EVENT_ID,
});

/** The charge.refunded envelope, its payload claiming numbers Stripe never moved */
function refundEnvelope(charge) {
  const { refunds, ...rest } = charge;

  return { id: EVENT_ID, type: 'charge.refunded', data: { object: { object: 'charge', ...rest, amount_refunded: 99999, refunds: { object: 'list', data: refunds.map((refund) => ({ ...refund, amount: 99999, reason: 'fraudulent' })) } } } };
}

/** How many times `method` asked Stripe for `id` */
function readsOf(stripe, method, id) {
  return stripe.called(method).filter((call) => call.args[0] === id).length;
}

/** Place a subscription's refund through the library as the pipeline does, answering what placement handed back */
async function placeSubscriptionRefund(ctx) {
  const envelope = refundEnvelope(refundedCharge({}));
  const parsed = stripeWebhook.parseWebhook({ body: envelope });
  // The event as the webhook route stores it on the doc
  const event = { type: parsed.eventType, category: parsed.category, resourceType: parsed.resourceType, resourceId: parsed.resourceId, refundId: parsed.refundId || null, chargeId: parsed.chargeId || null };
  const placed = await Stripe.placeEvent(event, { raw: envelope, ctx });

  assert.strictEqual(placed.resourceType, 'subscription', 'placement put the refund on the subscription its charge paid');

  const subscription = await Stripe.fetchResource(placed.resourceType, placed.resourceId, { ctx, raw: envelope });

  return { envelope, placed, subscription };
}

describe('A Stripe webhook run reads each Stripe record once', () => {
  test('a subscription refund reads its charge once and its invoice once', async () => {
    const stripe = subscriptionAccount();
    const { store } = await deliver({ stripe, envelope: refundEnvelope(refundedCharge({})), seed: subscriberDocs() });
    const event = store.get(`payments-webhooks/${EVENT_ID}`);

    assert.strictEqual(event.status, 'completed', `the refund completes, got ${event.status}: ${event.error || 'no error'}`);
    assert.strictEqual(event.transition, 'payment-refunded', 'as the subscription\'s refund');
    assert.strictEqual(readsOf(stripe, 'charges.retrieve', CHARGE_ID), 1, 'the charge placement read is the one the refund\'s numbers come off');
    assert.strictEqual(readsOf(stripe, 'invoices.retrieve', INVOICE_ID), 1, 'the invoice placement read is the one the first-charge answer comes off');
  });

  test('the refund\'s numbers are the charge placement read, never the payload\'s', async () => {
    const stripe = subscriptionAccount();
    const { ctx } = ownContext(ownOmega());

    const details = await withStripe(stripe, async () => {
      const { envelope, placed, subscription } = await placeSubscriptionRefund(ctx);

      return Stripe.getRefundDetails(subscription, { raw: envelope, refundId: placed.refundId || null, eventType: 'charge.refunded', resourceType: placed.resourceType, records: placed.records, ctx });
    });

    assert.deepStrictEqual(details, { unitAmount: 499, currency: 'USD', reason: 'requested_by_customer' }, 'the amount, currency and reason Stripe holds for the charge');
    assert.strictEqual(readsOf(stripe, 'charges.retrieve', CHARGE_ID), 1, 'read once, by placement');
  });

  test('a charge made under another owner is still refused as not linked', async () => {
    const charge = refundedCharge({ uid: OTHER_UID, orderId: ORDER_ID });
    const { store, logs } = await deliver({ stripe: subscriptionAccount({ charge }), envelope: refundEnvelope(charge), seed: subscriberDocs(), owner: UID });
    const event = store.get(`payments-webhooks/${EVENT_ID}`);

    assert.strictEqual(event.refusal?.reason, 'refund-not-linked', `a refund made under another uid is another customer's refund, got ${event.status}: ${event.error || 'no error'}`);
    assert.strictEqual(event.status, 'completed', 'refused and acknowledged, never retried');
    assert.match(logs.join('\n'), /REFUND NOT LINKED/, 'the refusal is loud');
  });

  test('the first-charge answer follows the invoice placement read', async () => {
    for (const [billingReason, first] of [['subscription_create', true], ['subscription_cycle', false]]) {
      const stripe = subscriptionAccount({ billingReason });
      const { ctx } = ownContext(ownOmega());

      const answer = await withStripe(stripe, async () => {
        const { placed, subscription } = await placeSubscriptionRefund(ctx);
        const unified = { trial: { claimed: false }, payment: { resourceId: SUBSCRIPTION_ID } };

        return analytics.resolveFirstCharge({ library: Stripe, category: placed.category, transitionName: 'payment-refunded', eventType: 'charge.refunded', unified, before: unified, resource: subscription, chargeId: placed.chargeId, records: placed.records, provider: 'stripe', ctx });
      });

      assert.strictEqual(answer, first, `billing_reason ${billingReason} is ${first ? '' : 'not '}the first charge`);
      assert.strictEqual(readsOf(stripe, 'invoices.retrieve', INVOICE_ID), 1, `the ${billingReason} invoice is read once, by placement`);
    }
  });

  test('a retried subscription refund, its doc already placed, reads the charge again and books Stripe\'s numbers', async () => {
    const envelope = refundEnvelope(refundedCharge({}));
    const parsed = stripeWebhook.parseWebhook({ body: envelope });
    // The event as the retry sweep finds it: the first run's placement saved on the doc
    const retried = { type: parsed.eventType, category: 'subscription', resourceType: 'subscription', resourceId: SUBSCRIPTION_ID, refundId: parsed.refundId || null, chargeId: INVOICE_ID };
    const stripe = subscriptionAccount();
    const { store } = await withStripe(stripe, () => runTrigger({ ...retried, eventType: retried.type, uid: parsed.uid, orderId: ORDER_ID, eventId: EVENT_ID, provider: 'stripe', raw: envelope, seed: subscriberDocs(), authUids: [UID] }));
    const event = store.get(`payments-webhooks/${EVENT_ID}`);

    assert.strictEqual(event.status, 'completed', `the retry completes, got ${event.status}: ${event.error || 'no error'}`);
    assert.strictEqual(event.transition, 'payment-refunded', 'as the subscription\'s refund');
    assert.deepStrictEqual({ resourceId: event.event.resourceId, chargeId: event.event.chargeId }, { resourceId: SUBSCRIPTION_ID, chargeId: INVOICE_ID }, 'the placement is the same on the second pass');
    assert.strictEqual(readsOf(stripe, 'charges.retrieve', CHARGE_ID), 1, 'the charge is read by the id the envelope names');

    const { ctx } = ownContext(ownOmega());
    const details = await withStripe(subscriptionAccount(), async () => {
      const placed = await Stripe.placeEvent(retried, { raw: envelope, ctx });
      const subscription = await Stripe.fetchResource(placed.resourceType, placed.resourceId, { ctx, raw: envelope });

      return Stripe.getRefundDetails(subscription, { raw: envelope, refundId: placed.refundId, eventType: placed.type, resourceType: placed.resourceType, records: placed.records, ctx });
    });

    assert.deepStrictEqual(details, { unitAmount: 499, currency: 'USD', reason: 'requested_by_customer' }, 'the amount, currency and reason Stripe holds for the charge');
  });

  test('a one-time refund reads its charge once and still merges onto its purchase', async () => {
    const charge = refundedCharge({ uid: UID, orderId: ORDER_ID, productId: 'premium' });
    const stripe = stripeAccount({ charges: [charge] });
    const { store } = await deliver({ stripe, envelope: refundEnvelope(charge), seed: oneTimeOrder() });
    const order = store.get(`payments-orders/${ORDER_ID}`);

    assert.strictEqual(store.get(`payments-webhooks/${EVENT_ID}`).transition, 'purchase-refunded', 'the purchase\'s refund is detected');
    assert.strictEqual(readsOf(stripe, 'charges.retrieve', CHARGE_ID), 1, 'the charge placement read is the event\'s resource');
    assert.strictEqual(order.unified.status, 'refunded', 'the purchase reads as refunded');
    assert.strictEqual(order.unified.payment.refund.unitAmount, 499, 'with the amount Stripe holds');
  });

  test('a one-time refund writes no placement and logs none', async () => {
    const charge = refundedCharge({ uid: UID, orderId: ORDER_ID, productId: 'premium' });
    const placementWrites = [];
    const recordPlacement = (path, data) => {
      if (path === `payments-webhooks/${EVENT_ID}` && data && 'event' in data) placementWrites.push(data);

      return false;
    };

    const { store, logs } = await deliver({ stripe: stripeAccount({ charges: [charge] }), envelope: refundEnvelope(charge), seed: oneTimeOrder(), failPath: recordPlacement });

    assert.strictEqual(store.get(`payments-webhooks/${EVENT_ID}`).status, 'completed', 'the refund completes');
    assert.deepStrictEqual(placementWrites, [], 'placement moved nothing, so nothing is written over the parser\'s answer');
    assert.ok(!logs.some((line) => line.includes('placed by')), `and no line says it was placed:\n${logs.join('\n')}`);
  });

  test('a renewal the parser placed reads its invoice once for the first-charge answer', async () => {
    const payload = {
      id: INVOICE_ID,
      object: 'invoice',
      status: 'paid',
      billing_reason: 'subscription_cycle',
      amount_paid: 499,
      currency: 'usd',
      parent: { type: 'subscription_details', subscription_details: { subscription: SUBSCRIPTION_ID, metadata: { uid: UID, orderId: ORDER_ID } } },
    };
    const stripe = subscriptionAccount();
    const { store } = await deliver({ stripe, envelope: { id: EVENT_ID, type: 'invoice.payment_succeeded', data: { object: payload } }, seed: subscriberDocs() });

    assert.strictEqual(store.get(`payments-webhooks/${EVENT_ID}`).status, 'completed', 'the renewal is processed');
    assert.strictEqual(readsOf(stripe, 'invoices.retrieve', INVOICE_ID), 1, 'no step before had read it, so the first-charge answer reads it once');
  });
});
