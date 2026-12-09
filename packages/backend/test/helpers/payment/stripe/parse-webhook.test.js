/**
 * Test: Stripe parseWebhook()
 * Unit tests for the Stripe webhook provider's event categorization and routing
 *
 * Verifies that parseWebhook() correctly determines category, resourceType, resourceId,
 * and uid for each supported event type. Uses real Stripe CLI fixtures where available.
 */
const stripeProvider = require('../../../../dist/omega/routes/payments/webhook/providers/stripe.js');

// Real Stripe CLI fixtures
const FIXTURE_INVOICE_MANUAL = require('../../../fixtures/stripe/invoice-payment-failed.json');
const FIXTURE_CHECKOUT_PAYMENT = require('../../../fixtures/stripe/checkout-session-completed.json');

// Hand-crafted fixture (subscription-related invoice failure)
const FIXTURE_INVOICE_SUB = require('../../../fixtures/stripe/invoice-subscription-payment-failed.json');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

function parseWebhook(event) {
  return stripeProvider.parseWebhook({ body: event });
}

describe('Stripe parseWebhook() event categorization', () => {
  // ─── isSupported() ───
  test('supports-subscription-created', async () => {
    assert.ok(stripeProvider.isSupported('customer.subscription.created'), 'Should support customer.subscription.created');
  });

  test('supports-subscription-updated', async () => {
    assert.ok(stripeProvider.isSupported('customer.subscription.updated'), 'Should support customer.subscription.updated');
  });

  test('supports-subscription-deleted', async () => {
    assert.ok(stripeProvider.isSupported('customer.subscription.deleted'), 'Should support customer.subscription.deleted');
  });

  test('supports-invoice-payment-failed', async () => {
    assert.ok(stripeProvider.isSupported('invoice.payment_failed'), 'Should support invoice.payment_failed');
  });

  test('supports-checkout-session-completed', async () => {
    assert.ok(stripeProvider.isSupported('checkout.session.completed'), 'Should support checkout.session.completed');
  });

  test('rejects-unsupported-event', async () => {
    assert.strictEqual(stripeProvider.isSupported('charge.succeeded'), false, 'Should not support charge.succeeded');
    assert.strictEqual(stripeProvider.isSupported('customer.created'), false, 'Should not support customer.created');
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
      parseWebhook({ type: 'customer.subscription.updated', data: { object: {} } });
      assert.fail('Should have thrown');
    } catch (e) {
      assert.match(e.message, /Invalid/, 'Should mention invalid payload');
    }
  });

  test('throws-on-missing-type', async () => {
    try {
      parseWebhook({ id: 'evt_123', data: { object: {} } });
      assert.fail('Should have thrown');
    } catch (e) {
      assert.match(e.message, /Invalid/, 'Should mention invalid payload');
    }
  });

  // ─── customer.subscription.* events ───
  test('subscription-created-category', async () => {
    const result = parseWebhook({
      id: 'evt_sub_created',
      type: 'customer.subscription.created',
      data: { object: { id: 'sub_123', metadata: { uid: 'user-abc' } } },
    });

    assert.strictEqual(result.category, 'subscription', 'Category should be subscription');
    assert.strictEqual(result.resourceType, 'subscription', 'Resource type should be subscription');
    assert.strictEqual(result.resourceId, 'sub_123', 'Resource ID should be subscription ID');
    assert.strictEqual(result.uid, 'user-abc', 'UID should come from metadata');
    assert.strictEqual(result.eventId, 'evt_sub_created', 'Event ID should match');
    assert.strictEqual(result.eventType, 'customer.subscription.created', 'Event type should match');
  });

  test('subscription-updated-category', async () => {
    const result = parseWebhook({
      id: 'evt_sub_updated',
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_456', metadata: { uid: 'user-def' } } },
    });

    assert.strictEqual(result.category, 'subscription', 'Category should be subscription');
    assert.strictEqual(result.resourceType, 'subscription', 'Resource type should be subscription');
    assert.strictEqual(result.resourceId, 'sub_456', 'Resource ID should match');
    assert.strictEqual(result.uid, 'user-def', 'UID should match');
  });

  test('subscription-deleted-category', async () => {
    const result = parseWebhook({
      id: 'evt_sub_deleted',
      type: 'customer.subscription.deleted',
      data: { object: { id: 'sub_789', metadata: { uid: 'user-ghi' } } },
    });

    assert.strictEqual(result.category, 'subscription', 'Category should be subscription');
    assert.strictEqual(result.resourceType, 'subscription', 'Resource type should be subscription');
    assert.strictEqual(result.resourceId, 'sub_789', 'Resource ID should match');
    assert.strictEqual(result.uid, 'user-ghi', 'UID should match');
  });

  test('subscription-event-null-uid-when-missing-metadata', async () => {
    const result = parseWebhook({
      id: 'evt_no_uid',
      type: 'customer.subscription.created',
      data: { object: { id: 'sub_no_uid', metadata: {} } },
    });

    assert.strictEqual(result.uid, null, 'UID should be null when not in metadata');
    assert.strictEqual(result.category, 'subscription', 'Category should still be subscription');
  });

  // ─── invoice.payment_failed: subscription-related ───
  test('invoice-sub-failure-category', async () => {
    const result = parseWebhook({
      id: 'evt_inv_sub_fail',
      type: 'invoice.payment_failed',
      data: {
        object: {
          id: 'in_sub_fail',
          billing_reason: 'subscription_cycle',
          parent: {
            subscription_details: {
              subscription: 'sub_target',
              metadata: { uid: 'user-sub-fail' },
            },
          },
        },
      },
    });

    assert.strictEqual(result.category, 'subscription', 'Subscription invoice failure → subscription category');
    assert.strictEqual(result.resourceType, 'subscription', 'Should fetch the subscription, not the invoice');
    assert.strictEqual(result.resourceId, 'sub_target', 'Resource ID should be the subscription ID');
    assert.strictEqual(result.uid, 'user-sub-fail', 'UID should come from subscription metadata');
  });

  test('invoice-sub-failure-from-fixture', async () => {
    const result = parseWebhook({
      id: 'evt_fixture_sub_fail',
      type: 'invoice.payment_failed',
      data: { object: FIXTURE_INVOICE_SUB },
    });

    assert.strictEqual(result.category, 'subscription', 'Fixture: should be subscription category');
    assert.strictEqual(result.resourceType, 'subscription', 'Fixture: should fetch subscription');
    assert.strictEqual(result.resourceId, 'sub_test_failed_sub', 'Fixture: resource ID from parent.subscription_details');
    assert.strictEqual(result.uid, 'test-uid-sub-fail', 'Fixture: UID from subscription metadata');
  });

  test('invoice-sub-failure-subscription-create-reason', async () => {
    const result = parseWebhook({
      id: 'evt_inv_sub_create',
      type: 'invoice.payment_failed',
      data: {
        object: {
          id: 'in_sub_create_fail',
          billing_reason: 'subscription_create',
          parent: {
            subscription_details: {
              subscription: 'sub_new',
              metadata: { uid: 'user-new' },
            },
          },
        },
      },
    });

    assert.strictEqual(result.category, 'subscription', 'subscription_create billing reason → subscription');
    assert.strictEqual(result.resourceId, 'sub_new', 'Should use subscription ID');
  });

  test('invoice-sub-failure-legacy-subscription-field', async () => {
    // Older Stripe API versions use data.object.subscription instead of parent
    const result = parseWebhook({
      id: 'evt_inv_legacy',
      type: 'invoice.payment_failed',
      data: {
        object: {
          id: 'in_legacy',
          billing_reason: 'subscription_cycle',
          subscription: 'sub_legacy',
          metadata: { uid: 'user-legacy' },
        },
      },
    });

    assert.strictEqual(result.category, 'subscription', 'Legacy format → subscription');
    assert.strictEqual(result.resourceType, 'subscription', 'Should still fetch subscription');
    assert.strictEqual(result.resourceId, 'sub_legacy', 'Should use legacy subscription field');
    assert.strictEqual(result.uid, 'user-legacy', 'UID falls back to invoice metadata');
  });

  // ─── invoice.payment_failed: one-time ───
  test('invoice-onetime-failure-category', async () => {
    const result = parseWebhook({
      id: 'evt_inv_manual_fail',
      type: 'invoice.payment_failed',
      data: {
        object: {
          id: 'in_manual_fail',
          billing_reason: 'manual',
          metadata: { uid: 'user-manual' },
        },
      },
    });

    assert.strictEqual(result.category, 'one-time', 'Manual billing reason → one-time');
    assert.strictEqual(result.resourceType, 'invoice', 'Should fetch the invoice');
    assert.strictEqual(result.resourceId, 'in_manual_fail', 'Resource ID should be invoice ID');
    assert.strictEqual(result.uid, 'user-manual', 'UID from invoice metadata');
  });

  test('invoice-onetime-failure-from-fixture', async () => {
    const result = parseWebhook({
      id: 'evt_fixture_manual',
      type: 'invoice.payment_failed',
      data: { object: FIXTURE_INVOICE_MANUAL },
    });

    assert.strictEqual(result.category, 'one-time', 'Fixture: manual billing → one-time');
    assert.strictEqual(result.resourceType, 'invoice', 'Fixture: should fetch invoice');
    assert.strictEqual(result.resourceId, FIXTURE_INVOICE_MANUAL.id, 'Fixture: resource ID is invoice ID');
    assert.strictEqual(result.uid, null, 'Fixture: no uid in metadata (CLI-generated)');
  });

  test('invoice-failure-no-billing-reason-defaults-to-onetime', async () => {
    const result = parseWebhook({
      id: 'evt_inv_no_reason',
      type: 'invoice.payment_failed',
      data: {
        object: {
          id: 'in_no_reason',
          metadata: { uid: 'user-no-reason' },
        },
      },
    });

    assert.strictEqual(result.category, 'one-time', 'No billing reason → one-time');
    assert.strictEqual(result.resourceType, 'invoice', 'Should fetch invoice');
  });

  // ─── checkout.session.completed: one-time payment ───
  test('checkout-payment-category', async () => {
    const result = parseWebhook({
      id: 'evt_cs_payment',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_payment',
          mode: 'payment',
          metadata: { uid: 'user-checkout' },
        },
      },
    });

    assert.strictEqual(result.category, 'one-time', 'Payment mode → one-time');
    assert.strictEqual(result.resourceType, 'session', 'Should fetch session');
    assert.strictEqual(result.resourceId, 'cs_test_payment', 'Resource ID should be session ID');
    assert.strictEqual(result.uid, 'user-checkout', 'UID from session metadata');
  });

  test('checkout-payment-from-fixture', async () => {
    const result = parseWebhook({
      id: 'evt_fixture_checkout',
      type: 'checkout.session.completed',
      data: { object: FIXTURE_CHECKOUT_PAYMENT },
    });

    assert.strictEqual(result.category, 'one-time', 'Fixture: payment mode → one-time');
    assert.strictEqual(result.resourceType, 'session', 'Fixture: should fetch session');
    assert.strictEqual(result.resourceId, FIXTURE_CHECKOUT_PAYMENT.id, 'Fixture: resource ID is session ID');
    assert.strictEqual(result.uid, null, 'Fixture: no uid in metadata (CLI-generated)');
  });

  // ─── checkout.session.completed: subscription mode (skipped) ───
  test('checkout-subscription-skipped', async () => {
    const result = parseWebhook({
      id: 'evt_cs_sub',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_sub',
          mode: 'subscription',
          metadata: { uid: 'user-cs-sub' },
        },
      },
    });

    assert.strictEqual(result.category, null, 'Subscription checkout → null (skipped)');
    assert.strictEqual(result.resourceType, null, 'No resource type for skipped events');
    assert.strictEqual(result.resourceId, null, 'No resource ID for skipped events');
  });

  test('checkout-unknown-mode-skipped', async () => {
    const result = parseWebhook({
      id: 'evt_cs_unknown',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_unknown',
          mode: 'setup',
          metadata: {},
        },
      },
    });

    assert.strictEqual(result.category, null, 'Unknown checkout mode → null');
  });

  // ─── Unsupported event type passthrough ───
  test('unsupported-event-returns-null-category', async () => {
    const result = parseWebhook({
      id: 'evt_unsupported',
      type: 'charge.succeeded',
      data: { object: { id: 'ch_123' } },
    });

    assert.strictEqual(result.category, null, 'Unsupported event → null category');
    assert.strictEqual(result.resourceType, null, 'No resource type');
    assert.strictEqual(result.resourceId, null, 'No resource ID');
    assert.strictEqual(result.eventId, 'evt_unsupported', 'Should still return event ID');
    assert.strictEqual(result.eventType, 'charge.succeeded', 'Should still return event type');
  });

  // ─── raw passthrough ───
  test('raw-contains-full-event', async () => {
    const event = {
      id: 'evt_raw',
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_raw', metadata: { uid: 'user-raw' } } },
      extra_field: 'preserved',
    };

    const result = parseWebhook(event);
    assert.strictEqual(result.raw, event, 'Raw should be the full event object');
    assert.strictEqual(result.raw.extra_field, 'preserved', 'Extra fields preserved in raw');
  });
});
