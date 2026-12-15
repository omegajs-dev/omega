/**
 * Test: Stripe fetchResource('charge').
 *
 * The refund of a one-time purchase carries the CHARGE that moved the money back
 * and nothing else, so the pipeline asks the library for a charge.
 *
 * Only the SDK is stubbed: retrieving a charge needs a live Stripe account. The branch,
 * the expand, and the metadata a charge inherits from its PaymentIntent run for real.
 */
const Stripe = require('../../../dist/omega/libraries/payment/providers/stripe.js');
const { stripeAccount, withStripe } = require('../../lib/_webhook-harness.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const CHARGE_ID = 'ch_test_fetch_charge';

/** A stand-in SDK that records the retrieve call and answers with `charge` */
function sdkReturning(charge, calls) {
  return {
    charges: {
      retrieve: async (id, params) => {
        calls.push({ id, params });
        return charge;
      },
    },
  };
}

describe('Stripe fetchResource() charge retrieval', () => {
  test('retrieves-the-charge', async () => {
    const calls = [];
    const charge = {
      id: CHARGE_ID,
      object: 'charge',
      amount_refunded: 999,
      metadata: { uid: '_test-charge-uid', orderId: '1111-2222-3333', productId: 'credits-100' },
    };

    const resource = await withStripe(sdkReturning(charge, calls), () => {
      return Stripe.fetchResource('charge', CHARGE_ID, {});
    });

    assert.strictEqual(resource.id, CHARGE_ID, 'The charge itself is the resource');
    assert.strictEqual(resource.metadata.orderId, '1111-2222-3333', 'The charge metadata comes through');
    assert.strictEqual(calls.length, 1, 'The charge should be retrieved once');
    assert.strictEqual(calls[0].id, CHARGE_ID, 'The retrieve should name the charge');
    assert.ok(calls[0].params?.expand?.includes('payment_intent'), 'The PaymentIntent behind the charge should be expanded');
  });

  test('takes-metadata-from-the-payment-intent-when-the-charge-has-none', async () => {
    // Stripe copies payment_intent_data.metadata onto the charge, but a charge
    // created any other way (an API charge, an older integration) carries none,
    // so the expanded intent is then the only place uid/orderId/productId live
    const charge = {
      id: CHARGE_ID,
      object: 'charge',
      metadata: {},
      payment_intent: {
        id: 'pi_test_fetch_charge',
        metadata: { uid: '_test-intent-uid', orderId: '4444-5555-6666', productId: 'credits-100' },
      },
    };

    const resource = await withStripe(sdkReturning(charge, []), () => {
      return Stripe.fetchResource('charge', CHARGE_ID, {});
    });

    assert.strictEqual(Stripe.getUid(resource), '_test-intent-uid', 'The uid should resolve from the PaymentIntent');
    assert.strictEqual(Stripe.getOrderId(resource), '4444-5555-6666', 'The orderId should resolve from the PaymentIntent');
    assert.strictEqual(resource.metadata.productId, 'credits-100', 'The productId should resolve from the PaymentIntent');
  });

  test('the-charge-own-metadata-wins', async () => {
    const charge = {
      id: CHARGE_ID,
      object: 'charge',
      metadata: { uid: '_test-charge-uid' },
      payment_intent: { id: 'pi_test_fetch_charge', metadata: { uid: '_test-intent-uid', orderId: '7777-8888-9999' } },
    };

    const resource = await withStripe(sdkReturning(charge, []), () => {
      return Stripe.fetchResource('charge', CHARGE_ID, {});
    });

    assert.strictEqual(Stripe.getUid(resource), '_test-charge-uid', 'The charge is the newer record of the two');
    assert.strictEqual(Stripe.getOrderId(resource), '7777-8888-9999', 'What only the intent carries still comes through');
  });

  test('the-charge-comes-back-with-its-refunds', async () => {
    // Stripe lists a charge's refunds only when asked to, so a refund's reason
    // is there only on a charge fetched that way
    const stripe = stripeAccount({
      charges: [{ id: CHARGE_ID, amount_refunded: 999, currency: 'usd', payment_intent: null, metadata: {}, refunds: [{ id: 're_test_fetch_charge', amount: 999, currency: 'usd', reason: 'requested_by_customer' }] }],
    });

    const resource = await withStripe(stripe, () => Stripe.fetchResource('charge', CHARGE_ID, {}));

    assert.strictEqual(Stripe.toRefundDetails(resource).reason, 'requested_by_customer', 'The refund\'s reason is on the fetched charge');
  });

  test('a-failed-retrieve-throws-rather-than-answering-with-the-payload', async () => {
    // The charge the pipeline acts on is the one Stripe answered with. A
    // retrieve that fails has no answer to give.
    const sdk = {
      charges: {
        retrieve: async () => {
          throw new Error('Stripe API unreachable');
        },
      },
    };

    let threw = null;

    try {
      await withStripe(sdk, () => Stripe.fetchResource('charge', CHARGE_ID, {}));
    } catch (e) {
      threw = e;
    }

    assert.ok(threw, 'A failed retrieve must throw');
    assert.strictEqual(threw.notFound, false, 'An unreachable Stripe is transient, not a charge that does not exist');
    assert.match(threw.message, /could not be reached/, 'The failure says the lookup never got an answer');
  });
});
