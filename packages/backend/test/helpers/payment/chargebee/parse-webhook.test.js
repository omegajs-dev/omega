/**
 * Test: Chargebee parseWebhook()
 * Unit tests for the Chargebee webhook provider's event categorization and routing
 *
 * Verifies that parseWebhook() correctly determines category, resourceType, resourceId,
 * and uid for each supported event type.
 */
const chargebeeProvider = require('../../../../dist/omega/routes/payments/webhook/providers/chargebee.js');

// Chargebee webhook fixtures
const FIXTURE_SUB_CREATED = require('../../../fixtures/chargebee/webhook-subscription-created.json');
const FIXTURE_PAYMENT_FAILED = require('../../../fixtures/chargebee/webhook-payment-failed.json');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

function parseWebhook(event) {
  return chargebeeProvider.parseWebhook({ body: event });
}

describe('Chargebee parseWebhook() event categorization', () => {
  // ─── isSupported() ───
  test('supports-subscription-created', async () => {
    assert.ok(chargebeeProvider.isSupported('subscription_created'), 'Should support subscription_created');
  });

  test('supports-subscription-cancelled', async () => {
    assert.ok(chargebeeProvider.isSupported('subscription_cancelled'), 'Should support subscription_cancelled');
  });

  test('supports-subscription-activated', async () => {
    assert.ok(chargebeeProvider.isSupported('subscription_activated'), 'Should support subscription_activated');
  });

  test('supports-subscription-changed', async () => {
    assert.ok(chargebeeProvider.isSupported('subscription_changed'), 'Should support subscription_changed');
  });

  test('supports-subscription-renewed', async () => {
    assert.ok(chargebeeProvider.isSupported('subscription_renewed'), 'Should support subscription_renewed');
  });

  test('supports-subscription-reactivated', async () => {
    assert.ok(chargebeeProvider.isSupported('subscription_reactivated'), 'Should support subscription_reactivated');
  });

  test('supports-cancellation-scheduled', async () => {
    assert.ok(chargebeeProvider.isSupported('subscription_cancellation_scheduled'), 'Should support subscription_cancellation_scheduled');
  });

  test('supports-cancellation-removed', async () => {
    assert.ok(chargebeeProvider.isSupported('subscription_scheduled_cancellation_removed'), 'Should support scheduled_cancellation_removed');
  });

  test('supports-payment-failed', async () => {
    assert.ok(chargebeeProvider.isSupported('payment_failed'), 'Should support payment_failed');
  });

  test('supports-payment-succeeded', async () => {
    // The paid signal for a one-time purchase. Without it subscribed, a
    // Chargebee one-time sale reaches the pipeline as `invoice_generated`
    // alone, an event that says nothing about payment.
    assert.ok(chargebeeProvider.isSupported('payment_succeeded'), 'Should support payment_succeeded');
  });

  test('supports-payment-refunded', async () => {
    assert.ok(chargebeeProvider.isSupported('payment_refunded'), 'Should support payment_refunded');
  });

  test('supports-invoice-generated', async () => {
    assert.ok(chargebeeProvider.isSupported('invoice_generated'), 'Should support invoice_generated');
  });

  test('rejects-unsupported-event', async () => {
    assert.strictEqual(chargebeeProvider.isSupported('customer_created'), false, 'Should not support customer_created');
    assert.strictEqual(chargebeeProvider.isSupported('coupon_created'), false, 'Should not support coupon_created');
    assert.strictEqual(chargebeeProvider.isSupported('subscription_deleted'), false, 'Should not support subscription_deleted');
  });

  // ─── Validation ───
  test('throws-on-empty-body', async () => {
    try {
      parseWebhook(null);
      assert.fail('Should have thrown');
    } catch (e) {
      assert.match(e.message, /Invalid/, 'Should mention invalid payload');
    }
  });

  test('throws-on-missing-id', async () => {
    try {
      parseWebhook({ event_type: 'subscription_created', content: {} });
      assert.fail('Should have thrown');
    } catch (e) {
      assert.match(e.message, /Invalid/, 'Should mention invalid payload');
    }
  });

  test('throws-on-missing-event-type', async () => {
    try {
      parseWebhook({ id: 'ev_123', content: {} });
      assert.fail('Should have thrown');
    } catch (e) {
      assert.match(e.message, /Invalid/, 'Should mention invalid payload');
    }
  });

  // ─── Subscription events ───
  test('subscription-created-category', async () => {
    const result = parseWebhook({
      id: 'ev_sub_created',
      event_type: 'subscription_created',
      content: {
        subscription: {
          id: 'sub_123',
          meta_data: '{"uid":"user-abc"}',
        },
        customer: { id: 'cust_123' },
      },
    });

    assert.strictEqual(result.category, 'subscription', 'Category should be subscription');
    assert.strictEqual(result.resourceType, 'subscription', 'Resource type should be subscription');
    assert.strictEqual(result.resourceId, 'sub_123', 'Resource ID should be subscription ID');
    assert.strictEqual(result.uid, 'user-abc', 'UID should come from meta_data');
    assert.strictEqual(result.eventId, 'ev_sub_created', 'Event ID should match');
    assert.strictEqual(result.eventType, 'subscription_created', 'Event type should match');
  });

  test('subscription-cancelled-category', async () => {
    const result = parseWebhook({
      id: 'ev_sub_cancelled',
      event_type: 'subscription_cancelled',
      content: {
        subscription: {
          id: 'sub_456',
          meta_data: '{"uid":"user-def"}',
        },
      },
    });

    assert.strictEqual(result.category, 'subscription', 'Category should be subscription');
    assert.strictEqual(result.resourceId, 'sub_456', 'Resource ID should match');
    assert.strictEqual(result.uid, 'user-def', 'UID should match');
  });

  test('subscription-cancellation-scheduled-category', async () => {
    const result = parseWebhook({
      id: 'ev_cancel_scheduled',
      event_type: 'subscription_cancellation_scheduled',
      content: {
        subscription: {
          id: 'sub_789',
          meta_data: '{"uid":"user-ghi"}',
          status: 'non_renewing',
        },
      },
    });

    assert.strictEqual(result.category, 'subscription', 'Category should be subscription');
    assert.strictEqual(result.uid, 'user-ghi', 'UID should match');
  });

  test('subscription-event-uid-from-legacy-cf', async () => {
    const result = parseWebhook({
      id: 'ev_legacy_uid',
      event_type: 'subscription_renewed',
      content: {
        subscription: {
          id: 'sub_legacy',
          cf_uid: 'legacy-user-123',
        },
      },
    });

    assert.strictEqual(result.uid, 'legacy-user-123', 'UID should fall back to cf_uid');
  });

  test('subscription-event-null-uid-when-missing', async () => {
    const result = parseWebhook({
      id: 'ev_no_uid',
      event_type: 'subscription_created',
      content: {
        subscription: { id: 'sub_no_uid' },
      },
    });

    assert.strictEqual(result.uid, null, 'UID should be null when not available');
    assert.strictEqual(result.category, 'subscription', 'Category should still be subscription');
  });

  // ─── payment_failed ───
  test('payment-failed-subscription-category', async () => {
    const result = parseWebhook({
      id: 'ev_pay_fail',
      event_type: 'payment_failed',
      content: {
        subscription: {
          id: 'sub_fail',
          meta_data: '{"uid":"user-fail"}',
        },
        invoice: { id: 'inv_fail', subscription_id: 'sub_fail' },
      },
    });

    assert.strictEqual(result.category, 'subscription', 'With subscription → subscription category');
    assert.strictEqual(result.resourceType, 'subscription', 'Should fetch subscription');
    assert.strictEqual(result.resourceId, 'sub_fail', 'Resource ID should be subscription ID');
    assert.strictEqual(result.uid, 'user-fail', 'UID from subscription');
  });

  test('payment-failed-one-time-category', async () => {
    const result = parseWebhook({
      id: 'ev_pay_fail_onetime',
      event_type: 'payment_failed',
      content: {
        invoice: { id: 'inv_onetime_fail' },
        customer: { id: 'cust_onetime' },
      },
    });

    assert.strictEqual(result.category, 'one-time', 'No subscription → one-time');
    assert.strictEqual(result.resourceType, 'invoice', 'Should fetch invoice');
    assert.strictEqual(result.resourceId, 'inv_onetime_fail', 'Resource ID should be invoice ID');
  });

  // ─── payment_succeeded ───
  test('payment-succeeded-one-time-category', async () => {
    const result = parseWebhook({
      id: 'ev_pay_ok_onetime',
      event_type: 'payment_succeeded',
      content: {
        invoice: { id: 'inv_onetime_paid' },
        customer: { id: 'cust_onetime', meta_data: '{"uid":"user-onetime-paid"}' },
      },
    });

    assert.strictEqual(result.category, 'one-time', 'No subscription → one-time');
    assert.strictEqual(result.resourceType, 'invoice', 'Should fetch invoice');
    assert.strictEqual(result.resourceId, 'inv_onetime_paid', 'Resource ID should be invoice ID');
    assert.strictEqual(result.uid, 'user-onetime-paid', 'UID from customer');
  });

  test('payment-succeeded-with-subscription-skipped', async () => {
    // A renewal's charge. `subscription_renewed` already carries that revenue,
    // so storing this one too would book the renewal twice: the same
    // double-count the Stripe provider documents for `invoice.paid`.
    const result = parseWebhook({
      id: 'ev_pay_ok_sub',
      event_type: 'payment_succeeded',
      content: {
        subscription: { id: 'sub_paid', meta_data: '{"uid":"user-paid"}' },
        invoice: { id: 'inv_renewal', subscription_id: 'sub_paid' },
      },
    });

    assert.strictEqual(result.category, null, 'With a subscription → null (subscription_renewed owns it)');
  });

  // ─── payment_refunded ───
  test('payment-refunded-subscription-category', async () => {
    const result = parseWebhook({
      id: 'ev_refund',
      event_type: 'payment_refunded',
      content: {
        subscription: {
          id: 'sub_refund',
          meta_data: '{"uid":"user-refund"}',
        },
      },
    });

    assert.strictEqual(result.category, 'subscription', 'With subscription → subscription');
    assert.strictEqual(result.resourceId, 'sub_refund', 'Resource ID should be subscription');
    assert.strictEqual(result.uid, 'user-refund', 'UID from subscription');
  });

  test('payment-refunded-no-subscription-is-one-time', async () => {
    // A refund with an invoice and no subscription is the refund of a one-time
    // purchase, the same invoice the one-time payment_failed branch names.
    // Dropping it would keep that refund out of the pipeline entirely.
    const result = parseWebhook({
      id: 'ev_refund_onetime',
      event_type: 'payment_refunded',
      content: {
        invoice: { id: 'inv_onetime_refund' },
        transaction: { id: 'txn_refund' },
        customer: { id: 'cust_onetime', meta_data: '{"uid":"user-onetime-refund"}' },
      },
    });

    assert.strictEqual(result.category, 'one-time', 'No subscription → one-time refund');
    assert.strictEqual(result.resourceType, 'invoice', 'Should fetch the invoice');
    assert.strictEqual(result.resourceId, 'inv_onetime_refund', 'Resource ID should be the invoice ID');
    assert.strictEqual(result.uid, 'user-onetime-refund', 'UID from customer');
  });

  test('payment-refunded-with-neither-subscription-nor-invoice-skipped', async () => {
    const result = parseWebhook({
      id: 'ev_refund_no_sub',
      event_type: 'payment_refunded',
      content: {
        transaction: { id: 'txn_refund' },
      },
    });

    assert.strictEqual(result.category, null, 'Nothing to resolve the purchase from → null (skipped)');
  });

  // ─── invoice_generated ───
  test('invoice-generated-non-recurring-one-time', async () => {
    const result = parseWebhook({
      id: 'ev_inv_gen',
      event_type: 'invoice_generated',
      content: {
        invoice: { id: 'inv_onetime_001' },
        customer: { id: 'cust_onetime' },
      },
    });

    assert.strictEqual(result.category, 'one-time', 'Non-recurring invoice → one-time');
    assert.strictEqual(result.resourceType, 'invoice', 'Should fetch invoice');
    assert.strictEqual(result.resourceId, 'inv_onetime_001', 'Resource ID should be invoice ID');
  });

  test('invoice-generated-recurring-skipped', async () => {
    const result = parseWebhook({
      id: 'ev_inv_recurring',
      event_type: 'invoice_generated',
      content: {
        invoice: { id: 'inv_recurring', subscription_id: 'sub_existing' },
      },
    });

    assert.strictEqual(result.category, null, 'Recurring invoice → null (skipped)');
  });

  // ─── Fixture tests ───
  test('fixture-subscription-created', async () => {
    const result = parseWebhook(FIXTURE_SUB_CREATED);

    assert.strictEqual(result.eventId, FIXTURE_SUB_CREATED.id, 'Event ID matches fixture');
    assert.strictEqual(result.eventType, 'subscription_created', 'Event type matches');
    assert.strictEqual(result.category, 'subscription', 'Category is subscription');
    assert.strictEqual(result.resourceType, 'subscription', 'Resource type is subscription');
    assert.strictEqual(result.resourceId, 'cb_sub_active_001', 'Resource ID from content.subscription.id');
    assert.strictEqual(result.uid, 'test-uid-001', 'UID from meta_data');
  });

  test('fixture-payment-failed', async () => {
    const result = parseWebhook(FIXTURE_PAYMENT_FAILED);

    assert.strictEqual(result.eventId, FIXTURE_PAYMENT_FAILED.id, 'Event ID matches fixture');
    assert.strictEqual(result.eventType, 'payment_failed', 'Event type matches');
    assert.strictEqual(result.category, 'subscription', 'Category is subscription (has subscription)');
    assert.strictEqual(result.resourceType, 'subscription', 'Resource type is subscription');
    assert.strictEqual(result.resourceId, 'cb_sub_active_001', 'Resource ID from content.subscription.id');
    assert.strictEqual(result.uid, 'test-uid-001', 'UID from subscription meta_data');
  });

  // ─── raw passthrough ───
  test('raw-contains-full-event', async () => {
    const event = {
      id: 'ev_raw',
      event_type: 'subscription_changed',
      content: {
        subscription: { id: 'sub_raw', meta_data: '{"uid":"user-raw"}' },
      },
      extra_field: 'preserved',
    };

    const result = parseWebhook(event);
    assert.strictEqual(result.raw, event, 'Raw should be the full event object');
    assert.strictEqual(result.raw.extra_field, 'preserved', 'Extra fields preserved in raw');
  });
});
