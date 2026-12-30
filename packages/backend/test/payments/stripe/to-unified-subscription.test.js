/**
 * Test: Stripe toUnifiedSubscription()
 * Unit tests for the Stripe library's raw subscription → unified subscription transformation
 *
 * Tests the pure function directly — no emulator, no Firestore, no HTTP
 */
const Stripe = require('../../../dist/omega/libraries/payment/providers/stripe.js');

// Real Stripe CLI fixtures (generated via `stripe trigger`)
const FIXTURE_ACTIVE = require('../../fixtures/stripe/subscription-active.json');
const FIXTURE_CANCELED = require('../../fixtures/stripe/subscription-canceled.json');
const FIXTURE_TRIALING = require('../../fixtures/stripe/subscription-trialing.json');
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
        id: 'plus', name: 'Plus', type: 'subscription',
        unitAmount: { monthly: 999, annually: 9999 },
        stripe: { productId: 'prod_plus' },
      },
      {
        id: 'pro', name: 'Pro', type: 'subscription',
        unitAmount: { monthly: 2999, annually: 29999 },
        stripe: { productId: 'prod_pro', legacyProductIds: ['prod_pro_old'] },
      },
    ],
  },
};

// The real fixtures' Stripe products, sold here as plus's earlier products
const FIXTURE_CONFIG = {
  payment: {
    ...MOCK_CONFIG.payment,
    products: MOCK_CONFIG.payment.products.map((product) => {
      return product.id === 'plus'
        ? { ...product, stripe: { ...product.stripe, legacyProductIds: [FIXTURE_ACTIVE, FIXTURE_CANCELED, FIXTURE_TRIALING].map((fixture) => fixture.items.data[0].price.product) } }
        : product;
    }),
  },
};

/**
 * A subscription the config sells, transformed: a case about anything but the
 * product gets plus's item unless it brings its own, since one naming no
 * product is refused (the refusal cases call the library directly)
 */
function toUnifiedSubscription(rawSubscription, options) {
  return Stripe.toUnifiedSubscription({ ...item(), ...rawSubscription }, { config: MOCK_CONFIG, ...options });
}

/** A real fixture, transformed against the config that sells its product */
function toUnifiedFixture(fixture) {
  return Stripe.toUnifiedSubscription(fixture, { config: FIXTURE_CONFIG });
}

/**
 * The subscription's `items`, holding one item: in the stated API version the item is
 * where a subscription's period and price live, and the subscription names neither
 */
function item({ product = 'prod_plus', interval, start, end, unitAmount, currency } = {}) {
  return {
    items: {
      object: 'list',
      data: [{
        ...(start !== undefined ? { current_period_start: start } : {}),
        ...(end !== undefined ? { current_period_end: end } : {}),
        price: { product: product, recurring: interval ? { interval: interval } : null, unit_amount: unitAmount, currency: currency },
      }],
    },
  };
}

describe('Stripe toUnifiedSubscription() transformation', () => {
  // ─── Status mapping ───
  test('status-active', async () => {
    const result = toUnifiedSubscription({ status: 'active' });
    assert.strictEqual(result.status, 'active', 'Stripe active → unified active');
  });

  test('status-trialing', async () => {
    const result = toUnifiedSubscription({ status: 'trialing', trial_start: 1000, trial_end: 2000 });
    assert.strictEqual(result.status, 'active', 'Stripe trialing → unified active');
  });

  test('status-past-due', async () => {
    const result = toUnifiedSubscription({ status: 'past_due' });
    assert.strictEqual(result.status, 'suspended', 'Stripe past_due → unified suspended');
  });

  test('status-unpaid', async () => {
    const result = toUnifiedSubscription({ status: 'unpaid' });
    assert.strictEqual(result.status, 'suspended', 'Stripe unpaid → unified suspended');
  });

  test('status-canceled', async () => {
    const result = toUnifiedSubscription({ status: 'canceled' });
    assert.strictEqual(result.status, 'cancelled', 'Stripe canceled → unified cancelled');
  });

  test('status-incomplete', async () => {
    const result = toUnifiedSubscription({ status: 'incomplete' });
    assert.strictEqual(result.status, 'cancelled', 'Stripe incomplete → unified cancelled');
  });

  test('status-incomplete-expired', async () => {
    const result = toUnifiedSubscription({ status: 'incomplete_expired' });
    assert.strictEqual(result.status, 'cancelled', 'Stripe incomplete_expired → unified cancelled');
  });

  test('status-unknown-defaults-to-cancelled', async () => {
    const result = toUnifiedSubscription({ status: 'some_future_status' });
    assert.strictEqual(result.status, 'cancelled', 'Unknown status → cancelled');
  });

  // ─── The item: period and price ───
  test('reads-the-period-and-the-price-off-its-item', async () => {
    const now = Math.floor(Date.now() / 1000);
    const result = toUnifiedSubscription({ status: 'active', ...item({ product: 'prod_plus', interval: 'month', start: now, end: now + 86400 * 30 }) });

    assert.strictEqual(result.expires.timestampUNIX, now + 86400 * 30, 'The end date is the item\'s period end');
    assert.strictEqual(result.payment.frequency, 'monthly', 'The frequency is the item\'s price\'s interval');
    assert.strictEqual(result.product.id, 'plus', 'The product is the item\'s price\'s product');
  });

  test('the-price-is-the-items-own-never-todays-config', async () => {
    const result = toUnifiedSubscription(
      { status: 'active', ...item({ interval: 'month', unitAmount: 799, currency: 'usd' }) },
      { config: { payment: { ...MOCK_CONFIG.payment, currency: 'EUR' } } },
    );

    assert.strictEqual(result.payment.unitAmount, 799, 'What Stripe bills, not the 9.99 it is sold at now');
    assert.strictEqual(result.payment.currency, 'USD', 'In the currency it was bought in, not the one sold in now');
  });

  test('a-price-that-names-no-single-amount-gets-the-configs', async () => {
    // A price in tiers, made by hand at Stripe: a currency and no `unit_amount`
    const result = toUnifiedSubscription(
      { status: 'active', ...item({ interval: 'month', unitAmount: null, currency: 'usd' }) },
      { config: { payment: { ...MOCK_CONFIG.payment, currency: 'EUR' } } },
    );

    assert.strictEqual(result.payment.unitAmount, 999, 'The config\'s number');
    assert.strictEqual(result.payment.currency, 'EUR', 'With the config\'s own currency, never the other one\'s');
  });

  // ─── Product resolution ───
  test('product-resolves-pro-from-the-item-price', async () => {
    const result = toUnifiedSubscription(item({ product: 'prod_pro' }));
    assert.strictEqual(result.product.id, 'pro', 'Should resolve to pro');
    assert.strictEqual(result.product.name, 'Pro', 'Should have correct name');
  });

  test('product-resolves-legacy-product-id', async () => {
    const result = toUnifiedSubscription(item({ product: 'prod_pro_old' }));
    assert.strictEqual(result.product.id, 'pro', 'Legacy product ID → pro');
    assert.strictEqual(result.product.name, 'Pro', 'Legacy product ID → Pro name');
  });

  test('an-unmatched-product-is-refused-never-made-basic', async () => {
    assertUnresolvedProduct(() => {
      return Stripe.toUnifiedSubscription({ id: 'sub_unmatched', status: 'active', ...item({ product: 'prod_nonexistent' }) }, { config: MOCK_CONFIG });
    }, { resourceId: 'sub_unmatched', named: 'prod_nonexistent' });
  });

  test('a-subscription-naming-no-product-is-refused', async () => {
    assertUnresolvedProduct(() => {
      return Stripe.toUnifiedSubscription({ id: 'sub_no_product', status: 'active', ...item({ product: null }) }, { config: MOCK_CONFIG });
    }, { resourceId: 'sub_no_product', named: 'no product' });

    assertUnresolvedProduct(() => {
      return Stripe.toUnifiedSubscription({ id: 'sub_no_item', status: 'active' }, { config: MOCK_CONFIG });
    }, { resourceId: 'sub_no_item', named: 'no product' });
  });

  test('a-test-sentinel-for-an-unsold-id-is-refused', async () => {
    assertUnresolvedProduct(() => {
      return Stripe.toUnifiedSubscription({ id: 'sub_stale_test', status: 'trialing', ...item({ product: '_test_retired-plan' }) }, { config: MOCK_CONFIG });
    }, { resourceId: 'sub_stale_test', named: '_test_retired-plan' });
  });

  test('a-config-with-no-products-refuses-the-subscription', async () => {
    assertUnresolvedProduct(() => {
      return Stripe.toUnifiedSubscription({ id: 'sub_no_catalog', status: 'active', ...item({ product: 'prod_plus' }) }, { config: { payment: {} } });
    }, { resourceId: 'sub_no_catalog', named: 'prod_plus' });
  });

  // ─── Frequency resolution ───
  test('frequency-year', async () => {
    const result = toUnifiedSubscription(item({ interval: 'year' }));
    assert.strictEqual(result.payment.frequency, 'annually', 'year → annually');
  });

  test('frequency-week', async () => {
    const result = toUnifiedSubscription(item({ interval: 'week' }));
    assert.strictEqual(result.payment.frequency, 'weekly', 'week → weekly');
  });

  test('frequency-day', async () => {
    const result = toUnifiedSubscription(item({ interval: 'day' }));
    assert.strictEqual(result.payment.frequency, 'daily', 'day → daily');
  });

  test('frequency-null-when-missing', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.payment.frequency, null, 'Missing interval → null');
  });

  test('frequency-unknown-interval-throws-naming-the-subscription', async () => {
    assert.throws(
      () => toUnifiedSubscription({ id: 'sub_test_quarter', ...item({ interval: 'quarter' }) }),
      (e) => {
        assert.strictEqual(e.message, 'Stripe subscription "sub_test_quarter": Unknown billing unit "quarter"');
        assert.strictEqual(e.cause.message, 'Unknown billing unit "quarter"');
        return true;
      },
      'an interval the table lacks is refused, never read as no cadence',
    );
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

  test('trial-not-claimed-when-null-dates', async () => {
    const result = toUnifiedSubscription({ trial_start: null, trial_end: null });
    assert.strictEqual(result.trial.claimed, false, 'Null trial dates → not claimed');
  });

  // ─── Cancellation resolution ───
  test('cancellation-pending-when-cancel-at-period-end', async () => {
    const futureTimestamp = Math.floor(Date.now() / 1000) + 86400 * 30;
    const result = toUnifiedSubscription({
      cancel_at_period_end: true,
      cancel_at: futureTimestamp,
      ...item({ end: futureTimestamp }),
    });
    assert.strictEqual(result.cancellation.pending, true, 'cancel_at_period_end → pending');
    assert.ok(result.cancellation.date.timestampUNIX > 0, 'Should have cancellation date');
  });

  test('cancellation-pending-uses-period-end-when-no-cancel-at', async () => {
    const futureTimestamp = Math.floor(Date.now() / 1000) + 86400 * 30;
    const result = toUnifiedSubscription({
      cancel_at_period_end: true,
      ...item({ end: futureTimestamp }),
    });
    assert.strictEqual(result.cancellation.pending, true, 'Should be pending');
  });

  // A plan can be ended by a date alone, with no word about the period: it is over unless a charge still comes before it
  const TERM_END = Math.floor(Date.now() / 1000) + (86400 * 30);
  for (const [when, cancelAt, pending] of [
    ['on-the-last-day-of-the-paid-period', TERM_END, true],
    ['before-that-day', TERM_END - (86400 * 10), true],
    ['after-that-day-when-a-charge-still-comes', TERM_END + (86400 * 10), false],
  ]) {
    test(`cancellation-${pending ? 'pending' : 'none'}-when-stripe-ends-it-${when}`, async () => {
      const { status, cancellation } = toUnifiedSubscription({ status: 'active', cancel_at_period_end: false, cancel_at: cancelAt, ...item({ end: TERM_END }) });

      assert.deepStrictEqual([status, cancellation.pending], ['active', pending]);
      if (pending) assert.strictEqual(cancellation.date.timestampUNIX, cancelAt);
    });
  }

  test('cancellation-already-cancelled', async () => {
    const pastTimestamp = Math.floor(Date.now() / 1000) - 86400;
    const result = toUnifiedSubscription({
      cancel_at_period_end: false,
      canceled_at: pastTimestamp,
    });
    assert.strictEqual(result.cancellation.pending, false, 'Already cancelled → not pending');
    assert.ok(result.cancellation.date.timestampUNIX > 0, 'Should have cancellation date');
  });

  test('cancellation-none', async () => {
    const result = toUnifiedSubscription({
      cancel_at_period_end: false,
      canceled_at: null,
    });
    assert.strictEqual(result.cancellation.pending, false, 'No cancellation → not pending');
  });

  // ─── Expiration and start date ───
  test('expires-defaults-to-epoch-when-missing', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.expires.timestampUNIX, 0, 'Missing period_end → epoch');
  });

  test('start-date-from-raw', async () => {
    const startTimestamp = Math.floor(Date.now() / 1000) - 86400 * 30;
    const result = toUnifiedSubscription({ start_date: startTimestamp });
    assert.ok(result.payment.startDate.timestampUNIX > 0, 'Should have start date');
  });

  test('start-date-defaults-to-epoch-when-missing', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.payment.startDate.timestampUNIX, 0, 'Missing start_date → epoch');
  });

  // ─── Payment metadata ───
  test('payment-provider-always-stripe', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.payment.provider, 'stripe', 'Provider should always be stripe');
  });

  test('payment-resource-id-from-subscription-id', async () => {
    const result = toUnifiedSubscription({ id: 'sub_abc123' });
    assert.strictEqual(result.payment.resourceId, 'sub_abc123', 'resourceId should be subscription ID');
  });

  test('payment-resource-id-null-when-missing', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.payment.resourceId, null, 'Missing ID → null resourceId');
  });

  test('payment-order-id-from-metadata', async () => {
    const result = toUnifiedSubscription({ metadata: { orderId: '1234-5678-9012' } });
    assert.strictEqual(result.payment.orderId, '1234-5678-9012', 'orderId should come from metadata');
  });

  test('payment-order-id-null-when-missing', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.payment.orderId, null, 'Missing metadata → null orderId');
  });

  test('payment-event-metadata-passed-through', async () => {
    const result = toUnifiedSubscription({}, { eventName: 'customer.subscription.created', eventId: 'evt_123' });
    assert.strictEqual(result.payment.updatedBy.event.name, 'customer.subscription.created', 'Event name passed through');
    assert.strictEqual(result.payment.updatedBy.event.id, 'evt_123', 'Event ID passed through');
  });

  test('payment-event-metadata-null-when-missing', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.payment.updatedBy.event.name, null, 'Missing event name → null');
    assert.strictEqual(result.payment.updatedBy.event.id, null, 'Missing event ID → null');
  });

  // ─── Full unified shape ───
  test('full-active-subscription-shape', async () => {
    const now = Math.floor(Date.now() / 1000);
    const result = toUnifiedSubscription({
      id: 'sub_full_test',
      status: 'active',
      ...item({ product: 'prod_pro', interval: 'month', start: now, end: now + 86400 * 30 }),
      start_date: now - 86400 * 60,
      cancel_at_period_end: false,
      canceled_at: null,
      trial_start: null,
      trial_end: null,
    }, { eventName: 'customer.subscription.updated', eventId: 'evt_full' });

    // Verify all top-level keys exist
    assert.ok(result.product, 'Should have product');
    assert.ok(result.status, 'Should have status');
    assert.ok(result.expires, 'Should have expires');
    assert.ok(result.trial, 'Should have trial');
    assert.ok(result.cancellation, 'Should have cancellation');
    assert.ok(result.payment, 'Should have payment');

    // Verify values
    assert.strictEqual(result.product.id, 'pro', 'Product should be pro');
    assert.strictEqual(result.status, 'active', 'Status should be active');
    assert.strictEqual(result.trial.claimed, false, 'Trial should not be claimed');
    assert.strictEqual(result.cancellation.pending, false, 'Should not be pending cancellation');
    assert.strictEqual(result.payment.provider, 'stripe', 'Provider should be stripe');
    assert.strictEqual(result.payment.resourceId, 'sub_full_test', 'Resource ID should match');
    assert.strictEqual(result.payment.frequency, 'monthly', 'Frequency should be monthly');
    assert.strictEqual(result.payment.updatedBy.event.name, 'customer.subscription.updated', 'Event name should match');
  });

  test('empty-subscription-gets-safe-defaults', async () => {
    const result = toUnifiedSubscription({});

    assert.strictEqual(result.product.id, 'plus', 'A subscription naming only its product → that product');
    assert.strictEqual(result.status, 'cancelled', 'Empty → cancelled (no status field)');
    assert.strictEqual(result.trial.claimed, false, 'Empty → trial not claimed');
    assert.strictEqual(result.cancellation.pending, false, 'Empty → not pending');
    assert.strictEqual(result.payment.provider, 'stripe', 'Empty → still stripe');
    assert.strictEqual(result.payment.orderId, null, 'Empty → null orderId');
    assert.strictEqual(result.payment.resourceId, null, 'Empty → null resourceId');
    assert.strictEqual(result.payment.frequency, null, 'Empty → null frequency');
  });

  // ─── Real Stripe fixtures (via `stripe trigger`) ───
  test('fixture-active-status', async () => {
    const result = toUnifiedFixture(FIXTURE_ACTIVE);
    assert.strictEqual(result.status, 'active', 'Real active fixture → active');
    assert.strictEqual(result.payment.provider, 'stripe', 'Provider is stripe');
    assert.strictEqual(result.payment.resourceId, FIXTURE_ACTIVE.id, 'resourceId matches fixture ID');
  });

  test('fixture-active-frequency', async () => {
    const result = toUnifiedFixture(FIXTURE_ACTIVE);
    assert.strictEqual(result.payment.frequency, 'monthly', 'Real active fixture → monthly');
  });

  test('fixture-active-dates', async () => {
    const result = toUnifiedFixture(FIXTURE_ACTIVE);
    assert.ok(result.expires.timestampUNIX > 0, 'Should have real expiration');
    assert.ok(result.payment.startDate.timestampUNIX > 0, 'Should have real start date');
    assert.strictEqual(result.trial.claimed, false, 'No trial on active fixture');
    assert.strictEqual(result.cancellation.pending, false, 'No cancellation on active fixture');
  });

  test('fixture-active-with-a-product-the-config-lacks-is-refused', async () => {
    assertUnresolvedProduct(() => {
      return Stripe.toUnifiedSubscription(FIXTURE_ACTIVE, { config: MOCK_CONFIG });
    }, { resourceId: FIXTURE_ACTIVE.id, named: FIXTURE_ACTIVE.items.data[0].price.product });
  });

  test('fixture-canceled-status', async () => {
    const result = toUnifiedFixture(FIXTURE_CANCELED);
    assert.strictEqual(result.status, 'cancelled', 'Real canceled fixture → cancelled');
    assert.strictEqual(result.cancellation.pending, false, 'Not pending: already cancelled');
    assert.ok(result.cancellation.date.timestampUNIX > 0, 'Should have cancellation date');
  });

  test('fixture-canceled-has-ended-at', async () => {
    assert.ok(FIXTURE_CANCELED.ended_at, 'Canceled fixture should have ended_at');
    assert.ok(FIXTURE_CANCELED.canceled_at, 'Canceled fixture should have canceled_at');
    const result = toUnifiedFixture(FIXTURE_CANCELED);
    assert.strictEqual(result.payment.resourceId, FIXTURE_CANCELED.id, 'resourceId matches');
  });

  test('fixture-trialing-status', async () => {
    const result = toUnifiedFixture(FIXTURE_TRIALING);
    assert.strictEqual(result.status, 'active', 'Real trialing fixture → active');
    assert.strictEqual(result.trial.claimed, true, 'Trialing fixture → trial claimed');
    assert.ok(result.trial.expires.timestampUNIX > 0, 'Trial expiration should be set');
  });

  test('fixture-trialing-dates', async () => {
    assert.ok(FIXTURE_TRIALING.trial_start, 'Trialing fixture should have trial_start');
    assert.ok(FIXTURE_TRIALING.trial_end, 'Trialing fixture should have trial_end');
    const result = toUnifiedFixture(FIXTURE_TRIALING);
    assert.strictEqual(result.cancellation.pending, false, 'No cancellation on trialing fixture');
    assert.strictEqual(result.payment.frequency, 'monthly', 'Trialing fixture → monthly');
  });

  test('fixture-all-have-unified-shape', async () => {
    const fixtures = [FIXTURE_ACTIVE, FIXTURE_CANCELED, FIXTURE_TRIALING];
    const names = ['active', 'canceled', 'trialing'];

    for (let i = 0; i < fixtures.length; i++) {
      const result = toUnifiedFixture(fixtures[i]);
      const label = names[i];

      assert.ok(result.product, `${label}: should have product`);
      assert.ok(result.product.id, `${label}: should have product.id`);
      assert.ok(result.product.name, `${label}: should have product.name`);
      assert.strictEqual(typeof result.status, 'string', `${label}: status should be string`);
      assert.ok(result.expires, `${label}: should have expires`);
      assert.ok(result.trial, `${label}: should have trial`);
      assert.ok(result.cancellation, `${label}: should have cancellation`);
      assert.ok(result.payment, `${label}: should have payment`);
      assert.strictEqual(result.payment.provider, 'stripe', `${label}: provider should be stripe`);
      assert.ok(result.payment.updatedBy, `${label}: should have updatedBy`);
      assert.ok(result.payment.updatedBy.date, `${label}: should have updatedBy.date`);
    }
  });

  // ─── Combination / edge-case scenarios ───
  test('combo-trialing-with-pending-cancel', async () => {
    const now = Math.floor(Date.now() / 1000);
    const result = toUnifiedSubscription({
      id: 'sub_trial_cancel',
      status: 'trialing',
      trial_start: now - 86400 * 3,
      trial_end: now + 86400 * 11,
      cancel_at_period_end: true,
      cancel_at: now + 86400 * 11,
      canceled_at: null,
      start_date: now - 86400 * 3,
      ...item({ product: 'prod_plus', interval: 'month', end: now + 86400 * 11 }),
    });

    assert.strictEqual(result.status, 'active', 'Trialing + cancel → still active');
    assert.strictEqual(result.trial.claimed, true, 'Trial should be claimed');
    assert.strictEqual(result.cancellation.pending, true, 'Cancel should be pending');
    assert.ok(result.cancellation.date.timestampUNIX > 0, 'Should have cancel date');
  });

  test('combo-trial-payment-fails', async () => {
    const now = Math.floor(Date.now() / 1000);
    const result = toUnifiedSubscription({
      id: 'sub_trial_fail',
      status: 'incomplete_expired',
      trial_start: now - 86400 * 14,
      trial_end: now - 86400,
      cancel_at_period_end: false,
      canceled_at: now,
      start_date: now - 86400 * 14,
      ...item({ product: 'prod_plus', interval: 'month', end: now - 86400 }),
    });

    assert.strictEqual(result.status, 'cancelled', 'Failed trial → cancelled');
    assert.strictEqual(result.trial.claimed, true, 'Trial was still claimed');
    assert.strictEqual(result.cancellation.pending, false, 'Not pending: already done');
    assert.ok(result.cancellation.date.timestampUNIX > 0, 'Should have cancellation date');
  });

  test('combo-active-with-past-trial', async () => {
    const now = Math.floor(Date.now() / 1000);
    const result = toUnifiedSubscription({
      id: 'sub_past_trial',
      status: 'active',
      trial_start: now - 86400 * 30,
      trial_end: now - 86400 * 16,
      cancel_at_period_end: false,
      canceled_at: null,
      start_date: now - 86400 * 30,
      ...item({ product: 'prod_pro', interval: 'month', end: now + 86400 * 14 }),
    });

    assert.strictEqual(result.status, 'active', 'Active with past trial → active');
    assert.strictEqual(result.trial.claimed, true, 'Past trial → still claimed');
    assert.strictEqual(result.cancellation.pending, false, 'No cancellation');
    assert.strictEqual(result.product.id, 'pro', 'Should resolve product');
  });

  test('combo-pending-cancel-reactivated', async () => {
    const now = Math.floor(Date.now() / 1000);
    const result = toUnifiedSubscription({
      id: 'sub_reactivated',
      status: 'active',
      cancel_at_period_end: false,
      cancel_at: null,
      canceled_at: null,
      start_date: now - 86400 * 40,
      trial_start: null,
      trial_end: null,
      ...item({ product: 'prod_pro', interval: 'month', end: now + 86400 * 20 }),
    });

    assert.strictEqual(result.status, 'active', 'Reactivated → active');
    assert.strictEqual(result.cancellation.pending, false, 'Cancel reverted → not pending');
  });

  test('combo-suspended-with-pending-cancel', async () => {
    const now = Math.floor(Date.now() / 1000);
    const result = toUnifiedSubscription({
      id: 'sub_suspended_cancel',
      status: 'past_due',
      cancel_at_period_end: true,
      cancel_at: now + 86400 * 5,
      canceled_at: null,
      start_date: now - 86400 * 60,
      trial_start: null,
      trial_end: null,
      ...item({ product: 'prod_plus', interval: 'month', end: now + 86400 * 5 }),
    });

    assert.strictEqual(result.status, 'suspended', 'Past due → suspended');
    assert.strictEqual(result.cancellation.pending, true, 'Cancel still pending');
  });

  test('combo-trialing-past-due', async () => {
    const now = Math.floor(Date.now() / 1000);
    const result = toUnifiedSubscription({
      id: 'sub_trial_past_due',
      status: 'past_due',
      trial_start: now - 86400 * 14,
      trial_end: now - 86400,
      cancel_at_period_end: false,
      canceled_at: null,
      start_date: now - 86400 * 14,
      ...item({ product: 'prod_plus', interval: 'month', end: now + 86400 }),
    });

    assert.strictEqual(result.status, 'suspended', 'Trial ended + payment failed → suspended');
    assert.strictEqual(result.trial.claimed, true, 'Trial was claimed');
    assert.strictEqual(result.cancellation.pending, false, 'No cancellation pending');
  });
});
