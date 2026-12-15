/**
 * Test: PayPal fetchResource('sale').
 *
 * A PayPal one-time refund (`PAYMENT.SALE.REFUNDED` with no billing agreement)
 * resolves to the SALE it reversed.
 *
 * Only the HTTP call is stubbed: reading a sale back needs live PayPal credentials. The
 * fixture is the v1 `Sale` GET /v1/payments/sale/{id} answers with. It spells its status
 * `state` and never carries a custom_id, so the identifiers are folded in from the
 * parent payment.
 */
const PayPal = require('../../../dist/omega/libraries/payment/providers/paypal.js');

const FIXTURE_SALE_REFUNDED = require('../../fixtures/paypal/sale-refunded.json');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const SALE_ID = FIXTURE_SALE_REFUNDED.id;
const PARENT_PAYMENT_ID = FIXTURE_SALE_REFUNDED.parent_payment;
const CUSTOM_ID = 'uid:test-user-123,orderId:ord-test-456,productId:credits-100';

/** Run fn with the library's HTTP call replaced by a stand-in, restored afterwards */
async function withPayPalRequest(request, fn) {
  const realRequest = PayPal.request;

  PayPal.request = request;

  try {
    return await fn();
  } finally {
    PayPal.request = realRequest;
  }
}

/** A stand-in that records every endpoint asked for and answers from `responses` */
function requestReturning(responses, calls) {
  return async (endpoint) => {
    calls.push(endpoint);

    const response = responses[endpoint];

    if (!response) {
      throw new Error(`PayPal API 404: no stand-in response for ${endpoint}`);
    }

    return typeof response === 'function' ? response() : JSON.parse(JSON.stringify(response));
  };
}

/** The v1 payment behind a sale — its transaction is where custom_id lives */
function parentPayment(custom) {
  return {
    id: PARENT_PAYMENT_ID,
    intent: 'sale',
    state: 'approved',
    transactions: [
      {
        amount: { total: '9.99', currency: 'USD' },
        custom: custom,
        related_resources: [{ sale: { id: SALE_ID } }],
      },
    ],
  };
}

describe('PayPal fetchResource() sale retrieval', () => {
  test('retrieves-the-sale', async () => {
    const calls = [];
    const responses = {
      [`/v1/payments/sale/${SALE_ID}`]: { ...FIXTURE_SALE_REFUNDED, custom_id: CUSTOM_ID },
    };

    const resource = await withPayPalRequest(requestReturning(responses, calls), () => {
      return PayPal.fetchResource('sale', SALE_ID, {});
    });

    assert.strictEqual(resource.id, SALE_ID, 'The sale itself is the resource');
    assert.strictEqual(resource.state, 'refunded', 'The live sale state comes through');
    assert.strictEqual(calls.length, 1, 'The sale should be fetched once');
    assert.strictEqual(calls[0], `/v1/payments/sale/${SALE_ID}`, 'The fetch should name the sale');
  });

  test('folds-the-parent-payment-custom-id-onto-the-sale', async () => {
    // The fixture is a real v1 sale: it carries no custom_id at all, so the
    // payment behind it is the only place uid/orderId/productId live
    const calls = [];
    const responses = {
      [`/v1/payments/sale/${SALE_ID}`]: FIXTURE_SALE_REFUNDED,
      [`/v1/payments/payment/${PARENT_PAYMENT_ID}`]: parentPayment(CUSTOM_ID),
    };

    const resource = await withPayPalRequest(requestReturning(responses, calls), () => {
      return PayPal.fetchResource('sale', SALE_ID, {});
    });

    assert.strictEqual(calls[1], `/v1/payments/payment/${PARENT_PAYMENT_ID}`, 'The parent payment should be fetched for the identifiers');
    assert.strictEqual(PayPal.getUid(resource), 'test-user-123', 'The uid should resolve from the parent payment');
    assert.strictEqual(PayPal.getOrderId(resource), 'ord-test-456', 'The orderId should resolve from the parent payment');
    assert.strictEqual(PayPal.toUnifiedOneTime(resource, {}).product.id, 'credits-100', 'The productId should resolve from the parent payment');
  });

  test('the-sale-own-custom-id-wins', async () => {
    const calls = [];
    const responses = {
      [`/v1/payments/sale/${SALE_ID}`]: { ...FIXTURE_SALE_REFUNDED, custom_id: CUSTOM_ID },
      [`/v1/payments/payment/${PARENT_PAYMENT_ID}`]: parentPayment('uid:stale-user,orderId:ord-stale'),
    };

    const resource = await withPayPalRequest(requestReturning(responses, calls), () => {
      return PayPal.fetchResource('sale', SALE_ID, {});
    });

    assert.strictEqual(PayPal.getUid(resource), 'test-user-123', 'The sale is the newer record of the two');
    assert.strictEqual(calls.length, 1, 'A sale that names its own custom_id needs no second call');
  });

  test('an-unreadable-parent-payment-still-returns-the-live-sale', async () => {
    // The identifiers are best-effort: losing them must not throw away the
    // fresh sale and demote the whole event to the stale payload
    const calls = [];
    const responses = {
      [`/v1/payments/sale/${SALE_ID}`]: FIXTURE_SALE_REFUNDED,
    };

    const resource = await withPayPalRequest(requestReturning(responses, calls), () => {
      return PayPal.fetchResource('sale', SALE_ID, {});
    });

    assert.strictEqual(resource.id, SALE_ID, 'The live sale still comes through');
    assert.strictEqual(PayPal.getUid(resource), null, 'No identifiers were folded, so the pipeline resolves them elsewhere');
    assert.strictEqual(calls.length, 2, 'The parent payment was attempted');
  });

  test('a-failed-fetch-throws-rather-than-answering-with-the-payload', async () => {
    // The sale the pipeline acts on is the one PayPal answered with. A fetch
    // that fails has no answer to give.
    let threw = null;

    try {
      await withPayPalRequest(
        async () => {
          throw new Error('PayPal API unreachable');
        },
        () => PayPal.fetchResource('sale', SALE_ID, {}),
      );
    } catch (e) {
      threw = e;
    }

    assert.ok(threw, 'A failed fetch must throw');
    assert.strictEqual(threw.notFound, false, 'An unreachable PayPal is transient, not a sale that does not exist');
    assert.match(threw.message, /could not be reached/, 'The failure says the lookup never got an answer');
  });
});
