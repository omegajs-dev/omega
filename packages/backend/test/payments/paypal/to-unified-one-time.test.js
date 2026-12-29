/**
 * Test: PayPal toUnifiedOneTime()
 * Unit tests for the PayPal library's raw resource → unified one-time payment transformation
 *
 * Tests the pure function directly — no emulator, no Firestore, no HTTP
 * Mirrors stripe/to-unified-one-time.js for consistent coverage
 */
const PayPal = require('../../../dist/omega/libraries/payment/providers/paypal.js');

// Real PayPal sandbox fixtures
const FIXTURE_ORDER_APPROVED = require('../../fixtures/paypal/order-approved.json');
const FIXTURE_ORDER_COMPLETED = require('../../fixtures/paypal/order-completed.json');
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
        paypal: { productId: 'PROD-credits-100' },
      },
      {
        id: 'credits-500', name: '500 Credits', type: 'one-time',
        unitAmount: { once: 3999 },
        paypal: { productId: 'PROD-credits-500' },
      },
    ],
  },
};

/**
 * A purchase the config sells, transformed: a case that carries no custom_id
 * names credits-100, since one naming no product is refused (the refusal cases
 * call the library directly)
 */
function toUnifiedOneTime(rawResource, options) {
  const named = rawResource.custom_id !== undefined || rawResource.purchase_units;
  const sold = named ? rawResource : { ...rawResource, custom_id: 'productId:credits-100' };

  return PayPal.toUnifiedOneTime(sold, { config: MOCK_CONFIG, ...options });
}

describe('PayPal toUnifiedOneTime() transformation', () => {
  // ─── Status mapping ───
  test('status-completed', async () => {
    const result = toUnifiedOneTime({ status: 'COMPLETED' });
    assert.strictEqual(result.status, 'completed', 'PayPal COMPLETED → unified completed');
  });

  test('status-created-lowercased', async () => {
    const result = toUnifiedOneTime({ status: 'CREATED' });
    assert.strictEqual(result.status, 'created', 'PayPal CREATED → lowercase created');
  });

  test('status-approved-lowercased', async () => {
    const result = toUnifiedOneTime({ status: 'APPROVED' });
    assert.strictEqual(result.status, 'approved', 'PayPal APPROVED → lowercase approved');
  });

  test('status-voided-lowercased', async () => {
    const result = toUnifiedOneTime({ status: 'VOIDED' });
    assert.strictEqual(result.status, 'voided', 'PayPal VOIDED → lowercase voided');
  });

  test('status-unknown-when-missing', async () => {
    const result = toUnifiedOneTime({});
    assert.strictEqual(result.status, 'unknown', 'Missing status → unknown');
  });

  // ─── Product resolution ───
  test('product-resolves-from-custom-id-product-id', async () => {
    const result = toUnifiedOneTime({ custom_id: 'uid:user1,orderId:ord1,productId:credits-100' });
    assert.strictEqual(result.product.id, 'credits-100', 'Should resolve from custom_id productId');
    assert.strictEqual(result.product.name, '100 Credits', 'Should have correct name');
  });

  test('product-resolves-second-product', async () => {
    const result = toUnifiedOneTime({ custom_id: 'uid:user1,productId:credits-500' });
    assert.strictEqual(result.product.id, 'credits-500', 'Should resolve credits-500');
    assert.strictEqual(result.product.name, '500 Credits', 'Should have correct name');
  });

  test('product-resolves-from-purchase-units-structured', async () => {
    const result = toUnifiedOneTime({
      purchase_units: [{ custom_id: 'uid:user1,orderId:ord1,productId:credits-100' }],
    });
    assert.strictEqual(result.product.id, 'credits-100', 'Should resolve from purchase_units structured custom_id');
    assert.strictEqual(result.product.name, '100 Credits', 'Should have correct name');
  });

  test('product-purchase-units-takes-priority-over-top-level', async () => {
    const result = toUnifiedOneTime({
      custom_id: 'productId:credits-500',
      purchase_units: [{ custom_id: 'uid:user1,productId:credits-100' }],
    });
    assert.strictEqual(result.product.id, 'credits-100', 'purchase_units custom_id takes priority over top-level');
  });

  test('a-purchase-naming-no-product-is-refused-never-made-unknown', async () => {
    assertUnresolvedProduct(() => {
      return PayPal.toUnifiedOneTime({ id: 'PAYID-NO-PRODUCT', status: 'COMPLETED', custom_id: 'uid:user1,orderId:ord1' }, { config: MOCK_CONFIG });
    }, { resourceId: 'PAYID-NO-PRODUCT', named: 'no product' });

    assertUnresolvedProduct(() => {
      return PayPal.toUnifiedOneTime({ id: 'PAYID-EMPTY-CUSTOM', status: 'COMPLETED', custom_id: '' }, { config: MOCK_CONFIG });
    }, { resourceId: 'PAYID-EMPTY-CUSTOM', named: 'no product' });
  });

  test('a-purchase-naming-a-product-the-config-lacks-is-refused', async () => {
    assertUnresolvedProduct(() => {
      return PayPal.toUnifiedOneTime({ id: 'PAYID-UNSOLD', status: 'COMPLETED', custom_id: 'productId:nonexistent-product' }, { config: MOCK_CONFIG });
    }, { resourceId: 'PAYID-UNSOLD', named: 'nonexistent-product' });
  });

  test('a-config-with-no-products-refuses-the-purchase', async () => {
    assertUnresolvedProduct(() => {
      return PayPal.toUnifiedOneTime({ id: 'PAYID-NO-CATALOG', status: 'COMPLETED', custom_id: 'productId:credits-100' }, {});
    }, { resourceId: 'PAYID-NO-CATALOG', named: 'credits-100' });
  });

  // ─── Payment metadata ───
  test('payment-provider-always-paypal', async () => {
    const result = toUnifiedOneTime({});
    assert.strictEqual(result.payment.provider, 'paypal', 'Provider should always be paypal');
  });

  test('payment-resource-id-from-resource-id', async () => {
    const result = toUnifiedOneTime({ id: 'PAYID-ABC123' });
    assert.strictEqual(result.payment.resourceId, 'PAYID-ABC123', 'resourceId should be PayPal resource ID');
  });

  test('payment-resource-id-null-when-missing', async () => {
    const result = toUnifiedOneTime({});
    assert.strictEqual(result.payment.resourceId, null, 'Missing ID → null resourceId');
  });

  test('payment-order-id-from-custom-id', async () => {
    const result = toUnifiedOneTime({ custom_id: 'uid:user1,orderId:1234-5678-9012,productId:credits-100' });
    assert.strictEqual(result.payment.orderId, '1234-5678-9012', 'orderId should come from custom_id');
  });

  test('payment-order-id-null-when-missing', async () => {
    const result = toUnifiedOneTime({});
    assert.strictEqual(result.payment.orderId, null, 'Missing custom_id → null orderId');
  });

  test('payment-price-resolves-from-config', async () => {
    const result = toUnifiedOneTime({ custom_id: 'productId:credits-100' });
    assert.strictEqual(result.payment.unitAmount, 999, 'Should resolve price from config');
    assert.strictEqual(result.payment.currency, 'USD', 'And the currency beside it');
  });

  test('payment-event-metadata-passed-through', async () => {
    const result = toUnifiedOneTime({}, { eventName: 'CHECKOUT.ORDER.APPROVED', eventId: 'WH-123' });
    assert.strictEqual(result.payment.updatedBy.event.name, 'CHECKOUT.ORDER.APPROVED', 'Event name passed through');
    assert.strictEqual(result.payment.updatedBy.event.id, 'WH-123', 'Event ID passed through');
  });

  test('payment-event-metadata-null-when-missing', async () => {
    const result = toUnifiedOneTime({});
    assert.strictEqual(result.payment.updatedBy.event.name, null, 'Missing event name → null');
    assert.strictEqual(result.payment.updatedBy.event.id, null, 'Missing event ID → null');
  });

  // ─── Full unified shape ───
  test('full-completed-shape', async () => {
    const result = toUnifiedOneTime({
      id: 'PAYID-FULL',
      status: 'COMPLETED',
      custom_id: 'uid:user1,orderId:1234-5678-9012,productId:credits-100',
    }, { eventName: 'CHECKOUT.ORDER.APPROVED', eventId: 'WH-FULL' });

    assert.ok(result.product, 'Should have product');
    assert.ok(result.status, 'Should have status');
    assert.ok(result.payment, 'Should have payment');

    assert.strictEqual(result.product.id, 'credits-100', 'Product should be credits-100');
    assert.strictEqual(result.status, 'completed', 'Status should be completed');
    assert.strictEqual(result.payment.provider, 'paypal', 'Provider should be paypal');
    assert.strictEqual(result.payment.resourceId, 'PAYID-FULL', 'Resource ID should match');
    assert.strictEqual(result.payment.orderId, '1234-5678-9012', 'orderId should match');
    assert.strictEqual(result.payment.unitAmount, 999, 'Price should be resolved');
    assert.strictEqual(result.payment.updatedBy.event.name, 'CHECKOUT.ORDER.APPROVED', 'Event name should match');
  });

  test('empty-input-gets-safe-defaults', async () => {
    const result = toUnifiedOneTime({});

    assert.strictEqual(result.product.id, 'credits-100', 'A purchase naming only its product → that product');
    assert.strictEqual(result.status, 'unknown', 'Empty → unknown status');
    assert.strictEqual(result.payment.provider, 'paypal', 'Empty → still paypal');
    assert.strictEqual(result.payment.orderId, null, 'Empty → null orderId');
    assert.strictEqual(result.payment.resourceId, null, 'Empty → null resourceId');
    assert.strictEqual(result.payment.unitAmount, 999, 'A purchase naming only its product → its price');
  });

  test('no-expires-or-trial-on-one-time', async () => {
    const result = toUnifiedOneTime({ id: 'PAYID-SHAPE' });
    // One-time payments do not have subscription-specific fields
    assert.strictEqual(result.expires, undefined, 'No expires on one-time');
    assert.strictEqual(result.trial, undefined, 'No trial on one-time');
    assert.strictEqual(result.cancellation, undefined, 'No cancellation on one-time');
  });

  // ─── Custom ID parsing edge cases ───
  test('custom-id-with-colon-in-values', async () => {
    const result = toUnifiedOneTime({
      custom_id: 'uid:firebase:auth:user123,orderId:ord-c,productId:credits-100',
    });
    assert.strictEqual(result.payment.orderId, 'ord-c', 'orderId parsed correctly');
    assert.strictEqual(result.product.id, 'credits-100', 'productId parsed correctly');
  });

  test('custom-id-product-id-only', async () => {
    const result = toUnifiedOneTime({
      custom_id: 'productId:credits-500',
    });
    assert.strictEqual(result.product.id, 'credits-500', 'Should parse productId without uid/orderId');
    assert.strictEqual(result.payment.orderId, null, 'No orderId → null');
  });

  // ─── updatedBy.date shape ───
  test('updated-by-date-has-both-formats', async () => {
    const result = toUnifiedOneTime({});
    assert.ok(result.payment.updatedBy.date, 'Should have updatedBy.date');
    assert.strictEqual(typeof result.payment.updatedBy.date.timestamp, 'string', 'timestamp should be string');
    assert.strictEqual(typeof result.payment.updatedBy.date.timestampUNIX, 'number', 'timestampUNIX should be number');
  });

  // ─── Real PayPal sandbox fixtures ───
  test('fixture-order-completed-produces-valid-shape', async () => {
    const result = toUnifiedOneTime(FIXTURE_ORDER_COMPLETED);

    assert.strictEqual(result.status, 'completed', 'COMPLETED fixture → completed');
    assert.strictEqual(result.payment.provider, 'paypal', 'Provider is paypal');
    assert.strictEqual(result.payment.resourceId, '5UX02069M9686893E', 'Resource ID from fixture');
    assert.strictEqual(result.payment.orderId, 'ord-test-456', 'orderId from purchase_units custom_id');
    assert.strictEqual(result.product.id, 'credits-100', 'Product resolved from purchase_units custom_id');
    assert.strictEqual(result.product.name, '100 Credits', 'Product name from config');
    assert.strictEqual(result.payment.unitAmount, 999, 'Price from config');
  });

  test('fixture-order-approved-produces-valid-shape', async () => {
    const result = toUnifiedOneTime(FIXTURE_ORDER_APPROVED);

    assert.strictEqual(result.status, 'approved', 'APPROVED fixture → approved');
    assert.strictEqual(result.payment.resourceId, '5UX02069M9686893E', 'Resource ID from fixture');
    assert.strictEqual(result.product.id, 'credits-100', 'Product resolved from purchase_units custom_id');
    assert.strictEqual(result.payment.orderId, 'ord-test-456', 'orderId from purchase_units custom_id');
  });

  test('fixture-all-orders-produce-valid-unified-keys', async () => {
    const fixtures = [FIXTURE_ORDER_APPROVED, FIXTURE_ORDER_COMPLETED];

    for (let i = 0; i < fixtures.length; i++) {
      const result = toUnifiedOneTime(fixtures[i]);
      assert.ok(result.product, `Fixture ${i}: should have product`);
      assert.ok(result.status, `Fixture ${i}: should have status`);
      assert.ok(result.payment, `Fixture ${i}: should have payment`);
      assert.strictEqual(result.payment.provider, 'paypal', `Fixture ${i}: provider is paypal`);
      assert.strictEqual(typeof result.payment.updatedBy.date.timestamp, 'string', `Fixture ${i}: updatedBy.date.timestamp is string`);
      assert.strictEqual(typeof result.payment.updatedBy.date.timestampUNIX, 'number', `Fixture ${i}: updatedBy.date.timestampUNIX is number`);
      // One-time payments should NOT have subscription fields
      assert.strictEqual(result.expires, undefined, `Fixture ${i}: no expires`);
      assert.strictEqual(result.trial, undefined, `Fixture ${i}: no trial`);
      assert.strictEqual(result.cancellation, undefined, `Fixture ${i}: no cancellation`);
    }
  });
});
