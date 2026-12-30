/**
 * Test: Chargebee toUnifiedSubscription()
 * Unit tests for the Chargebee library's raw subscription → unified subscription transformation
 *
 * Tests the pure function directly — no emulator, no Firestore, no HTTP
 */
const Chargebee = require('../../../dist/omega/libraries/payment/providers/chargebee.js');
const isTrialing = require('../../../dist/omega/routes/payments/cancel/_is-trialing.js');

// Chargebee fixtures
const FIXTURE_ACTIVE = require('../../fixtures/chargebee/subscription-active.json');
const FIXTURE_CANCELLED = require('../../fixtures/chargebee/subscription-cancelled.json');
const FIXTURE_TRIAL = require('../../fixtures/chargebee/subscription-in-trial.json');
const FIXTURE_NON_RENEWING = require('../../fixtures/chargebee/subscription-non-renewing.json');
const FIXTURE_PAUSED = require('../../fixtures/chargebee/subscription-paused.json');
const FIXTURE_LEGACY = require('../../fixtures/chargebee/subscription-legacy-plan.json');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { assertUnresolvedProduct } = require('../../lib/_unresolved-product.js');

// Mock config matching the @omega.js/backend template
const MOCK_CONFIG = {
  payment: {
    currency: 'USD',
    products: [
      { id: 'basic', name: 'Basic', type: 'subscription', limits: { requests: 100 } },
      {
        id: 'pro', name: 'Pro', type: 'subscription',
        unitAmount: { monthly: 499, annually: 4999 },
        chargebee: {
          itemId: 'somiibo-pro',
          legacyPlanIds: ['somiibo-premium-monthly-1', 'somiibo-premium-annually-1'],
        },
      },
      {
        id: 'plus', name: 'Plus', type: 'subscription',
        unitAmount: { monthly: 299, annually: 2999 },
        chargebee: {
          itemId: 'somiibo-plus',
          legacyPlanIds: [],
        },
      },
    ],
  },
};

/**
 * A subscription the config sells, transformed: a case about anything but the
 * product gets pro's legacy plan unless it names its own, since one naming no
 * product is refused (the refusal cases call the library directly)
 */
function toUnifiedSubscription(rawSubscription, options) {
  return Chargebee.toUnifiedSubscription({ plan_id: 'somiibo-premium-monthly-1', ...rawSubscription }, { config: MOCK_CONFIG, ...options });
}

describe('Chargebee toUnifiedSubscription() transformation', () => {
  // ─── Status mapping ───
  test('status-active', async () => {
    const result = toUnifiedSubscription({ status: 'active' });
    assert.strictEqual(result.status, 'active', 'Chargebee active → unified active');
  });

  test('status-in-trial', async () => {
    const result = toUnifiedSubscription({ status: 'in_trial', trial_start: 1000, trial_end: 2000 });
    assert.strictEqual(result.status, 'active', 'Chargebee in_trial → unified active');
  });

  test('status-non-renewing', async () => {
    const result = toUnifiedSubscription({ status: 'non_renewing' });
    assert.strictEqual(result.status, 'active', 'Chargebee non_renewing → unified active');
  });

  test('status-future', async () => {
    const result = toUnifiedSubscription({ status: 'future' });
    assert.strictEqual(result.status, 'active', 'Chargebee future → unified active');
  });

  test('status-paused', async () => {
    const result = toUnifiedSubscription({ status: 'paused' });
    assert.strictEqual(result.status, 'suspended', 'Chargebee paused → unified suspended');
  });

  test('status-cancelled', async () => {
    const result = toUnifiedSubscription({ status: 'cancelled' });
    assert.strictEqual(result.status, 'cancelled', 'Chargebee cancelled → unified cancelled');
  });

  test('status-transferred', async () => {
    const result = toUnifiedSubscription({ status: 'transferred' });
    assert.strictEqual(result.status, 'cancelled', 'Chargebee transferred → unified cancelled');
  });

  test('status-unknown-defaults-to-cancelled', async () => {
    const result = toUnifiedSubscription({ status: 'some_future_status' });
    assert.strictEqual(result.status, 'cancelled', 'Unknown status → cancelled');
  });

  // ─── Product resolution (Items model) ───
  test('product-resolves-from-item-price-id', async () => {
    const result = toUnifiedSubscription({
      subscription_items: [{ item_price_id: 'somiibo-pro-monthly' }],
    });
    assert.strictEqual(result.product.id, 'pro', 'Should resolve to pro');
    assert.strictEqual(result.product.name, 'Pro', 'Should have correct name');
  });

  test('product-resolves-plus-from-item-price-id', async () => {
    const result = toUnifiedSubscription({
      subscription_items: [{ item_price_id: 'somiibo-plus-annually' }],
    });
    assert.strictEqual(result.product.id, 'plus', 'Should resolve to plus');
    assert.strictEqual(result.product.name, 'Plus', 'Should have correct name');
  });

  test('an-item-whose-id-begins-with-another-items-id-is-its-own-product', async () => {
    const config = {
      payment: {
        currency: 'USD',
        products: [
          { id: 'pro', name: 'Pro', type: 'subscription', unitAmount: { monthly: 999 }, chargebee: { itemId: 'pro' } },
          { id: 'pro-plus', name: 'Pro Plus', type: 'subscription', unitAmount: { monthly: 1999 }, chargebee: { itemId: 'pro-plus' } },
        ],
      },
    };
    const boughtBy = (itemPriceId) => toUnifiedSubscription({ subscription_items: [{ item_price_id: itemPriceId }] }, { config }).product.id;

    assert.strictEqual(boughtBy('pro-plus-monthly'), 'pro-plus', 'though `pro` stands first and begins it');
    assert.strictEqual(boughtBy('pro-plus-monthly-eur'), 'pro-plus', 'in another currency too');
    assert.strictEqual(boughtBy('pro-monthly'), 'pro');
    assert.strictEqual(boughtBy('pro-monthly-eur'), 'pro');
  });

  // ─── Product resolution (Legacy Plans model) ───
  test('product-resolves-from-legacy-plan-id', async () => {
    const result = toUnifiedSubscription({
      plan_id: 'somiibo-premium-monthly-1',
    });
    assert.strictEqual(result.product.id, 'pro', 'Legacy plan → pro');
    assert.strictEqual(result.product.name, 'Pro', 'Legacy plan → Pro name');
  });

  test('product-resolves-from-legacy-annual-plan-id', async () => {
    const result = toUnifiedSubscription({
      plan_id: 'somiibo-premium-annually-1',
    });
    assert.strictEqual(result.product.id, 'pro', 'Legacy annual plan → pro');
  });

  test('an-unmatched-item-price-and-plan-is-refused-never-made-basic', async () => {
    assertUnresolvedProduct(() => {
      return Chargebee.toUnifiedSubscription({
        id: 'sub_cb_unmatched',
        status: 'active',
        subscription_items: [{ item_price_id: 'unknown-product-monthly' }],
        plan_id: 'unknown-legacy-plan-1',
      }, { config: MOCK_CONFIG });
    }, { resourceId: 'sub_cb_unmatched', named: 'unknown-product-monthly' });
  });

  test('a-subscription-naming-no-product-is-refused', async () => {
    assertUnresolvedProduct(() => {
      return Chargebee.toUnifiedSubscription({ id: 'sub_cb_no_product', status: 'active' }, { config: MOCK_CONFIG });
    }, { resourceId: 'sub_cb_no_product', named: 'no product' });
  });

  test('a-config-with-no-products-refuses-the-subscription', async () => {
    assertUnresolvedProduct(() => {
      return Chargebee.toUnifiedSubscription({
        id: 'sub_cb_no_catalog',
        status: 'active',
        subscription_items: [{ item_price_id: 'somiibo-pro-monthly' }],
      }, { config: { payment: {} } });
    }, { resourceId: 'sub_cb_no_catalog', named: 'somiibo-pro-monthly' });
  });

  // ─── Frequency resolution ───
  test('frequency-monthly-from-item-price-id', async () => {
    const result = toUnifiedSubscription({
      subscription_items: [{ item_price_id: 'somiibo-pro-monthly' }],
    });
    assert.strictEqual(result.payment.frequency, 'monthly', 'item_price_id suffix monthly → monthly');
  });

  test('frequency-annually-from-item-price-id', async () => {
    const result = toUnifiedSubscription({
      subscription_items: [{ item_price_id: 'somiibo-pro-annually' }],
    });
    assert.strictEqual(result.payment.frequency, 'annually', 'item_price_id suffix annually → annually');
  });

  test('frequency-weekly-from-item-price-id', async () => {
    const result = toUnifiedSubscription({
      subscription_items: [{ item_price_id: 'somiibo-pro-weekly' }],
    });
    assert.strictEqual(result.payment.frequency, 'weekly', 'item_price_id suffix weekly → weekly');
  });

  test('frequency-daily-from-item-price-id', async () => {
    const result = toUnifiedSubscription({
      subscription_items: [{ item_price_id: 'somiibo-pro-daily' }],
    });
    assert.strictEqual(result.payment.frequency, 'daily', 'item_price_id suffix daily → daily');
  });

  test('frequency-from-legacy-billing-period-unit', async () => {
    const result = toUnifiedSubscription({ billing_period_unit: 'month' });
    assert.strictEqual(result.payment.frequency, 'monthly', 'Legacy month → monthly');
  });

  test('frequency-year-from-legacy', async () => {
    const result = toUnifiedSubscription({ billing_period_unit: 'year' });
    assert.strictEqual(result.payment.frequency, 'annually', 'Legacy year → annually');
  });

  test('frequency-null-when-missing', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.payment.frequency, null, 'Missing → null');
  });

  test('frequency-unknown-legacy-unit-throws-naming-the-subscription', async () => {
    assert.throws(
      () => toUnifiedSubscription({ id: 'sub_test_quarter', billing_period_unit: 'quarter' }),
      (e) => {
        assert.strictEqual(e.message, 'Chargebee subscription "sub_test_quarter": Unknown billing unit "quarter"');
        assert.strictEqual(e.cause.message, 'Unknown billing unit "quarter"');
        return true;
      },
      'a billing period unit the table lacks is refused, never read as no cadence',
    );
  });

  test('a-price-in-another-currency-names-the-same-product-and-cadence', async () => {
    const result = toUnifiedSubscription({
      subscription_items: [{ item_price_id: 'somiibo-plus-monthly-eur' }],
    });
    assert.strictEqual(result.product.id, 'plus', 'The currency behind the cadence names no other product');
    assert.strictEqual(result.payment.frequency, 'monthly', 'and hides no cadence');
  });

  // ─── Price resolution ───
  test('the-price-is-the-items-own-never-todays-config', async () => {
    const result = toUnifiedSubscription({
      subscription_items: [{ item_price_id: 'somiibo-pro-monthly', unit_price: 399 }],
      currency_code: 'USD',
    }, { config: { payment: { ...MOCK_CONFIG.payment, currency: 'EUR' } } });

    assert.strictEqual(result.payment.unitAmount, 399, 'What the item bills, not the 4.99 it is sold at now');
    assert.strictEqual(result.payment.currency, 'USD', 'In the currency it was bought in, not the one sold in now');
  });

  test('an-old-plans-price-is-its-own', async () => {
    const result = toUnifiedSubscription(FIXTURE_LEGACY);

    assert.strictEqual(result.payment.unitAmount, 1995, 'The plan\'s own plan_unit_price, not the config\'s 4.99');
    assert.strictEqual(result.payment.currency, 'USD');
  });

  test('a-subscription-that-names-no-price-gets-the-configs', async () => {
    const result = toUnifiedSubscription({
      subscription_items: [{ item_price_id: 'somiibo-pro-monthly' }],
    });
    assert.strictEqual(result.payment.unitAmount, 499, 'Price should match config for pro/monthly');
    assert.strictEqual(result.payment.currency, 'USD', 'And the currency beside it');
  });

  // ─── Trial resolution ───
  test('trial-claimed-when-both-dates-present', async () => {
    const result = toUnifiedSubscription({ trial_start: 1700000000, trial_end: 1701209600 });
    assert.strictEqual(result.trial.claimed, true, 'Both trial dates → claimed');
    assert.ok(result.trial.expires.timestampUNIX > 0, 'Trial expires should be set');
  });

  test('trial-not-claimed-when-no-dates', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.trial.claimed, false, 'No trial dates → not claimed');
  });

  test('trial-not-claimed-when-only-start', async () => {
    const result = toUnifiedSubscription({ trial_start: 1700000000 });
    assert.strictEqual(result.trial.claimed, false, 'Only trial_start → not claimed');
  });

  // ─── Cancellation resolution ───
  test('cancellation-pending-when-non-renewing', async () => {
    const futureTimestamp = Math.floor(Date.now() / 1000) + 86400 * 30;
    const result = toUnifiedSubscription({
      status: 'non_renewing',
      current_term_end: futureTimestamp,
    });
    assert.strictEqual(result.cancellation.pending, true, 'non_renewing → pending');
    assert.ok(result.cancellation.date.timestampUNIX > 0, 'Should have cancellation date');
  });

  test('cancellation-completed-when-cancelled', async () => {
    const pastTimestamp = Math.floor(Date.now() / 1000) - 86400;
    const result = toUnifiedSubscription({
      status: 'cancelled',
      cancelled_at: pastTimestamp,
    });
    assert.strictEqual(result.cancellation.pending, false, 'cancelled → not pending');
    assert.ok(result.cancellation.date.timestampUNIX > 0, 'Should have cancellation date');
  });

  test('cancellation-none', async () => {
    const result = toUnifiedSubscription({ status: 'active' });
    assert.strictEqual(result.cancellation.pending, false, 'No cancellation → not pending');
  });

  // ─── Expiration and start date ───
  test('expires-from-current-term-end', async () => {
    const futureTimestamp = Math.floor(Date.now() / 1000) + 86400 * 30;
    const result = toUnifiedSubscription({ current_term_end: futureTimestamp });
    assert.ok(result.expires.timestampUNIX > 0, 'Should have expiration');
  });

  test('expires-defaults-to-epoch-when-missing', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.expires.timestampUNIX, 0, 'Missing current_term_end → epoch');
  });

  // Chargebee names no term before the first one that is paid for, so a trial's last day is its end, also when
  // it is yet to begin or set to end. A term that is missing from a paid plan is a hole in what it sent
  const OLD_TRIAL = { trial_start: 1695000000, trial_end: 1696000000 };
  for (const [what, raw, { lastDay, inTrial, endsOn = 0 }] of [
    ['a-trial-expires-with-its-trial', FIXTURE_TRIAL, { lastDay: FIXTURE_TRIAL.trial_end, inTrial: true }],
    ['a-trial-that-is-yet-to-begin-does-too', { ...FIXTURE_TRIAL, status: 'future' }, { lastDay: FIXTURE_TRIAL.trial_end, inTrial: true }],
    ['a-trial-that-is-set-to-end-does-too', { ...FIXTURE_TRIAL, status: 'non_renewing' }, { lastDay: FIXTURE_TRIAL.trial_end, inTrial: true, endsOn: FIXTURE_TRIAL.trial_end }],
    ['a-plan-paid-after-its-trial-expires-with-its-term', { ...FIXTURE_ACTIVE, ...OLD_TRIAL }, { lastDay: FIXTURE_ACTIVE.current_term_end, inTrial: false }],
    ['a-plan-paid-after-its-trial-that-is-set-to-end-does-too', { ...FIXTURE_NON_RENEWING, ...OLD_TRIAL }, { lastDay: FIXTURE_NON_RENEWING.current_term_end, inTrial: false, endsOn: FIXTURE_NON_RENEWING.current_term_end }],
    ['a-plan-paid-after-its-trial-whose-term-is-missing-is-not-back-in-the-trial', { ...FIXTURE_ACTIVE, ...OLD_TRIAL, current_term_end: undefined }, { lastDay: 0, inTrial: false }],
  ]) {
    test(what, async () => {
      const unified = toUnifiedSubscription(raw);

      assert.deepStrictEqual([unified.expires.timestampUNIX, isTrialing(unified), unified.cancellation.date.timestampUNIX], [lastDay, inTrial, endsOn]);
    });
  }

  test('start-date-from-started-at', async () => {
    const startTimestamp = Math.floor(Date.now() / 1000) - 86400 * 30;
    const result = toUnifiedSubscription({ started_at: startTimestamp });
    assert.ok(result.payment.startDate.timestampUNIX > 0, 'Should have start date');
  });

  test('start-date-fallback-to-created-at', async () => {
    const createTimestamp = Math.floor(Date.now() / 1000) - 86400 * 60;
    const result = toUnifiedSubscription({ created_at: createTimestamp });
    assert.ok(result.payment.startDate.timestampUNIX > 0, 'Should use created_at as fallback');
  });

  test('start-date-defaults-to-epoch-when-missing', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.payment.startDate.timestampUNIX, 0, 'Missing start dates → epoch');
  });

  // ─── Payment metadata ───
  test('payment-provider-always-chargebee', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.payment.provider, 'chargebee', 'Provider should always be chargebee');
  });

  test('payment-resource-id-from-subscription-id', async () => {
    const result = toUnifiedSubscription({ id: 'sub_abc123' });
    assert.strictEqual(result.payment.resourceId, 'sub_abc123', 'resourceId should be subscription ID');
  });

  test('payment-order-id-from-meta-data', async () => {
    const result = toUnifiedSubscription({ meta_data: '{"orderId":"1234-5678-9012"}' });
    assert.strictEqual(result.payment.orderId, '1234-5678-9012', 'orderId should come from meta_data');
  });

  test('payment-order-id-from-cf-clientorderid-legacy', async () => {
    const result = toUnifiedSubscription({ cf_clientorderid: '1600000000000-0001' });
    assert.strictEqual(result.payment.orderId, '1600000000000-0001', 'orderId should come from cf_clientorderid');
  });

  test('payment-order-id-null-when-missing', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.payment.orderId, null, 'Missing metadata → null orderId');
  });

  test('payment-event-metadata-passed-through', async () => {
    const result = toUnifiedSubscription({}, { eventName: 'subscription_created', eventId: 'ev_123' });
    assert.strictEqual(result.payment.updatedBy.event.name, 'subscription_created', 'Event name passed through');
    assert.strictEqual(result.payment.updatedBy.event.id, 'ev_123', 'Event ID passed through');
  });

  // ─── UID extraction ───
  test('uid-from-meta-data', async () => {
    const resource = { meta_data: '{"uid":"test-user-123","orderId":"1234-5678-9012"}' };
    assert.strictEqual(Chargebee.getUid(resource), 'test-user-123', 'UID from meta_data');
  });

  test('uid-from-cf-uid-legacy', async () => {
    const resource = { cf_uid: 'legacy-user-456' };
    assert.strictEqual(Chargebee.getUid(resource), 'legacy-user-456', 'UID from cf_uid');
  });

  test('uid-null-when-missing', async () => {
    assert.strictEqual(Chargebee.getUid({}), null, 'No metadata → null');
  });

  // ─── Full unified shape ───
  test('full-active-subscription-shape', async () => {
    const now = Math.floor(Date.now() / 1000);
    const result = toUnifiedSubscription({
      id: 'sub_full_test',
      status: 'active',
      subscription_items: [{ item_price_id: 'somiibo-pro-monthly' }],
      current_term_end: now + 86400 * 30,
      started_at: now - 86400 * 60,
      meta_data: '{"uid":"full-test-uid","orderId":"9999-8888-7777"}',
    }, { eventName: 'subscription_changed', eventId: 'ev_full' });

    assert.ok(result.product, 'Should have product');
    assert.ok(result.status, 'Should have status');
    assert.ok(result.expires, 'Should have expires');
    assert.ok(result.trial, 'Should have trial');
    assert.ok(result.cancellation, 'Should have cancellation');
    assert.ok(result.payment, 'Should have payment');

    assert.strictEqual(result.product.id, 'pro', 'Product should be pro');
    assert.strictEqual(result.status, 'active', 'Status should be active');
    assert.strictEqual(result.trial.claimed, false, 'Trial should not be claimed');
    assert.strictEqual(result.cancellation.pending, false, 'Should not be pending cancellation');
    assert.strictEqual(result.payment.provider, 'chargebee', 'Provider should be chargebee');
    assert.strictEqual(result.payment.resourceId, 'sub_full_test', 'Resource ID should match');
    assert.strictEqual(result.payment.frequency, 'monthly', 'Frequency should be monthly');
    assert.strictEqual(result.payment.orderId, '9999-8888-7777', 'Order ID from meta_data');
    assert.strictEqual(result.payment.updatedBy.event.name, 'subscription_changed', 'Event name should match');
  });

  test('empty-subscription-gets-safe-defaults', async () => {
    const result = toUnifiedSubscription({});

    assert.strictEqual(result.product.id, 'pro', 'A subscription naming only its plan → that plan\'s product');
    assert.strictEqual(result.status, 'cancelled', 'Empty → cancelled (no status field)');
    assert.strictEqual(result.trial.claimed, false, 'Empty → trial not claimed');
    assert.strictEqual(result.cancellation.pending, false, 'Empty → not pending');
    assert.strictEqual(result.payment.provider, 'chargebee', 'Empty → still chargebee');
    assert.strictEqual(result.payment.orderId, null, 'Empty → null orderId');
    assert.strictEqual(result.payment.resourceId, null, 'Empty → null resourceId');
    assert.strictEqual(result.payment.frequency, null, 'Empty → null frequency');
  });

  // ─── Real fixtures ───
  test('fixture-active-status', async () => {
    const result = toUnifiedSubscription(FIXTURE_ACTIVE);
    assert.strictEqual(result.status, 'active', 'Active fixture → active');
    assert.strictEqual(result.payment.provider, 'chargebee', 'Provider is chargebee');
    assert.strictEqual(result.payment.resourceId, FIXTURE_ACTIVE.id, 'resourceId matches fixture');
  });

  test('fixture-active-product-resolves', async () => {
    const result = toUnifiedSubscription(FIXTURE_ACTIVE);
    assert.strictEqual(result.product.id, 'pro', 'somiibo-pro-monthly → pro');
    assert.strictEqual(result.payment.frequency, 'monthly', 'Active fixture → monthly');
  });

  test('fixture-active-metadata', async () => {
    const result = toUnifiedSubscription(FIXTURE_ACTIVE);
    assert.strictEqual(result.payment.orderId, '1234-5678-9012', 'Order ID from meta_data');
  });

  test('fixture-cancelled-status', async () => {
    const result = toUnifiedSubscription(FIXTURE_CANCELLED);
    assert.strictEqual(result.status, 'cancelled', 'Cancelled fixture → cancelled');
    assert.strictEqual(result.cancellation.pending, false, 'Not pending: already cancelled');
    assert.ok(result.cancellation.date.timestampUNIX > 0, 'Should have cancellation date');
  });

  test('fixture-trial-status', async () => {
    const result = toUnifiedSubscription(FIXTURE_TRIAL);
    assert.strictEqual(result.status, 'active', 'Trial fixture → active');
    assert.strictEqual(result.trial.claimed, true, 'Trial → claimed');
    assert.ok(result.trial.expires.timestampUNIX > 0, 'Trial expiration should be set');
  });

  test('fixture-non-renewing-status', async () => {
    const result = toUnifiedSubscription(FIXTURE_NON_RENEWING);
    assert.strictEqual(result.status, 'active', 'Non-renewing fixture → active');
    assert.strictEqual(result.cancellation.pending, true, 'Non-renewing → pending cancellation');
  });

  test('fixture-paused-status', async () => {
    const result = toUnifiedSubscription(FIXTURE_PAUSED);
    assert.strictEqual(result.status, 'suspended', 'Paused fixture → suspended');
  });

  test('fixture-legacy-plan-resolves', async () => {
    const result = toUnifiedSubscription(FIXTURE_LEGACY);
    assert.strictEqual(result.product.id, 'pro', 'Legacy plan → pro via legacyPlanIds');
    assert.strictEqual(result.payment.frequency, 'monthly', 'Legacy billing_period_unit month → monthly');
    assert.strictEqual(result.payment.orderId, '1600000000000-0001', 'Legacy cf_clientorderid → orderId');
    assert.strictEqual(result.status, 'active', 'Legacy active → active');
  });

  test('fixture-all-have-unified-shape', async () => {
    const fixtures = [FIXTURE_ACTIVE, FIXTURE_CANCELLED, FIXTURE_TRIAL, FIXTURE_NON_RENEWING, FIXTURE_PAUSED, FIXTURE_LEGACY];
    const names = ['active', 'cancelled', 'trial', 'non-renewing', 'paused', 'legacy'];

    for (let i = 0; i < fixtures.length; i++) {
      const result = toUnifiedSubscription(fixtures[i]);
      const label = names[i];

      assert.ok(result.product, `${label}: should have product`);
      assert.ok(result.product.id, `${label}: should have product.id`);
      assert.ok(result.product.name, `${label}: should have product.name`);
      assert.strictEqual(typeof result.status, 'string', `${label}: status should be string`);
      assert.ok(result.expires, `${label}: should have expires`);
      assert.ok(result.trial, `${label}: should have trial`);
      assert.ok(result.cancellation, `${label}: should have cancellation`);
      assert.ok(result.payment, `${label}: should have payment`);
      assert.strictEqual(result.payment.provider, 'chargebee', `${label}: provider should be chargebee`);
      assert.ok(result.payment.updatedBy, `${label}: should have updatedBy`);
      assert.ok(result.payment.updatedBy.date, `${label}: should have updatedBy.date`);
    }
  });

  // ─── Combination / edge-case scenarios ───
  test('combo-trial-with-non-renewing', async () => {
    const now = Math.floor(Date.now() / 1000);
    const result = toUnifiedSubscription({
      id: 'sub_trial_cancel',
      status: 'non_renewing',
      trial_start: now - 86400 * 3,
      trial_end: now + 86400 * 11,
      started_at: now - 86400 * 3,
      subscription_items: [{ item_price_id: 'somiibo-pro-monthly' }],
    });

    assert.strictEqual(result.status, 'active', 'Non-renewing + trial → still active');
    assert.strictEqual(result.trial.claimed, true, 'Trial should be claimed');
    assert.strictEqual(result.cancellation.pending, true, 'Cancel should be pending');
  });

  test('combo-meta-data-overrides-cf-fields', async () => {
    const result = toUnifiedSubscription({
      meta_data: '{"uid":"new-uid","orderId":"new-order"}',
      cf_clientorderid: 'old-order',
      cf_uid: 'old-uid',
    });

    assert.strictEqual(result.payment.orderId, 'new-order', 'meta_data orderId takes priority');
    assert.strictEqual(Chargebee.getUid({
      meta_data: '{"uid":"new-uid"}',
      cf_uid: 'old-uid',
    }), 'new-uid', 'meta_data uid takes priority');
  });

  test('combo-items-model-overrides-legacy-plan', async () => {
    const result = toUnifiedSubscription({
      subscription_items: [{ item_price_id: 'somiibo-plus-monthly' }],
      plan_id: 'somiibo-premium-monthly-1',
      billing_period_unit: 'year',
    });

    assert.strictEqual(result.product.id, 'plus', 'Items model product takes priority over legacy');
    assert.strictEqual(result.payment.frequency, 'monthly', 'Items model frequency takes priority over legacy billing_period_unit');
  });
});
