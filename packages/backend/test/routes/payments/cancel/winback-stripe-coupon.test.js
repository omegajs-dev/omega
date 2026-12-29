/**
 * Test: what the Stripe winback provider asks Stripe to do with the save offer.
 *
 * The coupon id derived from the offer, and the update whose `discounts` array
 * REPLACES whatever the subscription already had, are invisible in the route's
 * answer, so nothing else can catch them going wrong.
 *
 * The provider SDK seam is the ONE thing stubbed, because attaching a coupon
 * needs a live Stripe subscription. Same technique as
 * routes/payments/checkout/discount-coupons.test.js.
 */
const { withStripe, stripeError } = require('../../../lib/_webhook-harness.js');
const stripeWinback = require('../../../../dist/omega/routes/payments/winback/providers/stripe.js');
const winback = require('../../../../dist/omega/libraries/payment/winback.js');
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');
const { ownOmega, ownContext } = require('../../../lib/_own-omega.js');

const UID = '_test-winback-coupon-uid';
const RESOURCE_ID = 'sub_test_winback_coupon';

/**
 * A stand-in SDK that records the coupon it was asked for and the subscription
 * update it was asked to make. The lookup misses the way the real SDK misses —
 * a `resource_missing` throw — which is what the coupon builder reads.
 */
function sdkCapturing(captured) {
  return {
    coupons: {
      retrieve: async (id) => {
        captured.retrieved = id;

        throw stripeError('missing', `No such coupon: '${id}'`);
      },
      create: async (params, options) => {
        captured.created = params;
        captured.createOptions = options;
        return params;
      },
    },
    subscriptions: {
      update: async (id, params) => {
        captured.updated = { id: id, params: params };
        return { id: id };
      },
    },
  };
}

/** Give the save offer `discount` through the real provider, and what Stripe was asked for */
async function applyOffer(omega, discount) {
  const captured = {};

  await withStripe(sdkCapturing(captured), () => stripeWinback.applyOffer({
    resourceId: RESOURCE_ID,
    uid: UID,
    subscription: { product: { id: 'premium' }, payment: { provider: 'stripe', resourceId: RESOURCE_ID } },
    discount: discount,
    // On the case's instance: the coupon builder reads the brand's currency off its config
    ctx: ownContext(omega).ctx,
  }));

  return captured;
}

describe('Payment winback: what Stripe is asked to do with the save offer', () => {
  test('stripe-attaches-the-default-offers-coupon-to-the-live-subscription', async () => {
    const { omega } = await emulator();
    // The framework default (50% off the next cycle) is the offer a brand
    // that configures nothing makes, and its coupon id is derived from it,
    // never invented here.
    const discount = winback.toDiscount(winback.resolveOffer());
    const captured = await applyOffer(omega, discount);

    assert.strictEqual(captured.retrieved, 'BEM_WINBACK50_50OFF_ONCE', 'The offer resolves to the checkout plumbing\'s deterministic coupon id');
    assert.strictEqual(captured.created.percent_off, 50, 'A percent offer builds a percent_off coupon');
    assert.strictEqual(captured.created.duration, 'once', 'and a `once` offer discounts exactly the next cycle');

    assert.ok(captured.updated, 'It should have updated the subscription');
    assert.strictEqual(captured.updated.id, RESOURCE_ID, 'the LIVE subscription named by the route');
    assert.deepStrictEqual(captured.updated.params, { discounts: [{ coupon: 'BEM_WINBACK50_50OFF_ONCE' }] }, 'attaching the coupon it just resolved and NOTHING else: the plan, the cadence and the renewal date are untouched');
  });

  test('stripe-a-flat-offers-coupon-names-its-amount-and-its-currency', async () => {
    const omega = ownOmega({ config: { payment: { currency: 'EUR', products: [], winback: { enabled: true, unitAmount: 1000, duration: 'forever' } } } });
    const { created, updated } = await applyOffer(omega, winback.toDiscount(winback.resolveOffer(omega.config)));

    assert.strictEqual(created.id, 'BEM_WINBACK10OFF_1000EUROFF_FOREVER');
    assert.strictEqual(created.amount_off, 1000);
    assert.strictEqual(created.currency, 'eur');
    assert.deepStrictEqual(updated.params, { discounts: [{ coupon: 'BEM_WINBACK10OFF_1000EUROFF_FOREVER' }] });
  });
});
