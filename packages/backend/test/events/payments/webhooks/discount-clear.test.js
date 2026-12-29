/**
 * Test: a persisted discount belongs to the subscription it was applied to.
 *
 * The webhook's merge write carries no discount key, so an old winback claim would ride
 * into a new subscription, where the billing card reads `source: 'winback'` as already
 * claimed and never offers the save again. The claim stamps the subscription it
 * discounted (`discount.resourceId`), and a webhook for a DIFFERENT one clears it.
 *
 * The real trigger runs on the emulator, over a project of the run's own seeded with an
 * exact prior account state (_webhook-harness.js).
 */
const { runTrigger } = require('../../../lib/_webhook-harness.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-discount-clear-uid';
const ORDER_ID = '5252-5252-5252';
const OLD_RESOURCE_ID = '_test-discount-old-sub';
const NEW_RESOURCE_ID = '_test-discount-new-sub';
const EVENT_ID = '_test-discount-evt';

/** The claimed winback discount, as the apply route persists it */
function claimedDiscount(resourceId) {
  return {
    valid: true,
    code: 'WINBACK50',
    percent: 50,
    unitAmount: 0,
    duration: 'once',
    source: 'winback',
    resourceId: resourceId,
  };
}

/** A subscriber whose account already carries `discount`, on the subscription `resourceId` */
function subscriberSeed(discount, resourceId) {
  return {
    [`users/${UID}`]: {
      auth: { uid: UID, email: `${UID}@example.com` },
      subscription: {
        product: { id: 'premium', name: 'Premium' },
        status: 'active',
        payment: { provider: 'test', orderId: ORDER_ID, resourceId: resourceId },
        ...(discount ? { discount: discount } : {}),
      },
    },
  };
}

/** A subscription event for `resourceId`, over an account seeded with `seed` */
function runEvent({ resourceId, seed }) {
  return runTrigger({
    uid: UID,
    orderId: ORDER_ID,
    resourceId: resourceId,
    eventId: EVENT_ID,
    seed: seed,
  });
}

describe('Webhook pipeline clears a discount the new subscription never claimed', () => {
  test('a resubscribe clears the discount claimed on the subscription that ended', async () => {
    const { store } = await runEvent({
      resourceId: NEW_RESOURCE_ID,
      seed: subscriberSeed(claimedDiscount(OLD_RESOURCE_ID), OLD_RESOURCE_ID),
    });

    const subscription = store.get(`users/${UID}`).subscription;

    assert.strictEqual(subscription.payment.resourceId, NEW_RESOURCE_ID, 'the new subscription is the one on the account');
    assert.strictEqual(subscription.discount.valid, false, 'the old claim is no longer a discount');
    assert.strictEqual(subscription.discount.code, null, 'nothing names a coupon that ended with the old subscription');
    assert.strictEqual(subscription.discount.percent, 0, 'and it is worth nothing');
    assert.strictEqual(subscription.discount.unitAmount, 0, 'in either shape');
    assert.strictEqual(subscription.discount.duration, null);
    assert.strictEqual(subscription.discount.source, null, 'source is the pitch gate: left at winback, this customer is never offered the save again');
    assert.strictEqual(subscription.discount.resourceId, null, 'and the stamp goes with it');
  });

  test('same-subscription traffic PRESERVES the discount riding it', async () => {
    const discount = claimedDiscount(OLD_RESOURCE_ID);
    const { store } = await runEvent({
      resourceId: OLD_RESOURCE_ID,
      seed: subscriberSeed(discount, OLD_RESOURCE_ID),
    });

    assert.deepStrictEqual(store.get(`users/${UID}`).subscription.discount, discount, 'a renewal, a cancellation, any update to the SAME subscription leaves the saving exactly as claimed');
  });

  test('an unstamped legacy discount is kept, and adopted by the subscription it is on', async () => {
    // An unstamped node names no subscription, and nothing proves it belongs to
    // an older one. Keeping it is the safe read: at worst a stale claim stays,
    // and no live discount is ever taken from someone paying a discounted price.
    // Stamping it makes it a normal node the NEXT resubscribe clears.
    const legacy = claimedDiscount(OLD_RESOURCE_ID);
    delete legacy.resourceId;

    const { store } = await runEvent({
      resourceId: OLD_RESOURCE_ID,
      seed: subscriberSeed(legacy, OLD_RESOURCE_ID),
    });

    const discount = store.get(`users/${UID}`).subscription.discount;

    assert.strictEqual(discount.valid, true, 'the discount survives');
    assert.strictEqual(discount.code, 'WINBACK50', 'unchanged');
    assert.strictEqual(discount.source, 'winback', 'source and all');
    assert.strictEqual(discount.resourceId, OLD_RESOURCE_ID, 'and it now names the subscription it is riding');
  });

  test('a subscription-category event riding an invoice resource never clears the claim', async () => {
    // A subscription-CATEGORY event can carry a non-subscription resource (Stripe
    // charge.refunded rides an invoice; PayPal's raw-payload fallback a sale). Its
    // id never matches the stamp, so without the resourceType gate a partial refund
    // would silently clear a saving the customer still gets.
    const discount = claimedDiscount(OLD_RESOURCE_ID);
    const { store } = await runTrigger({
      uid: UID,
      orderId: ORDER_ID,
      resourceId: '_test-discount-invoice-id',
      resourceType: 'invoice',
      eventId: EVENT_ID,
      seed: subscriberSeed(discount, OLD_RESOURCE_ID),
    });

    assert.deepStrictEqual(store.get(`users/${UID}`).subscription.discount, discount, 'only a real subscription resource may judge the stamp');
  });

  test('an account with no discount is left with none', async () => {
    const { store } = await runEvent({
      resourceId: NEW_RESOURCE_ID,
      seed: subscriberSeed(null, OLD_RESOURCE_ID),
    });

    assert.strictEqual(store.get(`users/${UID}`).subscription.discount, undefined, 'the pipeline never writes a discount node onto an account that has none');
  });
});
