/**
 * Test: a crypto purchase cannot be refunded, and says so BEFORE the provider
 * ([#642](https://github.com/Omega-JS-Stack/omega/issues/642)).
 *
 * Coinbase Commerce has no refund API: returning crypto is a manual transfer the
 * merchant makes from the dashboard, and nothing about it is ever attached to
 * the charge. The refusal therefore has to live where the account page reads it
 * too — `libraries/payment/refund-policy.js`, the ONE predicate the refund route
 * enforces and `GET /user/orders` answers `refundable` from — or the Orders list
 * offers a Refund button that can only ever fail
 * ([#672](https://github.com/Omega-JS-Stack/omega/issues/672)).
 *
 * The provider module still exists and still throws: a missing file would make
 * the route answer "Unknown provider", a different and wrong statement.
 *
 * Pure functions and a throwing stub — no emulator, no Firestore, no HTTP.
 */
const { oneTimeRefundRefusal } = require('../../../../dist/omega/libraries/payment/refund-policy.js');
const refundProvider = require('../../../../dist/omega/routes/payments/refund/providers/coinbase.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

/** A completed one-time order, the shape the webhook pipeline writes */
function order(provider, overrides) {
  const nowUNIX = Math.floor(Date.now() / 1000);

  return {
    id: '_test-order-refundability',
    type: 'one-time',
    owner: '_test-coinbase-buyer',
    productId: 'launch-kit',
    provider: provider,
    resourceId: '00000000-0000-4000-8000-000000000001',
    unified: {
      product: { id: 'launch-kit', name: 'Starter Library' },
      status: 'completed',
      payment: { provider: provider, orderId: '_test-order-refundability', resourceId: '8f783fa6', price: 49.99 },
    },
    requests: { cancellation: null, refund: null },
    metadata: { created: { timestamp: new Date(nowUNIX * 1000).toISOString(), timestampUNIX: nowUNIX } },
    ...(overrides || {}),
  };
}

describe('Coinbase Commerce refunds: the explicit unsupported path', () => {
  test('a-crypto-order-is-refused-by-the-shared-predicate', async () => {
    const refusal = oneTimeRefundRefusal(order('coinbase'));

    assert.ok(refusal, 'A crypto purchase is not refundable');
    assert.strictEqual(refusal.reason, 'provider-cannot-refund', 'The refusal names WHY, machine-readably');
    assert.match(refusal.message, /Coinbase Commerce purchases cannot be refunded/, 'And says so, naming the provider off its descriptor');
  });

  test('the-account-page-therefore-offers-no-button', async () => {
    // GET /user/orders answers `refundable: !oneTimeRefundRefusal(order)`,
    // so this one predicate is what keeps the button and the route agreeing
    assert.strictEqual(!oneTimeRefundRefusal(order('coinbase')), false, 'refundable === false for a crypto order');
  });

  test('the-refusal-comes-from-the-provider-not-the-order-state', async () => {
    // The very same order on a provider that CAN refund passes every guard
    assert.strictEqual(oneTimeRefundRefusal(order('stripe')), null, 'A card purchase is still refundable');
    assert.strictEqual(oneTimeRefundRefusal(order('paypal')), null);
    assert.strictEqual(oneTimeRefundRefusal(order('chargebee')), null);
  });

  test('a-crypto-order-that-names-its-provider-only-in-unified-is-refused-too', async () => {
    // The predicate reads the same fallback chain the route does
    const refusal = oneTimeRefundRefusal(order(undefined, {
      provider: null,
      unified: {
        product: { id: 'launch-kit', name: 'Starter Library' },
        status: 'completed',
        payment: { provider: 'coinbase', orderId: '_test-order-refundability', resourceId: '8f783fa6', price: 49.99 },
      },
    }));

    assert.ok(refusal, 'The order is still a crypto order');
    assert.strictEqual(refusal.reason, 'provider-cannot-refund');
  });

  test('the-earlier-refusals-still-win', async () => {
    // Order matters: an already-refunded or never-completed crypto purchase
    // must keep saying the more specific thing about itself
    assert.strictEqual(oneTimeRefundRefusal(order('coinbase', { type: 'subscription' })).reason, 'not-one-time');
    assert.strictEqual(oneTimeRefundRefusal(order('coinbase', {
        unified: { product: { id: 'launch-kit' }, status: 'pending', payment: { provider: 'coinbase' } },
      })).reason, 'not-completed');
  });

  test('the-provider-module-exists-so-the-route-never-says-unknown-provider', async () => {
    assert.strictEqual(typeof refundProvider.processRefund, 'function', 'The subscription half is exported');
    assert.strictEqual(typeof refundProvider.processOneTimeRefund, 'function', 'And the one-time half');
  });

  test('and-both-halves-refuse-rather-than-report-a-refund-that-never-happened', async () => {
    for (const fn of ['processRefund', 'processOneTimeRefund']) {
      let threw = false;

      try {
        await refundProvider[fn]({ resourceId: 'ch_x', uid: 'u1', order: order('coinbase'), ctx: { log() {} } });
      } catch (e) {
        threw = true;
        assert.match(e.message, /no refund API/i, `${fn}() says what is missing`);
      }

      assert.ok(threw, `${fn}() must throw`);
    }
  });
});
