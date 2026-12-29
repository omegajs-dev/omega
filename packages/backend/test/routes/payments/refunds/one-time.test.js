/**
 * Test: POST /payments/refund, refunding a ONE-TIME purchase.
 *
 * A one-time purchase never touches the user doc, so the request names its subject: the
 * `payments-orders` doc of the purchase.
 *
 * The handler is called DIRECTLY, so each case gets exactly the order doc it is about.
 * The one valid order carries an unknown provider on purpose: reaching "Unknown
 * provider" proves the request got PAST every guard with nothing external touched.
 */
const { buildUser, callHandler } = require('../../../lib/_route-harness.js');
const { stamp } = require('../../../lib/_webhook-harness.js');

const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../../../dist/omega/routes/payments/refund/post.js'));
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');

const OWNER = '_test-refund-one-time-owner';

function purchaser(omega, uid) {
  return buildUser({
    auth: { uid: uid, email: `${uid}@example.com` },
    roles: {},
    // A one-time buyer is an ordinary Basic user — the whole point of the branch
    subscription: { product: { id: 'basic' }, status: 'active' },
  });
}

// A completed one-time order, the shape the webhook pipeline writes
function oneTimeOrder(orderId, overrides) {
  const nowUNIX = Math.floor(Date.now() / 1000);

  return {
    id: orderId,
    type: 'one-time',
    owner: OWNER,
    productId: 'credits-100',
    provider: 'unknown-provider',
    resourceId: `_test-cs-${orderId}`,
    unified: {
      product: { id: 'credits-100', name: '100 Credits' },
      status: 'completed',
      payment: { provider: 'unknown-provider', orderId: orderId, resourceId: `_test-cs-${orderId}`, unitAmount: 999, currency: 'USD' },
    },
    requests: { cancellation: null, refund: null },
    metadata: { created: stamp(nowUNIX) },
    ...(overrides || {}),
  };
}

function refund(omega, user, orderId) {
  return callHandler({
    omega,
    handler,
    functionName: 'payments-refund',
    user,
    data: { confirmed: true, reason: 'Bought the wrong thing', feedback: null, orderId: orderId },
  });
}

describe('Payment refund endpoint: one-time purchases', () => {
  test('rejects-an-order-that-does-not-exist', async () => {
    const { omega } = await emulator();

    // One with a slash names a document below another, or none at all
    for (const orderId of ['_test-order-never-existed', '_test-order/below', '_test-order/below/another']) {
      const sent = await refund(omega, purchaser(omega, OWNER), orderId);

      assert.strictEqual(sent.code, 400, `${orderId} should be rejected, got ${sent.code}: ${sent.body}`);
      assert.match(`${sent.body}`, /order not found/i, 'The rejection should name the order');
    }
  });

  test('rejects-an-order-owned-by-somebody-else', async () => {
    const { firestore, omega } = await emulator();
    const orderId = '_test-order-one-time-not-yours';
    await firestore.set(`payments-orders/${orderId}`, oneTimeOrder(orderId));

    const sent = await refund(omega, purchaser(omega, '_test-refund-one-time-stranger'), orderId);

    assert.strictEqual(sent.code, 400, `Another user's order should be rejected, got ${sent.code}: ${sent.body}`);
    // Not-found and not-yours read identically: an order id must not be a
    // probe for whether somebody else's purchase exists
    assert.match(`${sent.body}`, /order not found/i, 'Somebody else\'s order must not be distinguishable from a missing one');
  });

  test('rejects-a-subscription-order', async () => {
    const { firestore, omega } = await emulator();
    const orderId = '_test-order-one-time-is-a-subscription';
    await firestore.set(`payments-orders/${orderId}`, oneTimeOrder(orderId, { type: 'subscription' }));

    const sent = await refund(omega, purchaser(omega, OWNER), orderId);

    assert.strictEqual(sent.code, 400, `A subscription order should be rejected here, got ${sent.code}: ${sent.body}`);
    assert.match(`${sent.body}`, /one-time/i, 'The rejection should say the order is not a one-time purchase');
  });

  test('rejects-an-already-refunded-order', async () => {
    const { firestore, omega } = await emulator();
    const orderId = '_test-order-one-time-already-refunded';
    const nowUNIX = Math.floor(Date.now() / 1000);
    await firestore.set(`payments-orders/${orderId}`, oneTimeOrder(orderId, {
      requests: {
        cancellation: null,
        refund: {
          reason: 'Changed my mind',
          unitAmount: 999,
          currency: 'USD',
          full: true,
          date: stamp(nowUNIX),
        },
      },
    }));

    const sent = await refund(omega, purchaser(omega, OWNER), orderId);

    assert.strictEqual(sent.code, 400, `A refunded order should be rejected, got ${sent.code}: ${sent.body}`);
    assert.match(`${sent.body}`, /already been refunded/i, 'The rejection should say it was already refunded');
  });

  test('rejects-a-dashboard-refunded-order', async () => {
    const { firestore, omega } = await emulator();
    // A refund issued from the provider dashboard arrives by webhook: it
    // flips unified.status to 'refunded' but writes NO requests.refund
    const orderId = '_test-order-one-time-dashboard-refunded';
    await firestore.set(`payments-orders/${orderId}`, oneTimeOrder(orderId, {
      unified: {
        product: { id: 'credits-100', name: '100 Credits' },
        status: 'refunded',
        payment: { provider: 'unknown-provider', orderId: orderId, resourceId: `_test-cs-${orderId}`, unitAmount: 999, currency: 'USD' },
      },
    }));

    const sent = await refund(omega, purchaser(omega, OWNER), orderId);

    assert.strictEqual(sent.code, 400, `A dashboard-refunded order should be rejected, got ${sent.code}: ${sent.body}`);
    assert.match(`${sent.body}`, /already been refunded/i, 'The rejection should say it was already refunded, not 500 out of the provider');
  });

  test('rejects-a-purchase-that-never-completed', async () => {
    const { firestore, omega } = await emulator();
    // An abandoned Stripe checkout session stays `open` on the order, with
    // its provider and resourceId intact, so every other refusal passes it
    // and the provider is asked to reverse a charge that never happened
    const orderId = '_test-order-one-time-never-completed';
    await firestore.set(`payments-orders/${orderId}`, oneTimeOrder(orderId, {
      unified: {
        product: { id: 'credits-100', name: '100 Credits' },
        status: 'open',
        payment: { provider: 'unknown-provider', orderId: orderId, resourceId: `_test-cs-${orderId}`, unitAmount: 999, currency: 'USD' },
      },
    }));

    const sent = await refund(omega, purchaser(omega, OWNER), orderId);

    assert.strictEqual(sent.code, 400, `An incomplete purchase should be refused, not sent to the provider, got ${sent.code}: ${sent.body}`);
    assert.match(`${sent.body}`, /has not completed/i, 'The rejection should say the purchase never completed');
  });

  test('rejects-a-purchase-older-than-6-months', async () => {
    const { firestore, omega } = await emulator();
    const orderId = '_test-order-one-time-too-old';
    const oldUNIX = Math.floor(Date.now() / 1000) - (200 * 24 * 60 * 60);
    await firestore.set(`payments-orders/${orderId}`, oneTimeOrder(orderId, {
      metadata: { created: stamp(oldUNIX) },
    }));

    const sent = await refund(omega, purchaser(omega, OWNER), orderId);

    assert.strictEqual(sent.code, 400, `An old purchase should be rejected, got ${sent.code}: ${sent.body}`);
    assert.match(`${sent.body}`, /older than 6 months/i, 'The refund window applies to one-time purchases too');
  });

  test('refuses-a-purchase-on-a-provider-that-cannot-refund', async () => {
    const { firestore, omega } = await emulator();
    // The registry's `refundable: false` row is the refusal, before any
    // provider module is loaded
    const orderId = '_test-order-one-time-no-refund-api';
    await firestore.set(`payments-orders/${orderId}`, oneTimeOrder(orderId, {
      provider: 'coinbase',
      unified: {
        product: { id: 'credits-100', name: '100 Credits' },
        status: 'completed',
        payment: { provider: 'coinbase', orderId: orderId, resourceId: `_test-cs-${orderId}`, unitAmount: 999, currency: 'USD' },
      },
    }));

    const sent = await refund(omega, purchaser(omega, OWNER), orderId);

    assert.strictEqual(sent.code, 400, `A provider with no refund API should be refused, got ${sent.code}: ${sent.body}`);
    assert.match(`${sent.body}`, /Coinbase Commerce purchases cannot be refunded/, 'The refusal names the provider');
  });

  test('reaches-the-provider-for-a-valid-one-time-order', async () => {
    const { firestore, omega } = await emulator();
    const orderId = '_test-order-one-time-valid';
    await firestore.set(`payments-orders/${orderId}`, oneTimeOrder(orderId));

    const sent = await refund(omega, purchaser(omega, OWNER), orderId);

    assert.strictEqual(sent.code, 400, `A valid order should reach the provider lookup, got ${sent.code}: ${sent.body}`);
    assert.match(`${sent.body}`, /Unknown provider/i, 'A valid one-time order should get PAST every guard');
  });

  test('still-requires-confirmation', async () => {
    const { firestore, omega } = await emulator();
    const orderId = '_test-order-one-time-unconfirmed';
    await firestore.set(`payments-orders/${orderId}`, oneTimeOrder(orderId));

    const sent = await callHandler({
      omega,
      handler,
      functionName: 'payments-refund',
      user: purchaser(omega, OWNER),
      data: { confirmed: false, reason: 'Bought the wrong thing', feedback: null, orderId: orderId },
    });

    assert.strictEqual(sent.code, 400, `An unconfirmed refund should be rejected, got ${sent.code}: ${sent.body}`);
    assert.match(`${sent.body}`, /must be confirmed/i, 'The confirmation guard covers both paths');
  });

  test('without-an-order-id-it-is-still-the-subscription-path', async () => {
    const { omega } = await emulator();
    // No orderId: a Basic user is refused for having no paid subscription,
    // exactly as before the one-time branch existed
    const sent = await callHandler({
      omega,
      handler,
      functionName: 'payments-refund',
      user: purchaser(omega, OWNER),
      data: { confirmed: true, reason: 'Too expensive', feedback: null, orderId: null },
    });

    assert.strictEqual(sent.code, 400, `A basic user should still be rejected, got ${sent.code}: ${sent.body}`);
    assert.match(`${sent.body}`, /no paid subscription/i, 'The subscription path must be untouched');
  });
});
