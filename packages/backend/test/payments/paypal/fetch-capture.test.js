/**
 * Test: PayPal fetchResource('capture').
 *
 * A one-time purchase goes through v2 Orders, and its refund
 * (`PAYMENT.CAPTURE.REFUNDED`) resolves to the CAPTURE it reversed. A capture carries
 * our `custom_id` directly, with no `parent_payment` to walk, so the v1 sale branch fits
 * neither the endpoint nor the fold.
 *
 * Only the HTTP call is stubbed: reading a capture back needs live PayPal credentials.
 * The fixture is the shape GET /v2/payments/captures/{id} answers with. What the refund
 * moved is a lookup of its own: [refund-details.test.js](refund-details.test.js).
 */
const PayPal = require('../../../dist/omega/libraries/payment/providers/paypal.js');

const FIXTURE_CAPTURE = require('../../fixtures/paypal/capture-completed.json');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const CAPTURE_ID = FIXTURE_CAPTURE.id;
const CAPTURE_ENDPOINT = `/v2/payments/captures/${CAPTURE_ID}`;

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

describe('PayPal fetchResource() capture retrieval', () => {
  test('retrieves-the-capture', async () => {
    const calls = [];
    const responses = { [CAPTURE_ENDPOINT]: FIXTURE_CAPTURE };

    const resource = await withPayPalRequest(requestReturning(responses, calls), () => {
      return PayPal.fetchResource('capture', CAPTURE_ID, {});
    });

    assert.strictEqual(resource.id, CAPTURE_ID, 'The capture itself is the resource');
    assert.strictEqual(resource.status, 'REFUNDED', 'The live capture status comes through');
    assert.strictEqual(calls.length, 1, 'The capture should be read once: a v2 capture needs no second call');
    assert.strictEqual(calls[0], CAPTURE_ENDPOINT, 'The fetch should GET the v2 captures endpoint');
  });

  test('the-capture-carries-its-identifiers-directly', async () => {
    // The whole reason the v1 sale branch does not fit: a v2 capture holds
    // our custom_id itself, so nothing has to be folded onto it.
    const responses = { [CAPTURE_ENDPOINT]: FIXTURE_CAPTURE };

    const resource = await withPayPalRequest(requestReturning(responses, []), () => {
      return PayPal.fetchResource('capture', CAPTURE_ID, {});
    });

    assert.strictEqual(PayPal.getUid(resource), 'test-user-123', 'The uid reads straight off the capture');
    assert.strictEqual(PayPal.getOrderId(resource), 'ord-test-456', 'The orderId reads straight off the capture');
    assert.strictEqual(PayPal.toUnifiedOneTime(resource, {}).product.id, 'credits-100', 'The productId reads straight off the capture');
  });

  test('a-failed-fetch-throws-rather-than-answering-with-the-payload', async () => {
    // The capture the pipeline acts on is the one PayPal answered with. A fetch
    // that fails has no answer to give.
    let threw = null;

    try {
      await withPayPalRequest(
        async () => {
          throw new Error('PayPal API unreachable');
        },
        () => PayPal.fetchResource('capture', CAPTURE_ID, {}),
      );
    } catch (e) {
      threw = e;
    }

    assert.ok(threw, 'A failed fetch must throw');
    assert.strictEqual(threw.notFound, false, 'An unreachable PayPal is transient, not a capture that does not exist');
    assert.match(threw.message, /could not be reached/, 'The failure says the lookup never got an answer');
  });
});
