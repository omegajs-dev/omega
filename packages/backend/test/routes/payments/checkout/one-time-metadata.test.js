/**
 * Test: POST /payments/intent, what a one-time checkout stamps on the charge.
 *
 * The charge Stripe creates behind a Checkout Session inherits only
 * `payment_intent_data.metadata`, never the session's OWN metadata. The productId has to
 * be in both, or a refund arrives as a charge that cannot say what was bought.
 *
 * Only the SDK is stubbed: creating a session needs a live Stripe account.
 */
const StripeLib = require('../../../../dist/omega/libraries/payment/providers/stripe.js');
const stripeIntent = require('../../../../dist/omega/routes/payments/intent/providers/stripe.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownOmega, ownContext } = require('../../../lib/_own-omega.js');

const UID = '_test-intent-metadata-uid';
const ORDER_ID = '1212-3434-5656';

const ONE_TIME_PRODUCT = {
  id: 'credits-100',
  name: '100 Credits',
  type: 'one-time',
  prices: { once: 9.99 },
  stripe: { productId: 'prod_test_credits' },
};

/** Run fn with the library's SDK replaced by a stand-in, restored afterwards */
async function withStripeSdk(sdk, fn) {
  const realInit = StripeLib.init;

  StripeLib.init = () => sdk;

  try {
    return await fn();
  } finally {
    StripeLib.init = realInit;
  }
}

/** A stand-in SDK that answers the lookups and records the session it was asked to create */
function sdkCapturing(captured) {
  return {
    prices: {
      list: () => [{ id: 'price_test_once', unit_amount: 999, recurring: null, product: 'prod_test_credits' }],
    },
    customers: {
      search: async () => ({ data: [{ id: 'cus_test_intent_metadata' }] }),
    },
    checkout: {
      sessions: {
        create: async (params) => {
          captured.params = params;
          return { id: 'cs_test_intent_metadata', url: 'https://checkout.example/cs_test_intent_metadata' };
        },
      },
    },
  };
}

async function createOneTimeIntent() {
  const captured = {};

  await withStripeSdk(sdkCapturing(captured), () => stripeIntent.createIntent({
    uid: UID,
    orderId: ORDER_ID,
    product: ONE_TIME_PRODUCT,
    productId: ONE_TIME_PRODUCT.id,
    frequency: null,
    trial: false,
    discount: null,
    confirmationUrl: 'https://example.com/success',
    cancelUrl: 'https://example.com/cancel',
    ctx: ownContext(ownOmega(), {}, { user: { auth: { uid: UID, email: `${UID}@example.com` } } }).ctx,
  }));

  return captured.params;
}

describe('Payment intent: one-time charge metadata', () => {
  test('stamps-the-product-on-the-payment-intent', async () => {
    const params = await createOneTimeIntent();

    assert.strictEqual(params.mode, 'payment', 'A one-time product checks out in payment mode');
    assert.strictEqual(params.payment_intent_data.metadata.productId, ONE_TIME_PRODUCT.id, 'The charge must be able to say what was bought');
    assert.strictEqual(params.payment_intent_data.metadata.uid, UID, 'The uid stays on the charge');
    assert.strictEqual(params.payment_intent_data.metadata.orderId, ORDER_ID, 'The orderId stays on the charge');
  });

  test('the-session-metadata-is-unchanged', async () => {
    const params = await createOneTimeIntent();

    assert.strictEqual(params.metadata.productId, ONE_TIME_PRODUCT.id, 'The session still carries the product');
    assert.strictEqual(params.metadata.uid, UID, 'The session still carries the uid');
    assert.strictEqual(params.metadata.orderId, ORDER_ID, 'The session still carries the orderId');
  });
});
