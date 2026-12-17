/**
 * Test: PayPal isFirstCharge(), whether a sale was its subscription's first charge.
 *
 * A subscription's purchase is reported when it starts, so its first sale must not be
 * reported again as a renewal. PayPal names no first sale, so the subscription's
 * transaction list says: the earliest entry that moved money (COMPLETED,
 * PARTIALLY_REFUNDED or REFUNDED) is the first charge, and a declined, failed or
 * pending attempt before it never was one. The list is read by listTransactions().
 *
 * Only the HTTP call is stubbed: reading a subscription's transactions needs live
 * PayPal credentials.
 */
const PayPal = require('../../../dist/omega/libraries/payment/providers/paypal.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { withPayPalRequest, requestReturning } = require('../../lib/_webhook-harness.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const SUBSCRIPTION = { id: 'I-FIRSTCHARGE', status: 'ACTIVE', plan_id: 'P-FIRSTCHARGE', start_time: '2026-09-01T10:00:00Z', create_time: '2026-09-01T09:59:00Z' };

// The list runs from the subscription's creation to the clock's now, so a case holds the clock here
const NOW = '2026-10-01T00:00:00.000Z';
const LIST_ENDPOINT = `/v1/billing/subscriptions/${SUBSCRIPTION.id}/transactions?start_time=2026-09-01T09:59:00.000Z&end_time=${NOW}`;

/** One entry of the transaction list, `day` days into September */
function transaction(id, status, day) {
  return {
    id: id,
    status: status,
    amount_with_breakdown: { gross_amount: { currency_code: 'USD', value: '9.99' }, net_amount: { currency_code: 'USD', value: '9.40' } },
    time: `2026-09-${String(day).padStart(2, '0')}T10:00:00Z`,
  };
}

/** PayPal answering the transaction list with `transactions`, recording each call in `calls` */
function answering(transactions, calls = []) {
  return requestReturning({ [LIST_ENDPOINT]: { transactions: transactions, links: [] } }, calls);
}

/** Ask about `saleId` with PayPal answering through `request`, the library's own transport put back after */
function isFirstCharge(saleId, request) {
  const { ctx } = ownContext(ownOmega());

  return withPayPalRequest(request, () => PayPal.isFirstCharge(SUBSCRIPTION, saleId, { ctx }));
}

describe('PayPal isFirstCharge()', () => {
  test('a declined, a failed and a pending attempt before the first paid sale are never the first charge', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) });

    const calls = [];
    const list = [
      transaction('SALE-DECLINED', 'DECLINED', 1),
      transaction('SALE-FAILED', 'FAILED', 2),
      transaction('SALE-PENDING', 'PENDING', 3),
      transaction('SALE-FIRST', 'COMPLETED', 4),
      transaction('SALE-RENEWAL', 'COMPLETED', 30),
    ];

    assert.strictEqual(await isFirstCharge('SALE-FIRST', answering(list, calls)), true, 'the earliest sale that moved money is the first charge');
    assert.ok(calls.some((call) => call.endpoint === LIST_ENDPOINT), 'read off the subscription\'s own transaction list');

    for (const unpaid of ['SALE-DECLINED', 'SALE-FAILED', 'SALE-PENDING']) {
      assert.strictEqual(await isFirstCharge(unpaid, answering(list)), false, `${unpaid} moved no money`);
    }

    assert.strictEqual(await isFirstCharge('SALE-RENEWAL', answering(list)), false, 'and a later sale is a renewal');
  });

  test('a first sale that was refunded is still the first charge', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) });

    const list = [transaction('SALE-FIRST', 'REFUNDED', 4), transaction('SALE-RENEWAL', 'COMPLETED', 30)];

    assert.strictEqual(await isFirstCharge('SALE-FIRST', answering(list)), true, 'a refund does not unmake the purchase it reverses');
    assert.strictEqual(await isFirstCharge('SALE-RENEWAL', answering(list)), false, 'so the sale after it stays a renewal');
  });

  test('a PayPal that cannot be reached throws, never answering either way', async () => {
    const unreachable = async () => {
      throw new Error('getaddrinfo ENOTFOUND api-m.paypal.com');
    };

    await assert.rejects(isFirstCharge('SALE-FIRST', unreachable), 'the caller decides what an unanswered question means');
  });
});
