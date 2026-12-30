/**
 * Test: an event of an older plan, while the person's record holds another one, bought since or
 * given by hand. The record keeps the one it holds. What happened to the older one is judged by
 * its own order: its end is mailed once, and a refund of it is mailed too.
 *
 * The real trigger runs over a project of the case's own on the emulator (_webhook-harness.js),
 * each run over what the one before it left. Each `… skipped (testing mode)` line is one mail
 * that would have gone out.
 */
const { runTrigger, stamp, paidSubscription, subscriberDocs, subscriptionPayload, stripeAccount, withStripe } = require('../../../lib/_webhook-harness.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-older-plan-uid';
const OLDER = { uid: UID, orderId: '1010-1010-1010', resourceId: 'sub_test_older' };
const NEWER = { uid: UID, orderId: '2020-2020-2020', resourceId: 'sub_test_newer' };

// The person's record is the newer plan's, and each plan has its order
const SEED = { ...subscriberDocs({ ...OLDER, provider: 'test' }), ...subscriberDocs({ ...NEWER, provider: 'test' }) };
const HELD = SEED[`users/${UID}`].subscription;

/** One event of the older plan over these documents, but for its own of an earlier run: runTrigger's answer, and the `mails` it made, by name. */
async function run(docs, eventId, eventType, payload, options = {}) {
  const seed = Object.fromEntries(Object.entries(docs).filter(([docPath]) => docPath !== `payments-webhooks/${eventId}`));
  const answer = await runTrigger({ ...OLDER, eventId, eventType, payload, seed, ...options });
  const event = answer.store.get(`payments-webhooks/${eventId}`);
  assert.strictEqual(event.status, 'completed', event.error);

  return {
    ...answer,
    event,
    mails: answer.logs.map((line) => line.match(/Transition handler skipped \(testing mode\): (\S+)/)?.[1]).filter(Boolean),
  };
}

/** The event of the older plan's end. */
const end = (docs, options) => run(docs, 'evt_older_end', 'customer.subscription.deleted', { ...subscriptionPayload(OLDER), status: 'canceled', canceled_at: Math.floor(Date.now() / 1000) }, options);

describe('An older plan, while the record holds a newer one', () => {
  test('ends on its order alone, and is mailed once however often its event comes', async () => {
    const first = await end(SEED);

    assert.deepStrictEqual(first.store.get(`users/${UID}`).subscription, HELD);
    assert.strictEqual(first.store.get(`payments-orders/${OLDER.orderId}`).unified.status, 'cancelled');
    assert.deepStrictEqual([first.event.transition, first.mails], ['subscription-cancelled', ['subscription/subscription-cancelled']]);

    const again = await end(Object.fromEntries(first.store), { previouslyCompleted: true });

    assert.deepStrictEqual(again.store.get(`users/${UID}`).subscription, HELD);
    assert.deepStrictEqual([again.event.transition, again.mails], [null, []]);
  });

  test('that is cancelled with time left runs out on its order alone, and is mailed', async () => {
    const { store, event, mails } = await run(SEED, 'evt_older_cancel', 'customer.subscription.updated', { ...subscriptionPayload(OLDER), cancel_at_period_end: true });

    assert.deepStrictEqual(store.get(`users/${UID}`).subscription, HELD);
    const { status, cancellation } = store.get(`payments-orders/${OLDER.orderId}`).unified;
    assert.deepStrictEqual([status, cancellation.pending], ['active', true]);
    assert.deepStrictEqual([event.transition, mails], ['cancellation-requested', ['subscription/cancellation-requested']]);
  });

  test('whose money goes back late is mailed about the refund', async () => {
    const { store } = await end(SEED);
    const charge = {
      id: 'ch_test_older', object: 'charge', amount: 499, amount_refunded: 499, currency: 'usd', subscription: OLDER.resourceId,
      metadata: { uid: UID, orderId: OLDER.orderId }, refunds: { data: [{ id: 're_test_older', amount: 499, currency: 'usd', reason: 'requested_by_customer' }] },
    };

    const refund = await run(Object.fromEntries(store), 'evt_older_refund', 'charge.refunded', charge, { chargeId: charge.id, refundId: 're_test_older' });

    assert.deepStrictEqual(refund.store.get(`users/${UID}`).subscription, HELD);
    assert.deepStrictEqual([refund.event.transition, refund.mails], ['payment-refunded', ['subscription/payment-refunded']]);
  });
});

describe('An older plan that is cancelled with time left, while the record holds one given by hand', () => {
  test('whose failed payment is heard of late: its order alone hears of it, and nobody is mailed', async () => {
    const lastDay = stamp(stamp().timestampUNIX + 86400);
    const leaving = { ...paidSubscription(OLDER), expires: lastDay, cancellation: { pending: true, date: lastDay } };
    const given = { ...leaving, expires: stamp('2099-03-15T00:00:00Z'), cancellation: { pending: false, date: lastDay }, payment: { ...leaving.payment, resourceId: null } };
    const docs = subscriberDocs({ ...OLDER, subscription: leaving });
    docs[`users/${UID}`].subscription = given;
    // Stripe has tried the last invoice once more, and still calls the plan active until its last day
    const atStripe = { ...subscriptionPayload(OLDER), cancel_at_period_end: true, cancel_at: lastDay.timestampUNIX };
    const invoice = { id: 'in_test_older', object: 'invoice', status: 'open', parent: { type: 'subscription_details', subscription_details: { subscription: OLDER.resourceId, metadata: atStripe.metadata } } };

    const { store, event, mails } = await withStripe(stripeAccount({ subscriptions: [atStripe], invoices: [invoice] }), () => run(docs, 'evt_older_failed', 'invoice.payment_failed', invoice, { provider: 'stripe' }));

    assert.deepStrictEqual(store.get(`users/${UID}`).subscription, given);
    assert.strictEqual(store.get(`payments-orders/${OLDER.orderId}`).unified.payment.updatedBy.event.name, 'invoice.payment_failed');
    assert.deepStrictEqual([event.transition, mails], [null, []]);
  });
});
