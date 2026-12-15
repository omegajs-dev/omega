/**
 * Test: a refund envelope that names no charge fails loudly, not slowly
 *
 * The id at `data.object.id` is guarded BEFORE the charge lookup. Stripe answers an
 * undefined id with an error that is not a 404, which the trigger would read as
 * UNREACHABLE and retry; instead the event is dead-lettered on the first attempt,
 * with the envelope's actual shape in the log.
 *
 * The real trigger runs on the emulator (_webhook-harness.js): the Stripe SDK is the ONE
 * thing stubbed.
 */
const { runTrigger, subscriptionPayload, stripeAccount, withStripe } = require('../../../lib/_webhook-harness.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-envelope-shape-uid';
const ORDER_ID = '5360-5360-5360';
const SUBSCRIPTION_ID = 'sub_test_envelope_shape';
const EVENT_ID = '_test-envelope-shape-evt';

/** A subscriber's account: a lookup by an id it does not hold is answered as Stripe answers it */
function account() {
  return stripeAccount({ subscriptions: [subscriptionPayload({ uid: UID, orderId: ORDER_ID, resourceId: SUBSCRIPTION_ID })] });
}

/** A charge.refunded envelope whose data.object names no charge at all */
function idlessRefund() {
  return {
    object: 'charge',
    amount_refunded: 999,
    currency: 'usd',
    refunds: { data: [{ amount: 999, currency: 'usd', reason: 'requested_by_customer' }] },
  };
}

/** The event under test: a refund whose envelope carries no charge id, stored as the route stores a refund */
function runIdlessRefund(stripe = account()) {
  return withStripe(stripe, () => runTrigger({
    uid: UID,
    orderId: ORDER_ID,
    resourceId: null,
    eventId: EVENT_ID,
    eventType: 'charge.refunded',
    resourceType: 'charge',
    category: 'one-time',
    provider: 'stripe',
    payload: idlessRefund(),
  }));
}

describe('A Stripe refund envelope with no charge id is a permanent failure, not a retry', () => {
  test('the charge is never asked for by an id the envelope does not have', async () => {
    const stripe = account();

    await runIdlessRefund(stripe);

    assert.deepStrictEqual(stripe.called('charges.retrieve'), [], 'a lookup keyed by `undefined` is not a lookup: the guard runs before the call');
  });

  test('the event is terminal on the first attempt, not deferred to the ladder', async () => {
    const { store } = await runIdlessRefund();
    const event = store.get(`payments-webhooks/${EVENT_ID}`);

    assert.strictEqual(event.status, 'failed', 'a malformed envelope is a failure, not a decision the pipeline acknowledges');
    assert.strictEqual(event.deadLetter, true, 'and a terminal one: the retry sweep must never flip it back to pending');
    assert.strictEqual(event.retryCount, 1, 'the attempt that found it is counted, and it is the only one there will be');
  });

  test('the failure names the envelope shape that arrived', async () => {
    const { logs, store } = await runIdlessRefund();
    const output = logs.join('\n');

    assert.match(output, /charge\.refunded/, 'the log names the event that carried it');
    assert.match(output, /amount_refunded/, 'and the keys the envelope DID carry: the shape is what a human debugs from');
    assert.match(store.get(`payments-webhooks/${EVENT_ID}`)?.error || '', /charge id/i, 'the stamped error says what was missing');
  });

  test('nothing is written for an event whose refund could not be read', async () => {
    const { store } = await runIdlessRefund();

    assert.ok(!store.get(`users/${UID}`), 'no subscription lands off a refund the pipeline could not verify');
    assert.ok(!store.get(`payments-orders/${ORDER_ID}`), 'nor an order');
  });
});
