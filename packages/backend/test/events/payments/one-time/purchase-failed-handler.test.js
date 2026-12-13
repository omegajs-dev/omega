/**
 * Test: the one-time purchase-failed handler tells the customer their payment
 * failed. A Stripe `invoice.payment_failed` whose `billing_reason` is not a
 * subscription one parses as `one-time`, and `detectOneTimeTransition()` maps
 * it to `purchase-failed`: a MANUAL invoice nobody watches at a checkout, so
 * unlike `checkout-declined` the failure reaches the customer only through
 * this handler.
 *
 * Called directly, and the email library is RECORDED rather than run, for the
 * same reasons its purchase-refunded twin is.
 */
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../../../dist/omega/events/firestore/payments-webhooks/transitions/one-time/purchase-failed.js'));
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const ORDER_ID = '5544-3322-1100';

function context(logs, sent) {
  return {
    before: null,
    after: { product: { id: 'credits-100', name: '100 Credits' }, status: 'failed' },
    order: { id: ORDER_ID, type: 'one-time', unified: { product: { id: 'credits-100' }, payment: { price: 9.99 } } },
    uid: '_test-purchase-failed-uid',
    userDoc: { auth: { uid: '_test-purchase-failed-uid', email: 'buyer@test.dev' } },
    ctx: {
      log: (line) => logs.push(line),
      error: (line) => logs.push(line),
      email: { send: async (payload) => { sent.push(payload); return { status: 'sent' }; } },
      omega: {
        config: { brand: { name: 'Test Brand' } },
      },
    },
  };
}

describe('One-time purchase-failed handler', () => {
  test('records-the-order-that-failed', async () => {
    const logs = [];

    await handler(context(logs, []));

    const line = logs.find((entry) => entry.includes('one-time/purchase-failed'));

    assert.ok(line, `The handler should log the transition, got: ${logs.join(' | ')}`);
    assert.match(line, new RegExp(`orderId=${ORDER_ID}`), 'The line should name the order that failed');
  });

  test('sends-the-failed-payment-email-the-subscription-twin-sends', async () => {
    const sent = [];

    await handler(context([], sent));

    assert.strictEqual(sent.length, 1, `A failed purchase owes the customer exactly one email, got ${sent.length}`);

    const email = sent[0];

    assert.strictEqual(email.template, 'order', 'It rides the one order template, like every other transition');
    assert.deepStrictEqual(email.categories, ['order/payment-failed'], 'Filed under the same category the subscription failure is');
    assert.strictEqual(email.data.content.event, 'payment-failed', 'The order template renders the payment-failed variant off this event');
    assert.match(email.subject, new RegExp(ORDER_ID), 'The subject should name the order that failed');
    assert.strictEqual(email.data.content.id, ORDER_ID, 'The order rides the payload, so the mail can quote what was being bought');
  });
});
