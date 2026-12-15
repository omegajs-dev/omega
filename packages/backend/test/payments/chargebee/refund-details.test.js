/**
 * Test: Chargebee getRefundDetails().
 *
 * A refund's amount is never read out of the webhook envelope: whoever posts it
 * writes it. The resource in hand is no help either: a Chargebee refund lives on the
 * CREDIT NOTE, and the subscription or invoice carries none of its fields.
 *
 * So the credit note is read back by its id, or the transaction when there is none.
 * Only the id comes from the event, the trust level every lookup here starts from,
 * and the record that answers has to link back to the resource the event named.
 * Only the HTTP call is stubbed: it needs live Chargebee credentials.
 */
const Chargebee = require('../../../dist/omega/libraries/payment/providers/chargebee.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');

const CREDIT_NOTE_ID = 'cn_test_refund_details';
const ENDPOINT = `/credit_notes/${CREDIT_NOTE_ID}`;

// The record a gateway refund issued without a credit note leaves behind
const TRANSACTION_ID = 'txn_test_refund_details';
const TRANSACTION_ENDPOINT = `/transactions/${TRANSACTION_ID}`;

// The subscription the event resolved to — it knows nothing about the refund
const SUBSCRIPTION_RESOURCE = { id: 'sub_test_refund', status: 'active' };

/** Run fn with the library's HTTP call replaced by a stand-in, restored afterwards */
async function withChargebeeRequest(request, fn) {
  const realRequest = Chargebee.request;

  Chargebee.request = request;

  try {
    return await fn();
  } finally {
    Chargebee.request = realRequest;
  }
}

/** A stand-in that records every endpoint asked for and answers from `responses` */
function requestReturning(responses, calls) {
  return async (endpoint) => {
    calls.push(endpoint);

    const response = responses[endpoint];

    if (!response) {
      const error = new Error(`Chargebee API 404: no stand-in response for ${endpoint}`);
      error.statusCode = 404;
      throw error;
    }

    return JSON.parse(JSON.stringify(response));
  };
}

/** The envelope a payment_refunded event arrives in, claiming an inflated total */
function envelope({ total = 99999, transaction = null } = {}) {
  return {
    id: 'cb-evt-refund',
    event_type: 'payment_refunded',
    content: {
      subscription: SUBSCRIPTION_RESOURCE,
      credit_note: { id: CREDIT_NOTE_ID, total: total, currency_code: 'USD', reason_code: 'fraudulent' },
      ...(transaction ? { transaction: transaction } : {}),
    },
  };
}

describe('Chargebee getRefundDetails() reads the credit note Chargebee answered for', () => {
  test('reads-the-credit-note-back-by-its-id', async () => {
    const calls = [];
    const responses = {
      [ENDPOINT]: { credit_note: { id: CREDIT_NOTE_ID, total: 999, currency_code: 'usd', reason_code: 'product_unsatisfactory' } },
    };

    const details = await withChargebeeRequest(requestReturning(responses, calls), () => {
      return Chargebee.getRefundDetails(SUBSCRIPTION_RESOURCE, { raw: envelope({}) });
    });

    assert.strictEqual(calls.length, 1, 'The credit note is read once');
    assert.strictEqual(calls[0], ENDPOINT, 'By the id the payload names: an identifier, nothing more');
    assert.strictEqual(details.amount, '9.99', 'The amount is Chargebee\'s record of the credit note');
    assert.strictEqual(details.currency, 'USD', 'The currency comes off the same record');
    assert.strictEqual(details.reason, 'product_unsatisfactory', 'And so does the reason');
  });

  test('reads-the-transaction-back-when-there-is-no-credit-note', async () => {
    // A gateway refund issued without a credit note has a trusted record too.
    // Its id is the lookup KEY, exactly like the credit note's: the envelope's
    // own transaction amount is still never read.
    const calls = [];
    const raw = envelope({ transaction: { id: TRANSACTION_ID, amount: 99999, currency_code: 'USD' } });
    const responses = {
      [TRANSACTION_ENDPOINT]: { transaction: { id: TRANSACTION_ID, type: 'refund', amount: 999, currency_code: 'usd', subscription_id: SUBSCRIPTION_RESOURCE.id } },
    };

    delete raw.content.credit_note;

    const details = await withChargebeeRequest(requestReturning(responses, calls), () => {
      return Chargebee.getRefundDetails(SUBSCRIPTION_RESOURCE, { raw: raw, resourceType: 'subscription' });
    });

    assert.strictEqual(calls[0], TRANSACTION_ENDPOINT, 'The transaction is read back by the id the payload names');
    assert.strictEqual(details.amount, '9.99', 'The amount is Chargebee\'s record of the transaction');
    assert.notStrictEqual(details.amount, '999.99', 'Never the number the envelope carried');
    assert.strictEqual(details.currency, 'USD', 'The currency comes off the same record');
  });

  test('a-transaction-that-settled-another-subscription-is-refused', async () => {
    // The fallback's id is the caller's, so it is linked back like every other
    // refund lookup.
    const raw = envelope({ transaction: { id: TRANSACTION_ID, amount: 99999, currency_code: 'USD' } });
    const responses = {
      [TRANSACTION_ENDPOINT]: { transaction: { id: TRANSACTION_ID, type: 'refund', amount: 999, currency_code: 'usd', subscription_id: 'cb_sub_someone_else' } },
    };

    delete raw.content.credit_note;

    let threw = null;

    try {
      await withChargebeeRequest(requestReturning(responses, []), () => {
        return Chargebee.getRefundDetails(SUBSCRIPTION_RESOURCE, { raw: raw, resourceType: 'subscription' });
      });
    } catch (e) {
      threw = e;
    }

    assert.ok(threw, 'A record about another order must not answer for this one');
    assert.strictEqual(threw.refundNotLinked, true, 'It is a linkage refusal, not a lookup failure');
    assert.strictEqual(threw.linkedTo, 'cb_sub_someone_else', 'And it names what the transaction really settled');
  });

  test('an-event-naming-neither-record-reports-no-amount', async () => {
    const { ctx, calls: written } = ownContext(ownOmega());
    const calls = [];
    const raw = envelope({});

    delete raw.content.credit_note;

    const details = await withChargebeeRequest(requestReturning({}, calls), () => {
      return Chargebee.getRefundDetails(SUBSCRIPTION_RESOURCE, { raw: raw, ctx });
    });

    assert.strictEqual(calls.length, 0, 'There is nothing to ask Chargebee about');
    assert.strictEqual(details.amount, null, 'The refund is recorded with no amount rather than with the payload\'s');
    assert.deepStrictEqual(written.map(({ level }) => level), ['warn'], 'And the gap is said out loud');
  });

  test('a-failed-credit-note-lookup-throws-rather-than-answering-with-the-payload', async () => {
    // An amount that cannot be verified is not written at all.
    let threw = null;

    try {
      await withChargebeeRequest(requestReturning({}, []), () => {
        return Chargebee.getRefundDetails(SUBSCRIPTION_RESOURCE, { raw: envelope({}) });
      });
    } catch (e) {
      threw = e;
    }

    assert.ok(threw, 'A failed lookup must throw');
    assert.strictEqual(threw.notFound, true, 'A credit note Chargebee does not have is a terminal miss, classified by the same seam');
    assert.strictEqual(threw.resourceType, 'credit_note', 'The failure names the lookup that missed');
    assert.strictEqual(threw.resourceId, CREDIT_NOTE_ID, 'And the id it missed on');
  });
});
