/**
 * Test: Chargebee toUnifiedOneTime()
 * Unit tests for the Chargebee library's invoice → unified one-time transformation
 */
const Chargebee = require('../../../dist/omega/libraries/payment/providers/chargebee.js');

const FIXTURE_INVOICE = require('../../fixtures/chargebee/invoice-one-time.json');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { assertUnresolvedProduct } = require('../../lib/_unresolved-product.js');

const MOCK_CONFIG = {
  payment: {
    currency: 'USD',
    products: [
      { id: 'basic', name: 'Basic', type: 'subscription' },
      {
        id: 'credits-100', name: '100 Credits', type: 'one-time',
        unitAmount: { once: 999 },
      },
    ],
  },
};

/**
 * A purchase the config sells, transformed: a case that carries no meta_data
 * names credits-100, since one naming no product is refused (the refusal cases
 * call the library directly)
 */
function toUnifiedOneTime(rawResource, options) {
  const sold = rawResource.meta_data === undefined ? { ...rawResource, meta_data: '{"productId":"credits-100"}' } : rawResource;

  return Chargebee.toUnifiedOneTime(sold, { config: MOCK_CONFIG, ...options });
}

describe('Chargebee toUnifiedOneTime() transformation', () => {
  test('status-paid-to-completed', async () => {
    const result = toUnifiedOneTime({ status: 'paid' });
    assert.strictEqual(result.status, 'completed', 'paid → completed');
  });

  test('status-not-paid-to-failed', async () => {
    const result = toUnifiedOneTime({ status: 'not_paid' });
    assert.strictEqual(result.status, 'failed', 'not_paid → failed');
  });

  test('status-payment-due-to-failed', async () => {
    const result = toUnifiedOneTime({ status: 'payment_due' });
    assert.strictEqual(result.status, 'failed', 'payment_due → failed');
  });

  test('status-unknown-passthrough', async () => {
    const result = toUnifiedOneTime({ status: 'pending' });
    assert.strictEqual(result.status, 'pending', 'Other statuses pass through');
  });

  test('provider-always-chargebee', async () => {
    const result = toUnifiedOneTime({});
    assert.strictEqual(result.payment.provider, 'chargebee', 'Provider should be chargebee');
  });

  test('resource-id-from-invoice-id', async () => {
    const result = toUnifiedOneTime({ id: 'inv_123' });
    assert.strictEqual(result.payment.resourceId, 'inv_123', 'resourceId from invoice id');
  });

  test('order-id-from-meta-data', async () => {
    const result = toUnifiedOneTime({ meta_data: '{"orderId":"1234-5678-9012","productId":"credits-100"}' });
    assert.strictEqual(result.payment.orderId, '1234-5678-9012', 'orderId from meta_data');
  });

  test('order-id-from-cf-legacy', async () => {
    const result = toUnifiedOneTime({ cf_clientorderid: 'legacy-order' });
    assert.strictEqual(result.payment.orderId, 'legacy-order', 'orderId from cf_clientorderid');
  });

  test('product-resolves-from-meta-data', async () => {
    const result = toUnifiedOneTime({
      meta_data: '{"productId":"credits-100"}',
      status: 'paid',
    });
    assert.strictEqual(result.product.id, 'credits-100', 'Product resolved from meta_data');
    assert.strictEqual(result.product.name, '100 Credits', 'Product name resolved');
  });

  test('a-purchase-naming-no-product-is-refused-never-made-unknown', async () => {
    assertUnresolvedProduct(() => {
      return Chargebee.toUnifiedOneTime({ id: 'inv_no_product', status: 'paid', meta_data: '{"orderId":"1234-5678-9012"}' }, { config: MOCK_CONFIG });
    }, { resourceId: 'inv_no_product', named: 'no product' });
  });

  test('a-purchase-naming-a-product-the-config-lacks-is-refused', async () => {
    assertUnresolvedProduct(() => {
      return Chargebee.toUnifiedOneTime({ id: 'inv_unsold', status: 'paid', meta_data: '{"productId":"nonexistent-product"}' }, { config: MOCK_CONFIG });
    }, { resourceId: 'inv_unsold', named: 'nonexistent-product' });
  });

  test('event-metadata-passed-through', async () => {
    const result = toUnifiedOneTime({}, { eventName: 'invoice_generated', eventId: 'ev_inv' });
    assert.strictEqual(result.payment.updatedBy.event.name, 'invoice_generated', 'Event name');
    assert.strictEqual(result.payment.updatedBy.event.id, 'ev_inv', 'Event ID');
  });

  test('fixture-invoice-one-time', async () => {
    const result = toUnifiedOneTime(FIXTURE_INVOICE);
    assert.strictEqual(result.status, 'completed', 'Fixture paid → completed');
    assert.strictEqual(result.payment.provider, 'chargebee', 'Provider is chargebee');
    assert.strictEqual(result.payment.resourceId, FIXTURE_INVOICE.id, 'Resource ID matches fixture');
    assert.strictEqual(result.payment.orderId, '6789-0123-4567', 'Order ID from meta_data');
    assert.strictEqual(result.product.id, 'credits-100', 'Product from meta_data productId');
    assert.strictEqual(result.payment.unitAmount, 999, 'The list price of that product');
    assert.strictEqual(result.payment.currency, 'USD', 'And the currency beside it');
  });

  test('unified-shape-complete', async () => {
    const result = toUnifiedOneTime(FIXTURE_INVOICE);
    assert.ok(result.product, 'Should have product');
    assert.ok(result.status, 'Should have status');
    assert.ok(result.payment, 'Should have payment');
    assert.ok(result.payment.updatedBy, 'Should have updatedBy');
    assert.ok(result.payment.updatedBy.date, 'Should have updatedBy.date');
  });
});
