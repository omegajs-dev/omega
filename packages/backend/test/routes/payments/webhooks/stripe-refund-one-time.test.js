/**
 * Test: POST /payments/webhook, a ONE-TIME refund reaches the pipeline.
 *
 * `charge.refunded` is answered as its charge, whatever the payload carries: which
 * subscription a charge belongs to is Stripe's record to say, and the pipeline asks it.
 * It must get a category: the route drops an uncategorized event at the door, with
 * nothing said to the customer.
 */
const { callHandler } = require('../../../lib/_route-harness.js');

const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../../../dist/omega/routes/payments/webhook/post.js'));
const stripeProvider = require('../../../../dist/omega/routes/payments/webhook/providers/stripe.js');
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');

const VALID_KEY = () => process.env.OMEGA_WEBHOOK_KEY;

// A refunded charge, in the shape of the stated API version: it names neither an
// invoice nor a subscription. Deliberately carries no orderId: this suite is about
// the door, and an orderId would pull the intent/order writes of a real purchase into it.
function oneTimeRefundedCharge() {
  return {
    id: 'ch_test_one_time_refund',
    object: 'charge',
    amount: 999,
    amount_refunded: 999,
    currency: 'usd',
    payment_intent: 'pi_test_one_time_refund',
    metadata: { uid: '_test-one-time-refund-uid' },
    refunds: { data: [{ id: 're_test_one_time', amount: 999, currency: 'usd', reason: 'requested_by_customer' }] },
  };
}

const refundEvent = (id, charge) => ({
  id: id,
  type: 'charge.refunded',
  data: { object: charge },
});

// This suite is about which events get through the door at all.
function deliver(omega, event) {
  return callHandler({
    omega,
    handler,
    functionName: 'payments-webhook',
    req: {
      query: { provider: 'stripe', key: VALID_KEY() },
      body: event,
      rawBody: Buffer.from(JSON.stringify(event)),
    },
  });
}

describe('Payment webhook: Stripe one-time refunds', () => {
  test('maps-a-one-time-charge-refund-as-one-time', async () => {
    const parsed = stripeProvider.parseWebhook({ body: refundEvent('_test-evt-one-time-refund-parse', oneTimeRefundedCharge()) });

    assert.strictEqual(parsed.category, 'one-time', 'A charge with no subscription and no invoice is a one-time refund');
    assert.strictEqual(parsed.resourceType, 'charge', 'The charge is the only resource the event carries');
    assert.strictEqual(parsed.resourceId, 'ch_test_one_time_refund', 'The charge id is the resource');
    assert.strictEqual(parsed.uid, '_test-one-time-refund-uid', 'The uid comes off the charge metadata');
  });

  test('answers-a-refund-as-its-charge-whatever-the-payload-names', async () => {
    // An endpoint made in an older API version still sends `invoice` and
    // `subscription` on a charge: neither is read, so no endpoint's version
    // decides where the refund lands
    const charge = { ...oneTimeRefundedCharge(), invoice: 'in_test_payload', subscription: 'sub_test_payload' };

    const parsed = stripeProvider.parseWebhook({ body: refundEvent('_test-evt-sub-refund-parse', charge) });

    assert.strictEqual(parsed.resourceType, 'charge', 'The charge is the resource, for the pipeline to place');
    assert.strictEqual(parsed.resourceId, 'ch_test_one_time_refund', 'by its own id');
  });

  test('a-one-time-refund-delivery-lands-a-pipeline-doc', async () => {
    const { firestore, omega } = await emulator();
    const eventId = '_test-evt-one-time-refund-ingest';

    const sent = await deliver(omega, refundEvent(eventId, oneTimeRefundedCharge()));

    assert.strictEqual(sent.code, 200, `A one-time refund should be accepted, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.ok(!sent.body?.ignored, 'A one-time refund must not be ignored as an uncategorized event');

    const doc = await firestore.get(`payments-webhooks/${eventId}`);

    assert.ok(doc, 'The refund should land a pipeline doc');
    assert.strictEqual(doc.event.type, 'charge.refunded', 'The pipeline doc should carry the refund event type');
    assert.strictEqual(doc.event.category, 'one-time', 'The pipeline doc should be categorized one-time');
    assert.strictEqual(doc.event.resourceId, 'ch_test_one_time_refund', 'The pipeline doc should point at the charge');
  });
});
