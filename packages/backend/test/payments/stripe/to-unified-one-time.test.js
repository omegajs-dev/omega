/**
 * Test: Stripe toUnifiedOneTime()
 * Unit tests for the Stripe library's raw resource → unified one-time payment transformation
 *
 * Tests the pure function directly — no emulator, no Firestore, no HTTP
 */
const Stripe = require('../../../dist/omega/libraries/payment/providers/stripe.js');

// Real Stripe CLI fixtures (generated via `stripe trigger`)
const FIXTURE_SESSION = require('../../fixtures/stripe/checkout-session-completed.json');
const FIXTURE_INVOICE_FAILED = require('../../fixtures/stripe/invoice-payment-failed.json');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { assertUnresolvedProduct } = require('../../lib/_unresolved-product.js');

// Mock config matching the @omega.js/backend template (whole numbers in the smallest unit)
const MOCK_CONFIG = {
  payment: {
    currency: 'USD',
    products: [
      { id: 'basic', name: 'Basic', type: 'subscription', limits: { requests: 100 } },
      {
        id: 'credits-100', name: '100 Credits', type: 'one-time',
        unitAmount: { once: 999 },
        stripe: { productId: 'prod_credits_100' },
      },
      {
        id: 'credits-500', name: '500 Credits', type: 'one-time',
        unitAmount: { once: 3999 },
        stripe: { productId: 'prod_credits_500' },
      },
    ],
  },
};

/**
 * A purchase the config sells, transformed: a case about anything but the
 * product names credits-100 unless it names its own, since one naming no
 * product is refused (the refusal cases call the library directly)
 */
function toUnifiedOneTime(rawResource, options) {
  const sold = { ...rawResource, metadata: { productId: 'credits-100', ...rawResource.metadata } };

  return Stripe.toUnifiedOneTime(sold, { config: MOCK_CONFIG, ...options });
}

describe('Stripe toUnifiedOneTime() transformation', () => {
  // ─── Status passthrough ───
  test('status-complete', async () => {
    const result = toUnifiedOneTime({ status: 'complete' });
    assert.strictEqual(result.status, 'completed', 'Stripe complete → unified completed');
  });

  test('status-open', async () => {
    const result = toUnifiedOneTime({ status: 'open' });
    assert.strictEqual(result.status, 'open', 'Status passes through as-is');
  });

  test('status-unknown-when-missing', async () => {
    const result = toUnifiedOneTime({});
    assert.strictEqual(result.status, 'unknown', 'Missing status → unknown');
  });

  // ─── Product resolution ───
  test('product-resolves-from-metadata-product-id', async () => {
    const result = toUnifiedOneTime({ metadata: { productId: 'credits-100' } });
    assert.strictEqual(result.product.id, 'credits-100', 'Should resolve from metadata.productId');
    assert.strictEqual(result.product.name, '100 Credits', 'Should have correct name');
  });

  test('product-resolves-second-product', async () => {
    const result = toUnifiedOneTime({ metadata: { productId: 'credits-500' } });
    assert.strictEqual(result.product.id, 'credits-500', 'Should resolve credits-500');
    assert.strictEqual(result.product.name, '500 Credits', 'Should have correct name');
  });

  test('a-purchase-naming-no-product-is-refused-never-made-unknown', async () => {
    assertUnresolvedProduct(() => {
      return Stripe.toUnifiedOneTime({ id: 'cs_no_product', status: 'complete', metadata: { orderId: '1234-5678-9012' } }, { config: MOCK_CONFIG });
    }, { resourceId: 'cs_no_product', named: 'no product' });
  });

  test('a-purchase-naming-a-product-the-config-lacks-is-refused', async () => {
    assertUnresolvedProduct(() => {
      return Stripe.toUnifiedOneTime({ id: 'cs_unsold', status: 'complete', metadata: { productId: 'nonexistent-product' } }, { config: MOCK_CONFIG });
    }, { resourceId: 'cs_unsold', named: 'nonexistent-product' });
  });

  test('a-config-with-no-products-refuses-the-purchase', async () => {
    assertUnresolvedProduct(() => {
      return Stripe.toUnifiedOneTime({ id: 'cs_no_catalog', status: 'complete', metadata: { productId: 'credits-100' } }, {});
    }, { resourceId: 'cs_no_catalog', named: 'credits-100' });
  });

  // ─── Payment metadata ───
  test('payment-provider-always-stripe', async () => {
    const result = toUnifiedOneTime({});
    assert.strictEqual(result.payment.provider, 'stripe', 'Provider should always be stripe');
  });

  test('payment-resource-id-from-session-id', async () => {
    const result = toUnifiedOneTime({ id: 'cs_test_abc123' });
    assert.strictEqual(result.payment.resourceId, 'cs_test_abc123', 'resourceId should be session/invoice ID');
  });

  test('payment-resource-id-null-when-missing', async () => {
    const result = toUnifiedOneTime({});
    assert.strictEqual(result.payment.resourceId, null, 'Missing ID → null resourceId');
  });

  test('payment-order-id-from-metadata', async () => {
    const result = toUnifiedOneTime({ metadata: { orderId: '1234-5678-9012' } });
    assert.strictEqual(result.payment.orderId, '1234-5678-9012', 'orderId should come from metadata');
  });

  test('payment-order-id-null-when-missing', async () => {
    const result = toUnifiedOneTime({});
    assert.strictEqual(result.payment.orderId, null, 'Missing metadata → null orderId');
  });

  test('payment-price-resolves-from-config', async () => {
    const result = toUnifiedOneTime({ metadata: { productId: 'credits-100' } });
    assert.strictEqual(result.payment.unitAmount, 999, 'Should resolve price from config');
    assert.strictEqual(result.payment.currency, 'USD', 'And the currency beside it');
  });

  test('payment-event-metadata-passed-through', async () => {
    const result = toUnifiedOneTime({}, { eventName: 'checkout.session.completed', eventId: 'evt_123' });
    assert.strictEqual(result.payment.updatedBy.event.name, 'checkout.session.completed', 'Event name passed through');
    assert.strictEqual(result.payment.updatedBy.event.id, 'evt_123', 'Event ID passed through');
  });

  test('payment-event-metadata-null-when-missing', async () => {
    const result = toUnifiedOneTime({});
    assert.strictEqual(result.payment.updatedBy.event.name, null, 'Missing event name → null');
    assert.strictEqual(result.payment.updatedBy.event.id, null, 'Missing event ID → null');
  });

  // ─── Full unified shape ───
  test('full-session-shape', async () => {
    const result = toUnifiedOneTime({
      id: 'cs_test_full',
      status: 'complete',
      metadata: { orderId: '1234-5678-9012', productId: 'credits-100' },
    }, { eventName: 'checkout.session.completed', eventId: 'evt_full' });

    assert.ok(result.product, 'Should have product');
    assert.ok(result.status, 'Should have status');
    assert.ok(result.payment, 'Should have payment');

    assert.strictEqual(result.product.id, 'credits-100', 'Product should be credits-100');
    assert.strictEqual(result.status, 'completed', 'Status should be completed');
    assert.strictEqual(result.payment.provider, 'stripe', 'Provider should be stripe');
    assert.strictEqual(result.payment.resourceId, 'cs_test_full', 'Resource ID should match');
    assert.strictEqual(result.payment.orderId, '1234-5678-9012', 'orderId should match');
    assert.strictEqual(result.payment.unitAmount, 999, 'Price should be resolved');
    assert.strictEqual(result.payment.updatedBy.event.name, 'checkout.session.completed', 'Event name should match');
  });

  test('empty-input-gets-safe-defaults', async () => {
    const result = toUnifiedOneTime({});

    assert.strictEqual(result.product.id, 'credits-100', 'A purchase naming only its product → that product');
    assert.strictEqual(result.status, 'unknown', 'Empty → unknown status');
    assert.strictEqual(result.payment.provider, 'stripe', 'Empty → still stripe');
    assert.strictEqual(result.payment.orderId, null, 'Empty → null orderId');
    assert.strictEqual(result.payment.resourceId, null, 'Empty → null resourceId');
    assert.strictEqual(result.payment.unitAmount, 999, 'A purchase naming only its product → its price');
  });

  test('no-expires-or-trial-on-one-time', async () => {
    const result = toUnifiedOneTime({ id: 'cs_test_shape' });
    // One-time payments do not have subscription-specific fields
    assert.strictEqual(result.expires, undefined, 'No expires on one-time');
    assert.strictEqual(result.trial, undefined, 'No trial on one-time');
    assert.strictEqual(result.cancellation, undefined, 'No cancellation on one-time');
  });

  // ─── Real Stripe fixtures ───
  test('fixture-session-completed-shape', async () => {
    const result = toUnifiedOneTime(FIXTURE_SESSION);

    assert.ok(result.product, 'Should have product');
    assert.strictEqual(result.status, 'completed', 'Real session fixture → completed');
    assert.strictEqual(result.payment.provider, 'stripe', 'Provider is stripe');
    assert.strictEqual(result.payment.resourceId, FIXTURE_SESSION.id, 'resourceId matches fixture ID');
  });

  test('fixture-session-completed-no-subscription-fields', async () => {
    const result = toUnifiedOneTime(FIXTURE_SESSION);
    assert.strictEqual(result.expires, undefined, 'Session fixture has no expires');
    assert.strictEqual(result.trial, undefined, 'Session fixture has no trial');
    assert.strictEqual(result.cancellation, undefined, 'Session fixture has no cancellation');
  });

  test('fixture-invoice-failed-shape', async () => {
    const result = toUnifiedOneTime(FIXTURE_INVOICE_FAILED);

    assert.ok(result.product, 'Should have product');
    assert.strictEqual(result.status, 'open', 'Failed invoice fixture → open');
    assert.strictEqual(result.payment.provider, 'stripe', 'Provider is stripe');
    assert.strictEqual(result.payment.resourceId, FIXTURE_INVOICE_FAILED.id, 'resourceId matches fixture ID');
  });

  test('fixture-all-have-unified-shape', async () => {
    const fixtures = [FIXTURE_SESSION, FIXTURE_INVOICE_FAILED];
    const names = ['session-completed', 'invoice-failed'];

    for (let i = 0; i < fixtures.length; i++) {
      const result = toUnifiedOneTime(fixtures[i]);
      const label = names[i];

      assert.ok(result.product, `${label}: should have product`);
      assert.ok(result.product.id, `${label}: should have product.id`);
      assert.ok(result.product.name, `${label}: should have product.name`);
      assert.strictEqual(typeof result.status, 'string', `${label}: status should be string`);
      assert.ok(result.payment, `${label}: should have payment`);
      assert.strictEqual(result.payment.provider, 'stripe', `${label}: provider should be stripe`);
      assert.ok(result.payment.updatedBy, `${label}: should have updatedBy`);
      assert.ok(result.payment.updatedBy.date, `${label}: should have updatedBy.date`);
    }
  });
});
