/**
 * Test: provider fetchResource() failure classification
 *
 * No library falls back to the payload the WEBHOOK carried: a lookup that fails
 * throws, and the throw carries the one thing the pipeline branches on, whether
 * the provider said the resource DOES NOT EXIST (refuse and acknowledge) or simply
 * could not be reached (defer for retry).
 *
 * Each provider's real fetchResource() runs here. The transport is the only thing
 * stubbed (an HTTP client, an SDK): reading a resource back needs live credentials;
 * everything inward, including the classification, runs for real.
 */
const Stripe = require('../../dist/omega/libraries/payment/providers/stripe.js');
const PayPal = require('../../dist/omega/libraries/payment/providers/paypal.js');
const Chargebee = require('../../dist/omega/libraries/payment/providers/chargebee.js');
const Coinbase = require('../../dist/omega/libraries/payment/providers/coinbase.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { withStripe, withPayPalRequest, withChargebeeRequest, withCoinbaseRequest, requestReturning, stripeError } = require('../lib/_webhook-harness.js');

const RESOURCE_ID = '_test-res-lookup';

/** A transport that never gets an answer back */
async function unreachable() {
  throw new Error('fetch failed');
}

/** The error a call is expected to throw, or a failure saying it did not throw */
async function throwsFrom(fn) {
  try {
    await fn();
  } catch (e) {
    return e;
  }

  assert.fail('A failed lookup must throw: there is nothing to fall back to');
}

describe('Provider fetchResource() failure classification', () => {
  test('chargebee-classifies-a-404-as-not-found', async () => {
    const error = await throwsFrom(() => withChargebeeRequest(requestReturning({}, [], { provider: 'chargebee' }),
      () => Chargebee.fetchResource('subscription', RESOURCE_ID, {})));

    assert.strictEqual(error.notFound, true, 'Chargebee answering 404 means the resource is gone');
    assert.strictEqual(error.provider, 'chargebee', 'the failure names the provider that was asked');
    assert.strictEqual(error.resourceId, RESOURCE_ID, 'and the resource it was asked about');
    assert.match(error.message, /chargebee does not have subscription/, 'the message says the provider does not have it');
  });

  test('chargebee-classifies-an-unreachable-api-as-transient', async () => {
    const error = await throwsFrom(() => withChargebeeRequest(unreachable, () => Chargebee.fetchResource('subscription', RESOURCE_ID, {})));

    assert.strictEqual(error.notFound, false, 'an unreachable API is not a provider saying the resource is gone');
    assert.match(error.message, /could not be reached/, 'the message says the lookup never got an answer');
  });

  test('coinbase-classifies-a-404-as-not-found', async () => {
    // Coinbase Commerce carries the status on the error the way Chargebee
    // does, so the ONE classifier answers for it with no new rule
    const error = await throwsFrom(() => withCoinbaseRequest(requestReturning({}, [], { provider: 'coinbase' }),
      () => Coinbase.fetchResource('charge', RESOURCE_ID, {})));

    assert.strictEqual(error.notFound, true, 'Coinbase answering 404 means the charge is gone');
    assert.strictEqual(error.provider, 'coinbase', 'the failure names the provider that was asked');
    assert.strictEqual(error.resourceId, RESOURCE_ID, 'and the resource it was asked about');
    assert.match(error.message, /coinbase does not have charge/, 'the message says the provider does not have it');
  });

  test('coinbase-classifies-an-unreachable-api-as-transient', async () => {
    const error = await throwsFrom(() => withCoinbaseRequest(unreachable, () => Coinbase.fetchResource('charge', RESOURCE_ID, {})));

    assert.strictEqual(error.notFound, false, 'an unreachable API is not a provider saying the charge is gone');
    assert.match(error.message, /could not be reached/, 'the message says the lookup never got an answer');
  });

  test('paypal-classifies-a-404-as-not-found', async () => {
    // PayPal carries the status in the message only, the shape its client throws
    const error = await throwsFrom(() => withPayPalRequest(requestReturning({}, []), () => PayPal.fetchResource('subscription', RESOURCE_ID, {})));

    assert.strictEqual(error.notFound, true, 'PayPal answering 404 means the resource is gone');
    assert.strictEqual(error.provider, 'paypal', 'the failure names the provider that was asked');
  });

  test('paypal-says-that-an-order-without-an-answer-counts-as-not-captured', async () => {
    // An order fetch IS the capture, so the caller has to be told where the money stands
    const unavailable = async () => {
      throw new Error('PayPal API 503: Service unavailable');
    };

    const error = await throwsFrom(() => withPayPalRequest(unavailable, () => PayPal.fetchResource('order', RESOURCE_ID, {})));

    assert.strictEqual(error.notFound, false, 'a 503 is transient');
    assert.match(error.message, /NOT captured/, 'the consequence of the failed capture rides on the failure');
  });

  test('paypal-answers-a-capture-with-the-whole-order', async () => {
    // Without being asked for it, PayPal leaves the buyer's `custom_id` out of its answer
    const custom_id = 'uid:u1,orderId:1111-2222-3333,productId:credits';
    const request = async (endpoint, { headers } = {}) => ({
      id: RESOURCE_ID, status: 'COMPLETED', purchase_units: [headers?.Prefer === 'return=representation' ? { custom_id } : {}],
    });

    const order = await withPayPalRequest(request, () => PayPal.fetchResource('order', RESOURCE_ID, {}));

    assert.strictEqual(PayPal.getUid(order), 'u1');
  });

  /** What becomes of an order whose capture PayPal refuses, while it stands there as `status` */
  const refusedCapture = (status) => {
    const order = `/v2/checkout/orders/${RESOURCE_ID}`;

    return withPayPalRequest(requestReturning({
      [`${order}/capture`]: () => { throw new Error('PayPal API 422: The requested action could not be performed.'); },
      [order]: { id: RESOURCE_ID, status },
    }, []), () => PayPal.fetchResource('order', RESOURCE_ID, {}));
  };

  test('paypal-finds-the-order-that-an-earlier-try-captured', async () => {
    // The answer of the first try was lost, and PayPal takes no second capture
    assert.deepStrictEqual(await refusedCapture('COMPLETED'), { id: RESOURCE_ID, status: 'COMPLETED' });
  });

  test('paypal-says-why-an-order-that-is-not-captured-was-refused', async () => {
    const error = await throwsFrom(() => refusedCapture('APPROVED'));

    assert.strictEqual(error.notFound, false, 'the order is there');
    assert.match(error.cause.message, /PayPal API 422/, 'the refusal of the capture itself rides along');
  });

  test('stripe-classifies-a-missing-resource-as-not-found', async () => {
    const missing = stripeError('missing', `No such subscription: '${RESOURCE_ID}'`);

    const sdk = {
      subscriptions: {
        retrieve: async () => {
          throw missing;
        },
      },
    };

    const error = await throwsFrom(() => withStripe(sdk, () => Stripe.fetchResource('subscription', RESOURCE_ID, {})));

    assert.strictEqual(error.notFound, true, 'Stripe resource_missing means the resource is gone');
    assert.strictEqual(error.cause, missing, 'the provider\'s own error rides along for the logs');
  });

  test('stripe-classifies-an-outage-as-transient', async () => {
    const sdk = {
      subscriptions: {
        retrieve: async () => {
          throw stripeError('unreachable', 'An error occurred with our connection to Stripe.');
        },
      },
    };

    const error = await throwsFrom(() => withStripe(sdk, () => Stripe.fetchResource('subscription', RESOURCE_ID, {})));

    assert.strictEqual(error.notFound, false, 'an outage is not a provider saying the resource is gone');
  });

  test('a-refund-miss-names-the-call-that-missed', async () => {
    // The failure names its own call site, so a refund lookup thrown from
    // getRefundDetails() points the log reader at the function that ran.
    const error = await throwsFrom(() => withPayPalRequest(requestReturning({}, []), () => PayPal.getRefundDetails({ id: 'SALE-1' }, { refundId: RESOURCE_ID, eventType: 'PAYMENT.SALE.REFUNDED' })));

    assert.match(error.message, /getRefundDetails\(refund\//, 'the refund lookup names getRefundDetails, not fetchResource');
    assert.strictEqual(error.notFound, true, 'and still classifies: a 404 refund is gone');
  });

  test('an-unknown-resource-type-is-never-read-as-not-found', async () => {
    // A resource type the library does not know is a fault on THIS side. It must
    // not masquerade as the provider affirmatively answering "no such resource",
    // which would acknowledge the event and drop it forever.
    const error = await throwsFrom(() => Chargebee.fetchResource('unknown-type', RESOURCE_ID, {}));

    assert.strictEqual(error.notFound, false, 'nothing was asked, so nothing was answered');
    assert.match(error.message, /Unknown resource type/, 'the original error still surfaces');
  });
});
