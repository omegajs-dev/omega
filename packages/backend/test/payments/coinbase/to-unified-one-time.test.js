/**
 * Test: Coinbase Commerce toUnifiedOneTime()
 * Unit tests for the Coinbase library's charge → unified one-time transformation.
 *
 * Tests the pure function directly — no emulator, no Firestore, no HTTP.
 * Mirrors paypal/to-unified-one-time.js for consistent coverage.
 *
 * A Coinbase charge has no status FIELD: its timeline is the record, appended to
 * as the payment is detected, confirmed or expires, so the status is the last
 * entry of that list and nothing else.
 */
const Coinbase = require('../../../dist/omega/libraries/payment/providers/coinbase.js');

const FIXTURE_CONFIRMED = require('../../fixtures/coinbase/charge-confirmed.json');
const FIXTURE_PENDING = require('../../fixtures/coinbase/charge-pending.json');
const FIXTURE_FAILED = require('../../fixtures/coinbase/charge-failed.json');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { assertUnresolvedProduct } = require('../../lib/_unresolved-product.js');

const MOCK_CONFIG = {
  payment: {
    currency: 'USD',
    products: [
      { id: 'basic', name: 'Basic', type: 'subscription', limits: { requests: 100 } },
      { id: 'launch-kit', name: 'Starter Library', type: 'one-time', unitAmount: { once: 4999 } },
    ],
  },
};

const CHARGE_CONFIRMED = FIXTURE_CONFIRMED.event.data;
const CHARGE_PENDING = FIXTURE_PENDING.event.data;
const CHARGE_FAILED = FIXTURE_FAILED.event.data;

/**
 * A charge the config sells, transformed: a case that carries no metadata names
 * launch-kit, since one naming no product is refused (the refusal cases call the
 * library directly)
 */
function toUnifiedOneTime(charge, options) {
  const sold = charge.metadata === undefined ? { ...charge, metadata: { productId: 'launch-kit' } } : charge;

  return Coinbase.toUnifiedOneTime(sold, { config: MOCK_CONFIG, ...options });
}

/** A charge whose timeline ends on `status` */
function chargeEndingOn(status) {
  return { id: 'ch_status_probe', timeline: [{ status: 'NEW' }, { status: status }] };
}

describe('Coinbase Commerce toUnifiedOneTime() transformation', () => {
  // ─── Status mapping (the timeline's LAST entry) ───
  test('status-completed', async () => {
    assert.strictEqual(toUnifiedOneTime(CHARGE_CONFIRMED).status, 'completed', 'COMPLETED → completed');
  });

  test('status-pending', async () => {
    assert.strictEqual(toUnifiedOneTime(CHARGE_PENDING).status, 'pending', 'PENDING → pending: money detected, not settled');
  });

  test('status-expired-is-failed', async () => {
    assert.strictEqual(toUnifiedOneTime(CHARGE_FAILED).status, 'failed', 'EXPIRED → failed');
  });

  test('status-resolved-is-completed', async () => {
    // An under/overpaid charge the merchant RESOLVED is money accepted: it
    // books the way a clean COMPLETED does
    assert.strictEqual(toUnifiedOneTime(chargeEndingOn('RESOLVED')).status, 'completed');
  });

  test('status-canceled-is-failed', async () => {
    assert.strictEqual(toUnifiedOneTime(chargeEndingOn('CANCELED')).status, 'failed');
  });

  test('status-new-is-pending', async () => {
    assert.strictEqual(toUnifiedOneTime(chargeEndingOn('NEW')).status, 'pending', 'A charge nobody has paid yet is pending, never failed');
  });

  test('an-unmapped-status-passes-through-lowercased', async () => {
    // Inventing `failed` for a word we do not know would revoke a purchase
    // that may be perfectly fine; the siblings pass their own words through
    assert.strictEqual(toUnifiedOneTime(chargeEndingOn('UNRESOLVED')).status, 'unresolved');
  });

  test('a-charge-with-no-timeline-is-unknown', async () => {
    assert.strictEqual(toUnifiedOneTime({ id: 'ch_bare' }).status, 'unknown', 'Absent data never claims an outcome');
  });

  // ─── Identifiers and product resolution ───
  test('resolves-the-product-from-charge-metadata', async () => {
    const result = toUnifiedOneTime(CHARGE_CONFIRMED);

    assert.strictEqual(result.product.id, 'launch-kit');
    assert.strictEqual(result.product.name, 'Starter Library');
  });

  test('prices-from-config-not-from-the-charge', async () => {
    // The catalog is the price of record, the way every sibling reads it:
    // a charge's local amount can carry a discount off it
    const result = toUnifiedOneTime({ ...CHARGE_CONFIRMED, pricing: { local: { amount: '44.99', currency: 'USD' } } });

    assert.strictEqual(result.payment.unitAmount, 4999);
    assert.strictEqual(result.payment.currency, 'USD');
  });

  test('a-charge-naming-a-product-the-config-lacks-is-refused', async () => {
    assertUnresolvedProduct(() => {
      return Coinbase.toUnifiedOneTime({ id: 'ch_unsold', metadata: { productId: 'not-in-catalog' }, timeline: [{ status: 'COMPLETED' }] }, { config: MOCK_CONFIG });
    }, { resourceId: 'ch_unsold', named: 'not-in-catalog' });
  });

  test('a-charge-naming-no-product-is-refused-never-made-unknown', async () => {
    assertUnresolvedProduct(() => {
      return Coinbase.toUnifiedOneTime({ id: 'ch_no_product', metadata: { uid: 'u1', orderId: 'ord-1' }, timeline: [{ status: 'COMPLETED' }] }, { config: MOCK_CONFIG });
    }, { resourceId: 'ch_no_product', named: 'no product' });
  });

  test('carries-the-order-and-the-resource', async () => {
    const result = toUnifiedOneTime(CHARGE_CONFIRMED, { eventName: 'charge:confirmed', eventId: '_test-evt-charge-confirmed' });

    assert.strictEqual(result.payment.provider, 'coinbase');
    assert.strictEqual(result.payment.orderId, '_test-order-coinbase-1');
    assert.strictEqual(result.payment.resourceId, '00000000-0000-4000-8000-000000000001');
    assert.strictEqual(result.payment.updatedBy.event.name, 'charge:confirmed');
    assert.strictEqual(result.payment.updatedBy.event.id, '_test-evt-charge-confirmed');
    assert.ok(result.payment.updatedBy.date.timestampUNIX > 0, 'The write stamps when it happened');
  });

  test('getUid-and-getOrderId-read-the-charge-record', async () => {
    assert.strictEqual(Coinbase.getUid(CHARGE_CONFIRMED), '_test-coinbase-buyer');
    assert.strictEqual(Coinbase.getOrderId(CHARGE_CONFIRMED), '_test-order-coinbase-1');

    // A charge carrying nothing answers nothing, never undefined
    assert.strictEqual(Coinbase.getUid({}), null);
    assert.strictEqual(Coinbase.getOrderId({}), null);
  });

  test('buildMetadata-is-the-one-shape-the-readers-expect', async () => {
    const metadata = Coinbase.buildMetadata('u1', 'ord-1', 'launch-kit');

    assert.deepStrictEqual(metadata, { uid: 'u1', orderId: 'ord-1', productId: 'launch-kit' });
    assert.strictEqual(Coinbase.getUid({ metadata }), 'u1', 'What the intent writes is what the pipeline reads');
    assert.strictEqual(Coinbase.getOrderId({ metadata }), 'ord-1');
  });

  // ─── There is no subscription half ───
  test('a-charge-is-never-a-subscription', async () => {
    // Fabricating one would grant recurring access off a single crypto
    // payment, so the bug stops here instead
    let threw = false;

    try {
      Coinbase.toUnifiedSubscription(CHARGE_CONFIRMED, { config: MOCK_CONFIG });
    } catch (e) {
      threw = true;
      assert.match(e.message, /no subscriptions/i, 'The refusal says why');
    }

    assert.ok(threw, 'toUnifiedSubscription() must refuse');
  });
});
