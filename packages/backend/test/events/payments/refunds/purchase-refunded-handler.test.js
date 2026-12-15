/**
 * Test: the one-time purchase-refunded handler's record of the refund, and the
 * mail it owes the customer: its log line is the operator's record of the order
 * and the refund details, and the customer is told through the same generator
 * its subscription twin uses (`order` template, `refunded` event).
 *
 * The handler is called directly: the dispatch that calls it is fire-and-forget
 * and skipped in testing mode, so the emulator journey cannot see either. It runs
 * on a real instance, and its mail through the real mailer up to the capture.
 */
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../../../dist/omega/events/firestore/payments-webhooks/transitions/one-time/purchase-refunded.js'));
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownMailer } = require('../../../lib/_own-omega.js');

const ORDER_ID = '9090-8080-7070';
const REFUND_DETAILS = { amount: '9.99', currency: 'USD', reason: 'requested_by_customer' };

/** Run the handler over the refunded order; answers its log lines, what it mailed and how each mail ended. */
async function runHandler({ refundDetails = REFUND_DETAILS } = {}) {
  const { ctx, logs, sent, statuses } = ownMailer();

  await handler({
    before: null,
    after: { product: { id: 'credits-100', name: '100 Credits' }, status: 'refunded' },
    order: { id: ORDER_ID, type: 'one-time', unified: { product: { id: 'credits-100' }, payment: { price: 9.99 } } },
    uid: '_test-purchase-refunded-uid',
    userDoc: { auth: { uid: '_test-purchase-refunded-uid', email: 'buyer@test.dev' } },
    ctx,
    refundDetails,
  });

  return { logs, sent, ended: await statuses() };
}

describe('One-time purchase-refunded handler', () => {
  test('records-the-amount-that-came-back', async () => {
    const { logs } = await runHandler();
    const line = logs.find((entry) => entry.includes('one-time/purchase-refunded'));

    assert.ok(line, `The handler should log the transition, got: ${logs.join(' | ')}`);
    assert.match(line, new RegExp(`orderId=${ORDER_ID}`), 'The line should name the order refunded');
    assert.match(line, /amount=9\.99 USD/, 'The line should say how much came back');
    assert.match(line, /reason=requested_by_customer/, 'The line should carry the provider reason');
    assert.match(line, /product=credits-100/, 'The line should name what was refunded');
  });

  test('stays-readable-without-refund-details', async () => {
    // A provider library with no getRefundDetails() leaves them null: the
    // record must still say which order was refunded
    const { logs } = await runHandler({ refundDetails: null });
    const line = logs.find((entry) => entry.includes('one-time/purchase-refunded'));

    assert.match(line, new RegExp(`orderId=${ORDER_ID}`), 'The line should still name the order');
    assert.match(line, /amount=unknown USD/, 'An unresolved amount should read as unknown, never as undefined');
  });

  test('sends-the-refunded-email-the-subscription-twin-sends', async () => {
    const { sent, ended } = await runHandler();

    assert.strictEqual(sent.length, 1, `A refunded purchase owes the customer exactly one email, got ${sent.length}`);
    assert.deepStrictEqual(ended, ['captured'], 'It builds and renders whole');

    const email = sent[0];

    assert.strictEqual(email.template, 'order', 'It rides the one order template, like every other transition');
    assert.deepStrictEqual(email.categories, ['order/refunded'], 'Filed under the same category the subscription refund is');
    assert.strictEqual(email.data.content.event, 'refunded', 'The order template renders the refunded variant off this event');
    assert.match(email.subject, new RegExp(ORDER_ID), 'The subject should name the order refunded');
    assert.strictEqual(email.data.content.id, ORDER_ID, 'The order rides the payload, so the receipt can quote it');
    assert.strictEqual(email.data.content._computed.refundAmount, '9.99', 'The refund amount is what the mail is about');
    assert.strictEqual(email.data.content._computed.refundCurrency, 'USD', 'And its currency');
    assert.strictEqual(email.data.content._computed.refundReason, 'requested_by_customer', 'The provider reason rides along, as the twin sends it');
  });
});
