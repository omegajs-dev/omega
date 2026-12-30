/**
 * Test: PayPal toUnifiedSubscription()
 * Unit tests for the PayPal library's raw subscription → unified subscription transformation
 *
 * Tests the pure function directly — no emulator, no Firestore, no HTTP
 * Mirrors stripe/to-unified-subscription.js for consistent coverage
 */
const PayPal = require('../../../dist/omega/libraries/payment/providers/paypal.js');

// Real PayPal sandbox fixtures
const FIXTURE_ACTIVE = require('../../fixtures/paypal/subscription-active.json');
const FIXTURE_CANCELLED = require('../../fixtures/paypal/subscription-cancelled.json');
const FIXTURE_SUSPENDED = require('../../fixtures/paypal/subscription-suspended.json');

// The fixtures are the subscription alone: fetchResource attaches its plan, whose
// REGULAR cycle a cancelled one's period end reads
const FIXTURE_PLAN = {
  id: 'P-4BS10577GL664413KNGUAJ5Q',
  billing_cycles: [{ tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 } }],
};
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { assertUnresolvedProduct } = require('../../lib/_unresolved-product.js');
const { withPayPalRequest, requestReturning } = require('../../lib/_webhook-harness.js');

// Mock config matching the @omega.js/backend template (whole numbers in the smallest unit)
const MOCK_CONFIG = {
  payment: {
    currency: 'USD',
    products: [
      { id: 'basic', name: 'Basic', type: 'subscription', limits: { requests: 100 } },
      {
        id: 'plus', name: 'Plus', type: 'subscription',
        unitAmount: { monthly: 999, annually: 9999 },
        paypal: { productId: 'PROD-plus' },
      },
      {
        id: 'pro', name: 'Pro', type: 'subscription',
        unitAmount: { monthly: 2999, annually: 29999 },
        paypal: { productId: 'PROD-pro' },
      },
    ],
  },
};

/**
 * A subscription the config sells, transformed: a case about anything but the
 * product gets plus's catalog product on its plan unless it names its own, since
 * one naming no product is refused (the refusal cases call the library directly)
 */
function toUnifiedSubscription(rawSubscription, options) {
  const sold = { ...rawSubscription, _plan: { product_id: 'PROD-plus', ...rawSubscription._plan } };

  return PayPal.toUnifiedSubscription(sold, { config: MOCK_CONFIG, ...options });
}

/** The moment this many days ago, as PayPal writes it. */
const daysAgo = (days) => new Date(Date.now() - (days * 24 * 60 * 60 * 1000)).toISOString();

describe('PayPal toUnifiedSubscription() transformation', () => {
  // ─── Status mapping ───
  test('status-active', async () => {
    const result = toUnifiedSubscription({ status: 'ACTIVE' });
    assert.strictEqual(result.status, 'active', 'PayPal ACTIVE → unified active');
  });

  test('status-approved', async () => {
    const result = toUnifiedSubscription({ status: 'APPROVED' });
    assert.strictEqual(result.status, 'active', 'PayPal APPROVED → unified active');
  });

  test('status-suspended', async () => {
    const result = toUnifiedSubscription({ status: 'SUSPENDED' });
    assert.strictEqual(result.status, 'suspended', 'PayPal SUSPENDED → unified suspended');
  });

  test('status-cancelled', async () => {
    const result = toUnifiedSubscription({ status: 'CANCELLED' });
    assert.strictEqual(result.status, 'cancelled', 'PayPal CANCELLED → unified cancelled');
  });

  test('status-expired', async () => {
    const result = toUnifiedSubscription({ status: 'EXPIRED' });
    assert.strictEqual(result.status, 'cancelled', 'PayPal EXPIRED → unified cancelled');
  });

  test('status-approval-pending', async () => {
    const result = toUnifiedSubscription({ status: 'APPROVAL_PENDING' });
    assert.strictEqual(result.status, 'cancelled', 'PayPal APPROVAL_PENDING → unified cancelled');
  });

  test('status-unknown-defaults-to-cancelled', async () => {
    const result = toUnifiedSubscription({ status: 'SOME_FUTURE_STATUS' });
    assert.strictEqual(result.status, 'cancelled', 'Unknown status → cancelled');
  });

  // ─── Product resolution ───
  test('product-resolves-from-plan-product-id', async () => {
    const result = toUnifiedSubscription({
      _plan: { product_id: 'PROD-plus' },
    });
    assert.strictEqual(result.product.id, 'plus', 'Should resolve to plus');
    assert.strictEqual(result.product.name, 'Plus', 'Should have correct name');
  });

  test('product-resolves-pro-from-plan-product-id', async () => {
    const result = toUnifiedSubscription({
      _plan: { product_id: 'PROD-pro' },
    });
    assert.strictEqual(result.product.id, 'pro', 'Should resolve to pro');
    assert.strictEqual(result.product.name, 'Pro', 'Should have correct name');
  });

  test('an-unmatched-plan-product-is-refused-never-made-basic', async () => {
    assertUnresolvedProduct(() => {
      return PayPal.toUnifiedSubscription({ id: 'I-UNMATCHED', status: 'ACTIVE', _plan: { product_id: 'PROD-nonexistent' } }, { config: MOCK_CONFIG });
    }, { resourceId: 'I-UNMATCHED', named: 'PROD-nonexistent' });
  });

  test('a-subscription-with-no-plan-is-refused', async () => {
    // The shape a subscription has when its plan was never read
    assertUnresolvedProduct(() => {
      return PayPal.toUnifiedSubscription({ id: 'I-NO-PLAN', status: 'ACTIVE', plan_id: 'P-UNREAD' }, { config: MOCK_CONFIG });
    }, { resourceId: 'I-NO-PLAN', named: 'no product' });
  });

  test('a-config-with-no-products-refuses-the-subscription', async () => {
    assertUnresolvedProduct(() => {
      return PayPal.toUnifiedSubscription({ id: 'I-NO-CATALOG', status: 'ACTIVE', _plan: { product_id: 'PROD-plus' } }, { config: { payment: {} } });
    }, { resourceId: 'I-NO-CATALOG', named: 'PROD-plus' });
  });

  // ─── The subscription lookup ───
  test('a-plan-fetch-that-fails-throws-instead-of-dropping-the-plan', async () => {
    const calls = [];
    const request = requestReturning({
      '/v1/billing/subscriptions/I-PLAN-DOWN': { id: 'I-PLAN-DOWN', status: 'ACTIVE', plan_id: 'P-PLAN-DOWN', custom_id: 'uid:user-plan-down,orderId:ord-plan-down' },
      '/v1/billing/plans/P-PLAN-DOWN': () => {
        throw new Error('PayPal API 503: Service Unavailable');
      },
    }, calls);

    const threw = await withPayPalRequest(request, () => PayPal.fetchResource('subscription', 'I-PLAN-DOWN', {})).then(
      (resource) => assert.fail(`the subscription came back without its plan: ${JSON.stringify(resource)}`),
      (e) => e,
    );

    assert.deepStrictEqual(calls.map((call) => call.endpoint), ['/v1/billing/subscriptions/I-PLAN-DOWN', '/v1/billing/plans/P-PLAN-DOWN'], 'the plan was asked for');
    assert.strictEqual(threw.notFound, false, 'an unreachable PayPal defers the event, never refuses it');
    assert.strictEqual(threw.resourceType, 'plan', `the failure names the plan lookup that missed: ${threw.message}`);
  });

  // ─── Frequency resolution ───
  test('frequency-month-from-plan', async () => {
    const result = toUnifiedSubscription({
      _plan: {
        billing_cycles: [
          { tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 } },
        ],
      },
    });
    assert.strictEqual(result.payment.frequency, 'monthly', 'MONTH → monthly');
  });

  test('frequency-year-from-plan', async () => {
    const result = toUnifiedSubscription({
      _plan: {
        billing_cycles: [
          { tenure_type: 'REGULAR', frequency: { interval_unit: 'YEAR', interval_count: 1 } },
        ],
      },
    });
    assert.strictEqual(result.payment.frequency, 'annually', 'YEAR → annually');
  });

  test('frequency-week-from-plan', async () => {
    const result = toUnifiedSubscription({
      _plan: {
        billing_cycles: [
          { tenure_type: 'REGULAR', frequency: { interval_unit: 'WEEK', interval_count: 1 } },
        ],
      },
    });
    assert.strictEqual(result.payment.frequency, 'weekly', 'WEEK → weekly');
  });

  test('frequency-day-from-plan', async () => {
    const result = toUnifiedSubscription({
      _plan: {
        billing_cycles: [
          { tenure_type: 'REGULAR', frequency: { interval_unit: 'DAY', interval_count: 1 } },
        ],
      },
    });
    assert.strictEqual(result.payment.frequency, 'daily', 'DAY → daily');
  });

  test('frequency-null-when-missing', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.payment.frequency, null, 'Missing plan → null');
  });

  test('frequency-from-inline-plan', async () => {
    // PayPal ?fields=plan returns plan inline
    const result = toUnifiedSubscription({
      plan: {
        billing_cycles: [
          { tenure_type: 'REGULAR', frequency: { interval_unit: 'YEAR', interval_count: 1 } },
        ],
      },
    });
    assert.strictEqual(result.payment.frequency, 'annually', 'Inline plan year → annually');
  });

  test('frequency-prefers-plan-over-inline', async () => {
    const result = toUnifiedSubscription({
      _plan: {
        billing_cycles: [
          { tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 } },
        ],
      },
      plan: {
        billing_cycles: [
          { tenure_type: 'REGULAR', frequency: { interval_unit: 'YEAR', interval_count: 1 } },
        ],
      },
    });
    assert.strictEqual(result.payment.frequency, 'monthly', '_plan takes priority over inline plan');
  });

  // ─── Trial resolution ───
  test('trial-claimed-when-plan-has-trial-cycle', async () => {
    const result = toUnifiedSubscription({
      start_time: '2024-01-01T00:00:00Z',
      _plan: {
        billing_cycles: [
          {
            tenure_type: 'TRIAL',
            frequency: { interval_unit: 'DAY', interval_count: 1 },
            total_cycles: 14,
          },
          {
            tenure_type: 'REGULAR',
            frequency: { interval_unit: 'MONTH', interval_count: 1 },
          },
        ],
      },
    });
    assert.strictEqual(result.trial.claimed, true, 'Plan with trial cycle → claimed');
    assert.ok(result.trial.expires.timestampUNIX > 0, 'Trial expires should be set');
  });

  test('trial-not-claimed-when-no-trial-cycle', async () => {
    const result = toUnifiedSubscription({
      _plan: {
        billing_cycles: [
          {
            tenure_type: 'REGULAR',
            frequency: { interval_unit: 'MONTH', interval_count: 1 },
          },
        ],
      },
    });
    assert.strictEqual(result.trial.claimed, false, 'No trial cycle → not claimed');
  });

  test('trial-not-claimed-when-no-plan', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.trial.claimed, false, 'No plan → not claimed');
  });

  test('trial-claimed-with-no-start-time-has-epoch-expiry', async () => {
    const result = toUnifiedSubscription({
      _plan: {
        billing_cycles: [
          {
            tenure_type: 'TRIAL',
            frequency: { interval_unit: 'DAY', interval_count: 1 },
            total_cycles: 7,
          },
        ],
      },
    });
    assert.strictEqual(result.trial.claimed, true, 'Trial cycle exists → claimed');
    assert.strictEqual(result.trial.expires.timestampUNIX, 0, 'No start_time → epoch expiry');
  });

  test('trial-month-based-cycle', async () => {
    const result = toUnifiedSubscription({
      start_time: '2024-01-01T00:00:00Z',
      _plan: {
        billing_cycles: [
          {
            tenure_type: 'TRIAL',
            frequency: { interval_unit: 'MONTH', interval_count: 1 },
            total_cycles: 1,
          },
        ],
      },
    });
    assert.strictEqual(result.trial.claimed, true, 'Monthly trial → claimed');
    assert.ok(result.trial.expires.timestampUNIX > 0, 'Should have computed trial end');
  });

  test('a week or year trial runs its whole length past the start', async () => {
    const trialOf = (unit, cycles) => toUnifiedSubscription({
      start_time: '2026-01-01T00:00:00Z',
      _plan: {
        billing_cycles: [
          { tenure_type: 'TRIAL', frequency: { interval_unit: unit, interval_count: 1 }, total_cycles: cycles },
          { tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 } },
        ],
      },
    }).trial.expires.timestampUNIX;

    assert.strictEqual(trialOf('WEEK', 2), Date.parse('2026-01-15T00:00:00Z') / 1000, 'two weekly trial cycles end fourteen days in');
    assert.strictEqual(trialOf('YEAR', 1), Date.parse('2027-01-01T00:00:00Z') / 1000, 'a yearly trial cycle ends a year in');
  });

  test('a week or year trial ends on the same instant in any zone', async (t) => {
    // The zone belongs to the whole process, so the case sets it and puts it back
    t.after(applyEnv({ TZ: 'America/Los_Angeles' }));
    const trialOf = (start, unit, cycles) => toUnifiedSubscription({
      start_time: start,
      _plan: {
        billing_cycles: [
          { tenure_type: 'TRIAL', frequency: { interval_unit: unit, interval_count: 1 }, total_cycles: cycles },
          { tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 } },
        ],
      },
    }).trial.expires.timestampUNIX;

    assert.strictEqual(trialOf('2026-03-01T00:00:00Z', 'WEEK', 2), Date.parse('2026-03-15T00:00:00Z') / 1000, 'fourteen UTC days, though Los Angeles moves its clocks on Mar 8');
    assert.strictEqual(trialOf('2027-03-01T03:00:00Z', 'YEAR', 1), Date.parse('2028-03-01T03:00:00Z') / 1000, 'a UTC year from Mar 1, though Los Angeles is still on Feb 28');
  });

  // ─── Cancellation resolution ───
  test('cancellation-when-status-cancelled', async () => {
    const result = toUnifiedSubscription({
      status: 'CANCELLED',
      status_update_time: '2024-06-15T12:00:00Z',
    });
    assert.strictEqual(result.cancellation.pending, false, 'Already cancelled → not pending');
    assert.ok(result.cancellation.date.timestampUNIX > 0, 'Should have cancellation date');
  });

  test('cancellation-cancelled-no-update-time', async () => {
    const result = toUnifiedSubscription({
      status: 'CANCELLED',
    });
    assert.strictEqual(result.cancellation.pending, false, 'Already cancelled → not pending');
    assert.strictEqual(result.cancellation.date.timestampUNIX, 0, 'No update time → epoch');
  });

  test('cancellation-none-when-active', async () => {
    const result = toUnifiedSubscription({
      status: 'ACTIVE',
    });
    assert.strictEqual(result.cancellation.pending, false, 'Active → not pending');
    assert.strictEqual(result.cancellation.date.timestampUNIX, 0, 'No cancellation date');
  });

  // ─── Expiration resolution ───
  test('expires-from-next-billing-time', async () => {
    const result = toUnifiedSubscription({
      billing_info: { next_billing_time: '2024-07-01T00:00:00Z' },
    });
    assert.ok(result.expires.timestampUNIX > 0, 'Should have expiration');
  });

  test('expires-defaults-to-epoch-when-missing', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.expires.timestampUNIX, 0, 'Missing billing_info → epoch');
  });

  // ─── Start date resolution ───
  test('start-date-from-start-time', async () => {
    const result = toUnifiedSubscription({ start_time: '2024-01-15T00:00:00Z' });
    assert.ok(result.payment.startDate.timestampUNIX > 0, 'Should have start date from start_time');
  });

  test('every-date-names-one-whole-second-in-both-halves', async () => {
    const at = { timestamp: '2024-01-15T10:20:30.000Z', timestampUNIX: 1705314030 };

    const active = toUnifiedSubscription({ start_time: '2024-01-15T10:20:30.900Z', billing_info: { next_billing_time: '2024-01-15T10:20:30.900Z' } });
    assert.deepStrictEqual(active.payment.startDate, at);
    assert.deepStrictEqual(active.expires, at);

    const cancelled = toUnifiedSubscription({ status: 'CANCELLED', status_update_time: '2024-01-15T10:20:30.900Z' });
    assert.deepStrictEqual(cancelled.cancellation.date, at);
  });

  test('start-date-from-create-time-fallback', async () => {
    const result = toUnifiedSubscription({ create_time: '2024-01-10T00:00:00Z' });
    assert.ok(result.payment.startDate.timestampUNIX > 0, 'Should have start date from create_time');
  });

  test('start-date-defaults-to-epoch-when-missing', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.payment.startDate.timestampUNIX, 0, 'Missing start_time → epoch');
  });

  // ─── Payment metadata ───
  test('payment-provider-always-paypal', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.payment.provider, 'paypal', 'Provider should always be paypal');
  });

  test('payment-resource-id-from-subscription-id', async () => {
    const result = toUnifiedSubscription({ id: 'I-ABC123' });
    assert.strictEqual(result.payment.resourceId, 'I-ABC123', 'resourceId should be subscription ID');
  });

  test('payment-resource-id-null-when-missing', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.payment.resourceId, null, 'Missing ID → null resourceId');
  });

  test('payment-order-id-from-custom-id', async () => {
    const result = toUnifiedSubscription({ custom_id: 'uid:user-abc,orderId:1234-5678' });
    assert.strictEqual(result.payment.orderId, '1234-5678', 'orderId should come from custom_id');
  });

  test('payment-order-id-null-when-missing', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.payment.orderId, null, 'Missing custom_id → null orderId');
  });

  test('payment-event-metadata-passed-through', async () => {
    const result = toUnifiedSubscription({}, { eventName: 'BILLING.SUBSCRIPTION.ACTIVATED', eventId: 'WH-123' });
    assert.strictEqual(result.payment.updatedBy.event.name, 'BILLING.SUBSCRIPTION.ACTIVATED', 'Event name passed through');
    assert.strictEqual(result.payment.updatedBy.event.id, 'WH-123', 'Event ID passed through');
  });

  test('payment-event-metadata-null-when-missing', async () => {
    const result = toUnifiedSubscription({});
    assert.strictEqual(result.payment.updatedBy.event.name, null, 'Missing event name → null');
    assert.strictEqual(result.payment.updatedBy.event.id, null, 'Missing event ID → null');
  });

  // ─── Price resolution ───
  test('the-price-is-the-plans-regular-cycle-never-todays-config', async () => {
    const result = toUnifiedSubscription({
      _plan: {
        product_id: 'PROD-plus',
        billing_cycles: [
          { tenure_type: 'TRIAL', frequency: { interval_unit: 'DAY', interval_count: 1 }, total_cycles: 7, pricing_scheme: { fixed_price: { value: '0', currency_code: 'USD' } } },
          { tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 }, pricing_scheme: { fixed_price: { value: '7.99', currency_code: 'USD' } } },
        ],
      },
    }, { config: { payment: { ...MOCK_CONFIG.payment, currency: 'EUR' } } });

    assert.strictEqual(result.payment.unitAmount, 799, 'What the plan bills, not the 9.99 it is sold at now');
    assert.strictEqual(result.payment.currency, 'USD', 'In the currency it was bought in, not the one sold in now');
  });

  test('a-plan-that-names-no-price-gets-the-configs', async () => {
    const result = toUnifiedSubscription({
      _plan: {
        product_id: 'PROD-plus',
        billing_cycles: [
          { tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 } },
        ],
      },
    });
    assert.strictEqual(result.payment.unitAmount, 999, 'Price should match config for plus/monthly');
    assert.strictEqual(result.payment.currency, 'USD', 'And the currency beside it');
  });

  test('price-resolves-annually', async () => {
    const result = toUnifiedSubscription({
      _plan: {
        product_id: 'PROD-pro',
        billing_cycles: [
          { tenure_type: 'REGULAR', frequency: { interval_unit: 'YEAR', interval_count: 1 } },
        ],
      },
    });
    assert.strictEqual(result.payment.unitAmount, 29999, 'Price should match config for pro/annually');
  });

  // ─── Custom ID parsing ───
  test('custom-id-parses-uid-and-order-id', async () => {
    const result = toUnifiedSubscription({
      custom_id: 'uid:user-123,orderId:ord-456',
    });
    assert.strictEqual(result.payment.orderId, 'ord-456', 'orderId from custom_id');
  });

  test('custom-id-handles-colons-in-values', async () => {
    const result = toUnifiedSubscription({
      custom_id: 'uid:user:with:colons,orderId:ord-789',
    });
    assert.strictEqual(result.payment.orderId, 'ord-789', 'orderId parsed correctly');
  });

  test('custom-id-handles-empty-string', async () => {
    const result = toUnifiedSubscription({ custom_id: '' });
    assert.strictEqual(result.payment.orderId, null, 'Empty custom_id → null');
  });

  // ─── Full unified shape ───
  test('full-active-subscription-shape', async () => {
    const result = toUnifiedSubscription({
      id: 'I-FULL-TEST',
      status: 'ACTIVE',
      custom_id: 'uid:user-full,orderId:ord-full',
      start_time: '2024-01-01T00:00:00Z',
      billing_info: { next_billing_time: '2024-02-01T00:00:00Z' },
      _plan: {
        product_id: 'PROD-pro',
        billing_cycles: [
          { tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 } },
        ],
      },
    }, { eventName: 'BILLING.SUBSCRIPTION.ACTIVATED', eventId: 'WH-FULL' });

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
    assert.strictEqual(result.payment.provider, 'paypal', 'Provider should be paypal');
    assert.strictEqual(result.payment.resourceId, 'I-FULL-TEST', 'Resource ID should match');
    assert.strictEqual(result.payment.frequency, 'monthly', 'Frequency should be monthly');
    assert.strictEqual(result.payment.orderId, 'ord-full', 'Order ID should match');
    assert.strictEqual(result.payment.updatedBy.event.name, 'BILLING.SUBSCRIPTION.ACTIVATED', 'Event name should match');
  });

  test('empty-subscription-gets-safe-defaults', async () => {
    const result = toUnifiedSubscription({});

    assert.strictEqual(result.product.id, 'plus', 'A subscription naming only its product → that product');
    assert.strictEqual(result.status, 'cancelled', 'Empty → cancelled (no status field)');
    assert.strictEqual(result.trial.claimed, false, 'Empty → trial not claimed');
    assert.strictEqual(result.cancellation.pending, false, 'Empty → not pending');
    assert.strictEqual(result.payment.provider, 'paypal', 'Empty → still paypal');
    assert.strictEqual(result.payment.orderId, null, 'Empty → null orderId');
    assert.strictEqual(result.payment.resourceId, null, 'Empty → null resourceId');
    assert.strictEqual(result.payment.frequency, null, 'Empty → null frequency');
  });

  // ─── Combination / edge-case scenarios ───
  test('combo-active-with-trial', async () => {
    const result = toUnifiedSubscription({
      id: 'I-TRIAL-ACTIVE',
      status: 'ACTIVE',
      start_time: '2024-01-01T00:00:00Z',
      _plan: {
        product_id: 'PROD-plus',
        billing_cycles: [
          {
            tenure_type: 'TRIAL',
            frequency: { interval_unit: 'DAY', interval_count: 1 },
            total_cycles: 14,
          },
          {
            tenure_type: 'REGULAR',
            frequency: { interval_unit: 'MONTH', interval_count: 1 },
          },
        ],
      },
    });

    assert.strictEqual(result.status, 'active', 'Active with trial → active');
    assert.strictEqual(result.trial.claimed, true, 'Trial should be claimed');
    assert.strictEqual(result.product.id, 'plus', 'Should resolve product');
    assert.strictEqual(result.payment.frequency, 'monthly', 'Regular cycle → monthly');
  });

  test('combo-suspended-subscription', async () => {
    const result = toUnifiedSubscription({
      id: 'I-SUSPENDED',
      status: 'SUSPENDED',
      custom_id: 'uid:user-sus,orderId:ord-sus',
      _plan: {
        product_id: 'PROD-pro',
        billing_cycles: [
          { tenure_type: 'REGULAR', frequency: { interval_unit: 'YEAR', interval_count: 1 } },
        ],
      },
    });

    assert.strictEqual(result.status, 'suspended', 'SUSPENDED → suspended');
    assert.strictEqual(result.product.id, 'pro', 'Should resolve product');
    assert.strictEqual(result.payment.frequency, 'annually', 'Year → annually');
    assert.strictEqual(result.cancellation.pending, false, 'Not cancelled, just suspended');
  });

  test('combo-cancelled-with-update-time', async () => {
    const result = toUnifiedSubscription({
      id: 'I-CANCEL',
      status: 'CANCELLED',
      status_update_time: '2024-06-15T18:30:00Z',
      custom_id: 'uid:user-cancel,orderId:ord-cancel',
      _plan: {
        product_id: 'PROD-plus',
        billing_cycles: [
          { tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 } },
        ],
      },
    });

    assert.strictEqual(result.status, 'cancelled', 'CANCELLED → cancelled');
    assert.strictEqual(result.cancellation.pending, false, 'Already cancelled → not pending');
    assert.ok(result.cancellation.date.timestampUNIX > 0, 'Should have cancellation date');
    assert.strictEqual(result.payment.orderId, 'ord-cancel', 'Order ID preserved');
  });

  test('combo-cancelled-during-a-trial-keeps-no-access', async () => {
    // Cancelling a trial ends access NOW. A trial can still carry a
    // `last_payment`: a plan with a setup fee charges one on day zero, and
    // pricing the "remaining period" off it would hand a cancelled trialer
    // a full paid month for free.
    const threeDaysAgo = new Date(Date.now() - (3 * 24 * 60 * 60 * 1000)).toISOString();

    const result = toUnifiedSubscription({
      id: 'I-TRIAL-CANCEL',
      status: 'CANCELLED',
      status_update_time: new Date().toISOString(),
      start_time: threeDaysAgo,
      billing_info: { last_payment: { amount: { currency_code: 'USD', value: '1.0' }, time: threeDaysAgo } },
      _plan: {
        product_id: 'PROD-plus',
        billing_cycles: [
          { tenure_type: 'TRIAL', frequency: { interval_unit: 'DAY', interval_count: 1 }, total_cycles: 14 },
          { tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 } },
        ],
      },
    });

    assert.strictEqual(result.trial.claimed, true, 'the subscription is three days into a fourteen-day trial');
    assert.strictEqual(result.status, 'cancelled', 'a cancelled trial is cancelled NOW, setup fee or not');
    assert.strictEqual(result.cancellation.pending, false, 'there is no paid period to serve out');
    assert.ok(result.expires.timestampUNIX <= Math.floor(Date.now() / 1000), 'and no future expiry is handed out');
  });

  test('combo-cancelled-after-the-trial-converted-serves-out-the-period', async () => {
    // The other half: once the trial has converted, the customer HAS paid
    // for the period they are in, and cancelling still runs to its end.
    const sixtyDaysAgo = new Date(Date.now() - (60 * 24 * 60 * 60 * 1000)).toISOString();
    const fiveDaysAgo = new Date(Date.now() - (5 * 24 * 60 * 60 * 1000)).toISOString();

    const result = toUnifiedSubscription({
      id: 'I-CONVERTED-CANCEL',
      status: 'CANCELLED',
      status_update_time: new Date().toISOString(),
      start_time: sixtyDaysAgo,
      billing_info: { last_payment: { amount: { currency_code: 'USD', value: '9.99' }, time: fiveDaysAgo } },
      _plan: {
        product_id: 'PROD-plus',
        billing_cycles: [
          { tenure_type: 'TRIAL', frequency: { interval_unit: 'DAY', interval_count: 1 }, total_cycles: 14 },
          { tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 } },
        ],
      },
    });

    assert.strictEqual(result.status, 'active', 'a paid period still runs to its end');
    assert.strictEqual(result.cancellation.pending, true, 'so the cancellation is pending, not done');
    assert.ok(result.expires.timestampUNIX > Math.floor(Date.now() / 1000), 'with the period end as the expiry');
  });

  // PayPal's docs do not say that its count of failed payments goes back to 0, so it is read beside the times:
  // a payment that worked after the last failed one has bought its month, and no paid time is taken from it
  const OVER = { status: 'cancelled', pending: false, isAhead: false };
  const SERVED_OUT = { status: 'active', pending: true, isAhead: true };
  for (const [what, failures, stands] of [
    ['after-a-failed-payment-is-over-at-once', { failed_payments_count: 1, last_failed_payment: { time: daysAgo(2) } }, OVER],
    ['after-a-payment-that-worked-again-serves-out-the-period', { failed_payments_count: 1, last_failed_payment: { time: daysAgo(8) } }, SERVED_OUT],
    ['with-every-payment-made-serves-out-the-period', { failed_payments_count: 0 }, SERVED_OUT],
  ]) {
    test(`combo-cancelled-${what}`, async () => {
      const { status, cancellation, expires } = toUnifiedSubscription({
        id: 'I-FAILED-CANCEL',
        status: 'CANCELLED',
        status_update_time: daysAgo(0),
        start_time: daysAgo(60),
        billing_info: { last_payment: { amount: { currency_code: 'USD', value: '9.99' }, time: daysAgo(5) }, ...failures },
        _plan: { product_id: 'PROD-plus', billing_cycles: FIXTURE_PLAN.billing_cycles },
      });

      assert.deepStrictEqual({ status, pending: cancellation.pending, isAhead: expires.timestampUNIX > Math.floor(Date.now() / 1000) }, stands);
    });
  }

  test('combo-cancelled-period-end-is-the-same-instant-in-any-zone', async (t) => {
    // The zone belongs to the whole process, so the case sets it and puts it back;
    // 03:00 UTC on Mar 1 is still Feb 28 in Los Angeles
    t.after(applyEnv({ TZ: 'America/Los_Angeles' }));
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-10T00:00:00Z') });

    const result = toUnifiedSubscription({
      id: 'I-ZONE-CANCEL',
      status: 'CANCELLED',
      status_update_time: '2026-03-09T00:00:00Z',
      start_time: '2025-12-01T03:00:00Z',
      billing_info: { last_payment: { amount: { currency_code: 'USD', value: '9.99' }, time: '2026-03-01T03:00:00Z' } },
      _plan: {
        product_id: 'PROD-plus',
        billing_cycles: [
          { tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 } },
        ],
      },
    });

    assert.strictEqual(result.cancellation.pending, true, 'the paid month is still running');
    assert.strictEqual(result.expires.timestampUNIX, Date.parse('2026-04-01T03:00:00Z') / 1000, 'it ends one UTC month after the payment');
    assert.strictEqual(result.cancellation.date.timestampUNIX, result.expires.timestampUNIX, 'and the cancellation lands on the same instant');
  });

  test('combo-expired-subscription', async () => {
    const result = toUnifiedSubscription({
      id: 'I-EXPIRED',
      status: 'EXPIRED',
      _plan: {
        product_id: 'PROD-pro',
        billing_cycles: [
          { tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 } },
        ],
      },
    });

    assert.strictEqual(result.status, 'cancelled', 'EXPIRED → cancelled');
    assert.strictEqual(result.product.id, 'pro', 'Should still resolve product');
  });

  // ─── Unified shape matches Stripe output ───
  test('shape-matches-stripe-output-keys', async () => {
    const result = toUnifiedSubscription({
      id: 'I-SHAPE',
      status: 'ACTIVE',
      custom_id: 'uid:u1,orderId:o1',
      start_time: '2024-01-01T00:00:00Z',
      billing_info: { next_billing_time: '2024-02-01T00:00:00Z' },
      _plan: {
        product_id: 'PROD-plus',
        billing_cycles: [
          { tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 } },
        ],
      },
    });

    // Top-level keys
    const topKeys = Object.keys(result).sort();
    assert.deepStrictEqual(topKeys, ['cancellation', 'expires', 'payment', 'product', 'status', 'trial'], 'Should have same top-level keys as Stripe unified');

    // Product shape
    assert.ok(result.product.id, 'product.id exists');
    assert.ok(result.product.name, 'product.name exists');

    // Expires shape
    assert.strictEqual(typeof result.expires.timestamp, 'string', 'expires.timestamp is string');
    assert.strictEqual(typeof result.expires.timestampUNIX, 'number', 'expires.timestampUNIX is number');

    // Trial shape
    assert.strictEqual(typeof result.trial.claimed, 'boolean', 'trial.claimed is boolean');
    assert.ok(result.trial.expires, 'trial.expires exists');

    // Cancellation shape
    assert.strictEqual(typeof result.cancellation.pending, 'boolean', 'cancellation.pending is boolean');
    assert.ok(result.cancellation.date, 'cancellation.date exists');

    // Payment shape
    assert.strictEqual(result.payment.provider, 'paypal', 'payment.provider');
    assert.ok('orderId' in result.payment, 'payment.orderId exists');
    assert.ok('resourceId' in result.payment, 'payment.resourceId exists');
    assert.ok('frequency' in result.payment, 'payment.frequency exists');
    assert.ok('unitAmount' in result.payment, 'payment.unitAmount exists');
    assert.ok('currency' in result.payment, 'payment.currency exists');
    assert.ok(result.payment.startDate, 'payment.startDate exists');
    assert.ok(result.payment.updatedBy, 'payment.updatedBy exists');
    assert.ok(result.payment.updatedBy.event, 'payment.updatedBy.event exists');
    assert.ok(result.payment.updatedBy.date, 'payment.updatedBy.date exists');
  });

  // ─── Real PayPal sandbox fixtures ───
  test('fixture-active-produces-valid-shape', async () => {
    const result = toUnifiedSubscription(FIXTURE_ACTIVE);

    assert.strictEqual(result.status, 'active', 'ACTIVE fixture → active');
    assert.strictEqual(result.payment.provider, 'paypal', 'Provider is paypal');
    assert.strictEqual(result.payment.resourceId, 'I-MTPRX0B9LV4R', 'Resource ID from fixture');
    assert.strictEqual(result.payment.orderId, 'ord-sub-123', 'orderId from custom_id');
    assert.strictEqual(typeof result.expires.timestamp, 'string', 'expires.timestamp is string');
    assert.strictEqual(typeof result.expires.timestampUNIX, 'number', 'expires.timestampUNIX is number');
    assert.strictEqual(result.trial.claimed, false, 'No trial in fixture');
    assert.strictEqual(result.cancellation.pending, false, 'Not cancelled');
  });

  test('fixture-cancelled-produces-valid-shape', async () => {
    const result = toUnifiedSubscription({ ...FIXTURE_CANCELLED, _plan: FIXTURE_PLAN });

    assert.strictEqual(result.status, 'cancelled', 'CANCELLED fixture → cancelled');
    assert.strictEqual(result.payment.resourceId, 'I-MTPRX0B9LV4R', 'Resource ID from fixture');
    assert.strictEqual(result.payment.orderId, 'ord-sub-123', 'orderId from custom_id');
    assert.strictEqual(result.cancellation.pending, false, 'Already cancelled');
  });

  test('fixture-suspended-produces-valid-shape', async () => {
    const result = toUnifiedSubscription(FIXTURE_SUSPENDED);

    assert.strictEqual(result.status, 'suspended', 'SUSPENDED fixture → suspended');
    assert.strictEqual(result.payment.resourceId, 'I-MTPRX0B9LV4R', 'Resource ID from fixture');
    assert.strictEqual(result.cancellation.pending, false, 'Not cancelled, just suspended');
  });

  test('fixture-all-produce-valid-unified-keys', async () => {
    const fixtures = [FIXTURE_ACTIVE, FIXTURE_CANCELLED, FIXTURE_SUSPENDED];
    const expectedKeys = ['cancellation', 'expires', 'payment', 'product', 'status', 'trial'];

    for (let i = 0; i < fixtures.length; i++) {
      const result = toUnifiedSubscription({ ...fixtures[i], _plan: FIXTURE_PLAN });
      const keys = Object.keys(result).sort();
      assert.deepStrictEqual(keys, expectedKeys, `Fixture ${i} should have correct top-level keys`);
      assert.strictEqual(typeof result.payment.updatedBy.date.timestamp, 'string', `Fixture ${i}: updatedBy.date.timestamp is string`);
      assert.strictEqual(typeof result.payment.updatedBy.date.timestampUNIX, 'number', `Fixture ${i}: updatedBy.date.timestampUNIX is number`);
    }
  });
});

describe('PayPal planPeriodEnd(): the one period end of a plan', () => {
  const regular = (unit, count) => ({ tenure_type: 'REGULAR', frequency: { interval_unit: unit, interval_count: count } });
  const trial = { tenure_type: 'TRIAL', frequency: { interval_unit: 'DAY', interval_count: 1 }, total_cycles: 7 };

  test('a period ends the REGULAR cycle past its start, in UTC, the trial cycle aside', () => {
    const plan = { id: 'P-QUARTERLY', billing_cycles: [trial, regular('MONTH', 3)] };

    assert.strictEqual(PayPal.planPeriodEnd(plan, '2026-03-01T03:00:00Z').toISOString(), '2026-06-01T03:00:00.000Z');
  });

  test('a plan with no REGULAR cycle throws naming the plan', () => {
    const plan = { id: 'P-TRIAL-ONLY', billing_cycles: [trial] };

    assert.throws(() => PayPal.planPeriodEnd(plan, '2026-03-01T03:00:00Z'), { message: 'PayPal plan "P-TRIAL-ONLY" has no REGULAR billing cycle: the billing period cannot be derived' });
  });

  test('a unit PayPal does not bill by throws naming the plan, for the period and the trial alike', () => {
    const plan = { id: 'P-ODD', billing_cycles: [{ ...trial, frequency: { interval_unit: 'FORTNIGHT', interval_count: 1 } }, regular('FORTNIGHT', 1)] };

    const namesThePlan = (e) => {
      assert.strictEqual(e.message, 'PayPal plan "P-ODD": Unknown billing unit "FORTNIGHT"');
      assert.strictEqual(e.cause.message, 'Unknown billing unit "FORTNIGHT"');
      return true;
    };

    assert.throws(() => PayPal.planPeriodEnd(plan, '2026-03-01T03:00:00Z'), namesThePlan);
    assert.throws(() => toUnifiedSubscription({ start_time: '2026-03-01T03:00:00Z', _plan: plan }), namesThePlan);
  });
});
