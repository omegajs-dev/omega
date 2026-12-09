/**
 * Test: the daily PayPal pending-cancellation expiry cron
 *
 * PayPal cancels immediately on its side and fires no webhook at period end, so this
 * cron is the ONLY thing that ends a PayPal subscriber's paid term. It used to write
 * the user doc alone — the `payments-orders` record stayed active forever, and that
 * record's `unified` mirror is what the transition handlers and the UI read ([#221]).
 *
 * It also merged a whole subscription map read from a batch snapshot, so a webhook that
 * landed between the read and the write was overwritten with the pre-read state. The
 * cron now takes the same staleness discipline the webhook trigger takes: anything
 * stamped after this run's read wins, and the cron stands down.
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, steps, CASE_DEADLINE, SPAWN_DEADLINE } = require('@omega.js/backend/test');
const HOUR = 60 * 60;
const DAY = 24 * HOUR;

const EXPIRE_UID = '_test-paypal-expire';
const RACE_UID = '_test-paypal-expire-race';

const EXPIRE_ORDER = '_test-order-paypal-expire';
const RACE_ORDER = '_test-order-paypal-expire-race';

describe('PayPal expiry cron: the order flips with the subscription, and a newer webhook wins', () => {
  const state = {};
  const step = steps();

  test('seed-pending-cancellations', step(async (t) => {
    const { firestore, config } = await emulator();
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.type === 'subscription' && p.prices);

    if (!paidProduct) {
      return t.skip('No paid subscription product configured in this brand');
    }

    state.paidProductId = paidProduct.id;

    const nowUNIX = Math.floor(Date.now() / 1000);
    state.expiredUNIX = nowUNIX - DAY;

    // The candidate the cron must expire
    await seed(firestore, {
      uid: EXPIRE_UID,
      orderId: EXPIRE_ORDER,
      productId: paidProduct.id,
      expiresUNIX: state.expiredUNIX,
      orderUpdatedUNIX: nowUNIX - HOUR,
    });

    // The race: the order carries a stamp from AFTER this run's read, which is what
    // a webhook landing between the cron's read and its write looks like
    state.raceUpdatedUNIX = nowUNIX + HOUR;
    await seed(firestore, {
      uid: RACE_UID,
      orderId: RACE_ORDER,
      productId: paidProduct.id,
      expiresUNIX: state.expiredUNIX,
      orderUpdatedUNIX: state.raceUpdatedUNIX,
    });

    const seeded = await firestore.get(`payments-orders/${EXPIRE_ORDER}`);
    assert.strictEqual(seeded.unified.status, 'active', 'The order starts alive alongside the subscription');
  }));

  test('the-order-flips-with-the-subscription', { timeout: CASE_DEADLINE + SPAWN_DEADLINE }, step(async (t) => {
    const { firestore, pubsub } = await emulator();
    await pubsub.trigger('omega_cronDaily');

    await t.waitFor(async () => {
      const doc = await firestore.get(`users/${EXPIRE_UID}`);
      assert.ok(doc?.subscription?.status === 'cancelled');
    }, { timeout: CASE_DEADLINE, interval: 1000 });

    const user = await firestore.get(`users/${EXPIRE_UID}`);
    const order = await firestore.get(`payments-orders/${EXPIRE_ORDER}`);

    assert.strictEqual(user.subscription.status, 'cancelled', 'The paid term ended');
    assert.strictEqual(user.subscription.cancellation.pending, false, 'Nothing is left pending');

    assert.strictEqual(order.unified.status, 'cancelled', 'The order doc flips WITH the subscription: it is what handlers and the UI read');
    assert.strictEqual(order.unified.cancellation.pending, false, 'The order mirror clears the pending flag too');
    assert.ok(order.metadata.updated.timestampUNIX > state.expiredUNIX, 'The order carries a fresh update stamp, so the NEXT webhook can tell it is newer');

    // The write is the cron's delta, not a whole map: everything else on the order
    // survives untouched
    assert.strictEqual(order.unified.product.id, state.paidProductId, 'The order still names its product');
    assert.strictEqual(order.unified.cancellation.date.timestampUNIX, state.expiredUNIX, 'The cancellation date the user requested survives');
    assert.strictEqual(order.owner, EXPIRE_UID, 'The order still belongs to its owner');
  }));

  test('a-newer-webhook-stamp-wins-and-the-cron-stands-down', step(async () => {
    const { firestore } = await emulator();
    const user = await firestore.get(`users/${RACE_UID}`);
    const order = await firestore.get(`payments-orders/${RACE_ORDER}`);

    assert.strictEqual(user.subscription.status, 'active', 'A subscription whose order was written after the read is left alone');
    assert.strictEqual(user.subscription.cancellation.pending, true, 'Its pending flag is untouched');
    assert.strictEqual(order.unified.status, 'active', 'The order the newer write owns is untouched');
    assert.strictEqual(order.metadata.updated.timestampUNIX, state.raceUpdatedUNIX, 'The newer stamp survives: the cron did not overwrite it with its own');
  }));
});

/**
 * Seed a PayPal subscriber whose pending cancellation has run out its paid term,
 * plus the purchase record that mirrors it
 */
async function seed(firestore, { uid, orderId, productId, expiresUNIX, orderUpdatedUNIX }) {
  await firestore.delete(`users/${uid}`);
  await firestore.delete(`payments-orders/${orderId}`);

  await firestore.set(`users/${uid}`, {
    subscription: {
      product: { id: productId, name: productId },
      status: 'active',
      expires: stamp(expiresUNIX),
      trial: { claimed: false, expires: stamp(0) },
      cancellation: { pending: true, date: stamp(expiresUNIX) },
      payment: { provider: 'paypal', orderId: orderId, resourceId: `I-${uid}`, frequency: 'monthly' },
    },
  });

  await firestore.set(`payments-orders/${orderId}`, {
    id: orderId,
    type: 'subscription',
    owner: uid,
    productId: productId,
    provider: 'paypal',
    resourceId: `I-${uid}`,
    unified: {
      product: { id: productId, name: productId },
      status: 'active',
      expires: stamp(expiresUNIX),
      cancellation: { pending: true, date: stamp(expiresUNIX) },
      payment: { provider: 'paypal', orderId: orderId, resourceId: `I-${uid}`, frequency: 'monthly' },
    },
    metadata: {
      created: stamp(orderUpdatedUNIX - 30 * DAY),
      updated: stamp(orderUpdatedUNIX),
    },
  });
}

/**
 * A `$timestamp` pair from a UNIX second
 */
function stamp(unix) {
  return { timestamp: new Date(unix * 1000).toISOString(), timestampUNIX: unix };
}
