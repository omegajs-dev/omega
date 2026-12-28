/**
 * Test: PayPal parseWebhook()
 * Unit tests for the PayPal webhook provider's event categorization and routing
 *
 * Verifies that parseWebhook() correctly determines category, resourceType, resourceId,
 * and uid for each supported event type. Mirrors stripe-parse-webhook.js for consistent coverage.
 */
const paypalProvider = require('../../../dist/omega/routes/payments/webhook/providers/paypal.js');

// Real PayPal sandbox fixtures
const FIXTURE_ORDER_APPROVED = require('../../fixtures/paypal/order-approved.json');
const FIXTURE_SUBSCRIPTION_ACTIVE = require('../../fixtures/paypal/subscription-active.json');
const FIXTURE_CAPTURE_REFUNDED = require('../../fixtures/paypal/capture-refunded.json');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

function parseWebhook(event) {
  return paypalProvider.parseWebhook({ body: event });
}

describe('PayPal parseWebhook() event categorization', () => {
  // ─── isSupported() ───
  test('supports-subscription-activated', async () => {
    assert.ok(paypalProvider.isSupported('BILLING.SUBSCRIPTION.ACTIVATED'), 'Should support BILLING.SUBSCRIPTION.ACTIVATED');
  });

  test('supports-subscription-updated', async () => {
    assert.ok(paypalProvider.isSupported('BILLING.SUBSCRIPTION.UPDATED'), 'Should support BILLING.SUBSCRIPTION.UPDATED');
  });

  test('supports-subscription-cancelled', async () => {
    assert.ok(paypalProvider.isSupported('BILLING.SUBSCRIPTION.CANCELLED'), 'Should support BILLING.SUBSCRIPTION.CANCELLED');
  });

  test('supports-subscription-suspended', async () => {
    assert.ok(paypalProvider.isSupported('BILLING.SUBSCRIPTION.SUSPENDED'), 'Should support BILLING.SUBSCRIPTION.SUSPENDED');
  });

  test('supports-subscription-expired', async () => {
    assert.ok(paypalProvider.isSupported('BILLING.SUBSCRIPTION.EXPIRED'), 'Should support BILLING.SUBSCRIPTION.EXPIRED');
  });

  test('supports-subscription-reactivated', async () => {
    assert.ok(paypalProvider.isSupported('BILLING.SUBSCRIPTION.RE-ACTIVATED'), 'Should support BILLING.SUBSCRIPTION.RE-ACTIVATED');
  });

  test('supports-payment-sale-completed', async () => {
    assert.ok(paypalProvider.isSupported('PAYMENT.SALE.COMPLETED'), 'Should support PAYMENT.SALE.COMPLETED');
  });

  test('supports-payment-sale-denied', async () => {
    assert.ok(paypalProvider.isSupported('PAYMENT.SALE.DENIED'), 'Should support PAYMENT.SALE.DENIED');
  });

  test('supports-payment-sale-refunded', async () => {
    assert.ok(paypalProvider.isSupported('PAYMENT.SALE.REFUNDED'), 'Should support PAYMENT.SALE.REFUNDED');
  });

  test('supports-checkout-order-approved', async () => {
    assert.ok(paypalProvider.isSupported('CHECKOUT.ORDER.APPROVED'), 'Should support CHECKOUT.ORDER.APPROVED');
  });

  test('supports-payment-capture-refunded', async () => {
    // One-time purchases this framework creates go through v2 Orders, and a
    // v2 capture refunds as PAYMENT.CAPTURE.REFUNDED, not the v1
    // PAYMENT.SALE.REFUNDED. Without it, a refund of a modern PayPal
    // purchase never enters the pipeline.
    assert.ok(paypalProvider.isSupported('PAYMENT.CAPTURE.REFUNDED'), 'Should support PAYMENT.CAPTURE.REFUNDED');
  });

  test('the-sibling-capture-events-stay-unsupported', async () => {
    // COMPLETED/PENDING/DENIED describe the capture this framework performs
    // ITSELF inside fetchResource('order'), so accepting them would process
    // one purchase twice. REVERSED is a money-out event like a refund, but
    // nothing here exercises it, so it waits for a payload of its own.
    for (const eventType of ['PAYMENT.CAPTURE.COMPLETED', 'PAYMENT.CAPTURE.PENDING', 'PAYMENT.CAPTURE.DENIED', 'PAYMENT.CAPTURE.REVERSED']) {
      assert.strictEqual(paypalProvider.isSupported(eventType), false, `${eventType} should not be accepted yet`);
    }
  });

  test('rejects-unsupported-event', async () => {
    assert.strictEqual(paypalProvider.isSupported('PAYMENT.ORDER.CREATED'), false, 'Should not support PAYMENT.ORDER.CREATED');
    assert.strictEqual(paypalProvider.isSupported('CUSTOMER.CREATED'), false, 'Should not support CUSTOMER.CREATED');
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
      parseWebhook({ event_type: 'BILLING.SUBSCRIPTION.ACTIVATED', resource: {} });
      assert.fail('Should have thrown');
    } catch (e) {
      assert.match(e.message, /Invalid/, 'Should mention invalid payload');
    }
  });

  test('throws-on-missing-event-type', async () => {
    try {
      parseWebhook({ id: 'WH-123', resource: {} });
      assert.fail('Should have thrown');
    } catch (e) {
      assert.match(e.message, /Invalid/, 'Should mention invalid payload');
    }
  });

  // ─── BILLING.SUBSCRIPTION.* events ───
  test('subscription-activated-category', async () => {
    const result = parseWebhook({
      id: 'WH-activated',
      event_type: 'BILLING.SUBSCRIPTION.ACTIVATED',
      resource: { id: 'I-SUB123', custom_id: 'uid:user-abc,orderId:ord-1' },
    });

    assert.strictEqual(result.category, 'subscription', 'Category should be subscription');
    assert.strictEqual(result.resourceType, 'subscription', 'Resource type should be subscription');
    assert.strictEqual(result.resourceId, 'I-SUB123', 'Resource ID should be subscription ID');
    assert.strictEqual(result.uid, 'user-abc', 'UID should come from custom_id');
    assert.strictEqual(result.eventId, 'WH-activated', 'Event ID should match');
    assert.strictEqual(result.eventType, 'BILLING.SUBSCRIPTION.ACTIVATED', 'Event type should match');
  });

  test('subscription-updated-category', async () => {
    const result = parseWebhook({
      id: 'WH-updated',
      event_type: 'BILLING.SUBSCRIPTION.UPDATED',
      resource: { id: 'I-SUB456', custom_id: 'uid:user-def,orderId:ord-2' },
    });

    assert.strictEqual(result.category, 'subscription', 'Category should be subscription');
    assert.strictEqual(result.resourceType, 'subscription', 'Resource type should be subscription');
    assert.strictEqual(result.resourceId, 'I-SUB456', 'Resource ID should match');
    assert.strictEqual(result.uid, 'user-def', 'UID should match');
  });

  test('subscription-cancelled-category', async () => {
    const result = parseWebhook({
      id: 'WH-cancelled',
      event_type: 'BILLING.SUBSCRIPTION.CANCELLED',
      resource: { id: 'I-SUB789', custom_id: 'uid:user-ghi,orderId:ord-3' },
    });

    assert.strictEqual(result.category, 'subscription', 'Category should be subscription');
    assert.strictEqual(result.resourceType, 'subscription', 'Resource type should be subscription');
    assert.strictEqual(result.resourceId, 'I-SUB789', 'Resource ID should match');
    assert.strictEqual(result.uid, 'user-ghi', 'UID should match');
  });

  test('subscription-suspended-category', async () => {
    const result = parseWebhook({
      id: 'WH-suspended',
      event_type: 'BILLING.SUBSCRIPTION.SUSPENDED',
      resource: { id: 'I-SUSPENDED', custom_id: 'uid:user-sus,orderId:ord-4' },
    });

    assert.strictEqual(result.category, 'subscription', 'Category should be subscription');
    assert.strictEqual(result.resourceType, 'subscription', 'Resource type should be subscription');
    assert.strictEqual(result.resourceId, 'I-SUSPENDED', 'Resource ID should match');
    assert.strictEqual(result.uid, 'user-sus', 'UID should match');
  });

  test('subscription-expired-category', async () => {
    const result = parseWebhook({
      id: 'WH-expired',
      event_type: 'BILLING.SUBSCRIPTION.EXPIRED',
      resource: { id: 'I-EXPIRED', custom_id: 'uid:user-exp,orderId:ord-5' },
    });

    assert.strictEqual(result.category, 'subscription', 'Category should be subscription');
    assert.strictEqual(result.resourceId, 'I-EXPIRED', 'Resource ID should match');
    assert.strictEqual(result.uid, 'user-exp', 'UID should match');
  });

  test('subscription-reactivated-category', async () => {
    const result = parseWebhook({
      id: 'WH-reactivated',
      event_type: 'BILLING.SUBSCRIPTION.RE-ACTIVATED',
      resource: { id: 'I-REACTIVATED', custom_id: 'uid:user-re,orderId:ord-6' },
    });

    assert.strictEqual(result.category, 'subscription', 'Category should be subscription');
    assert.strictEqual(result.resourceId, 'I-REACTIVATED', 'Resource ID should match');
    assert.strictEqual(result.uid, 'user-re', 'UID should match');
  });

  test('subscription-event-null-uid-when-no-custom-id', async () => {
    const result = parseWebhook({
      id: 'WH-no-uid',
      event_type: 'BILLING.SUBSCRIPTION.ACTIVATED',
      resource: { id: 'I-NO-UID' },
    });

    assert.strictEqual(result.uid, null, 'UID should be null when no custom_id');
    assert.strictEqual(result.category, 'subscription', 'Category should still be subscription');
  });

  test('subscription-event-null-uid-when-empty-custom-id', async () => {
    const result = parseWebhook({
      id: 'WH-empty-uid',
      event_type: 'BILLING.SUBSCRIPTION.ACTIVATED',
      resource: { id: 'I-EMPTY-UID', custom_id: '' },
    });

    assert.strictEqual(result.uid, null, 'UID should be null when custom_id is empty');
  });

  // ─── PAYMENT.SALE.COMPLETED: subscription payment ───
  test('sale-completed-subscription-payment', async () => {
    const result = parseWebhook({
      id: 'WH-sale-sub',
      event_type: 'PAYMENT.SALE.COMPLETED',
      resource: {
        id: 'SALE-123',
        billing_agreement_id: 'I-SUB-BILLING',
        custom_id: 'uid:user-sale,orderId:ord-sale',
      },
    });

    assert.strictEqual(result.category, 'subscription', 'Subscription sale → subscription category');
    assert.strictEqual(result.resourceType, 'subscription', 'Should fetch subscription, not sale');
    assert.strictEqual(result.resourceId, 'I-SUB-BILLING', 'Resource ID should be the subscription ID');
    assert.strictEqual(result.uid, 'user-sale', 'UID from custom_id');
  });

  test('sale-completed-no-billing-agreement-skipped', async () => {
    const result = parseWebhook({
      id: 'WH-sale-onetime',
      event_type: 'PAYMENT.SALE.COMPLETED',
      resource: {
        id: 'SALE-456',
        // No billing_agreement_id → not a subscription payment
      },
    });

    assert.strictEqual(result.category, null, 'No billing agreement → null category (skipped)');
    assert.strictEqual(result.resourceType, null, 'No resource type');
    assert.strictEqual(result.resourceId, null, 'No resource ID');
  });

  // ─── PAYMENT.SALE.DENIED: subscription payment failure ───
  test('sale-denied-subscription-payment', async () => {
    const result = parseWebhook({
      id: 'WH-sale-denied',
      event_type: 'PAYMENT.SALE.DENIED',
      resource: {
        id: 'SALE-DENIED',
        billing_agreement_id: 'I-SUB-DENIED',
        custom_id: 'uid:user-denied,orderId:ord-denied',
      },
    });

    assert.strictEqual(result.category, 'subscription', 'Denied subscription sale → subscription');
    assert.strictEqual(result.resourceType, 'subscription', 'Should fetch subscription');
    assert.strictEqual(result.resourceId, 'I-SUB-DENIED', 'Resource ID should be subscription ID');
    assert.strictEqual(result.uid, 'user-denied', 'UID from custom_id');
  });

  test('sale-denied-no-billing-agreement-skipped', async () => {
    const result = parseWebhook({
      id: 'WH-sale-denied-onetime',
      event_type: 'PAYMENT.SALE.DENIED',
      resource: { id: 'SALE-DENIED-OT' },
    });

    assert.strictEqual(result.category, null, 'No billing agreement → null (skipped)');
  });

  // ─── PAYMENT.SALE.REFUNDED ───
  test('sale-refunded-subscription-linked', async () => {
    const result = parseWebhook({
      id: 'WH-refund-sub',
      event_type: 'PAYMENT.SALE.REFUNDED',
      resource: {
        id: 'REFUND-123',
        billing_agreement_id: 'I-SUB-REFUND',
        custom_id: 'uid:user-refund,orderId:ord-refund',
      },
    });

    assert.strictEqual(result.category, 'subscription', 'Subscription refund → subscription');
    assert.strictEqual(result.resourceType, 'subscription', 'Should fetch subscription');
    assert.strictEqual(result.resourceId, 'I-SUB-REFUND', 'Resource ID should be subscription ID');
    assert.strictEqual(result.refundId, 'REFUND-123', 'The refund\'s own id survives the reassignment: its amounts are looked up by it');
    assert.strictEqual(result.uid, 'user-refund', 'UID from custom_id');
  });

  test('sale-refunded-no-billing-agreement-is-one-time', async () => {
    // A refunded sale with no billing agreement behind it is the refund of a
    // one-time purchase. Dropping it (category null) would keep that refund
    // out of the pipeline entirely, the same rule the Stripe provider follows.
    const result = parseWebhook({
      id: 'WH-refund-onetime',
      event_type: 'PAYMENT.SALE.REFUNDED',
      resource: {
        id: 'REFUND-OT',
        sale_id: 'SALE-OT',
        custom_id: 'uid:user-onetime-refund,orderId:ord-onetime,productId:credits-100',
      },
    });

    assert.strictEqual(result.category, 'one-time', 'No billing agreement → one-time refund');
    assert.strictEqual(result.resourceType, 'sale', 'The sale the refund reversed is the resource');
    assert.strictEqual(result.resourceId, 'SALE-OT', 'Resource ID should be the sale ID');
    assert.strictEqual(result.refundId, 'REFUND-OT', 'The refund\'s own id survives the reassignment: its amounts are looked up by it');
    assert.strictEqual(result.uid, 'user-onetime-refund', 'UID from custom_id');
  });

  test('sale-refunded-falls-back-to-the-refund-id', async () => {
    // Not every refund resource names its sale; the refund itself is then
    // the only id the event carries
    const result = parseWebhook({
      id: 'WH-refund-onetime-no-sale',
      event_type: 'PAYMENT.SALE.REFUNDED',
      resource: { id: 'REFUND-OT-BARE' },
    });

    assert.strictEqual(result.category, 'one-time', 'No billing agreement → one-time refund');
    assert.strictEqual(result.resourceId, 'REFUND-OT-BARE', 'Resource ID falls back to the refund ID');
    assert.strictEqual(result.uid, null, 'A refund carrying no custom_id resolves its uid downstream');
  });

  // ─── CHECKOUT.ORDER.APPROVED: one-time order ───
  test('order-approved-one-time', async () => {
    const result = parseWebhook({
      id: 'WH-order-approved',
      event_type: 'CHECKOUT.ORDER.APPROVED',
      resource: {
        id: 'ORDER-123',
        purchase_units: [{
          custom_id: 'uid:user-order,orderId:ord-order,productId:credits-100',
        }],
      },
    });

    assert.strictEqual(result.category, 'one-time', 'Category should be one-time');
    assert.strictEqual(result.resourceType, 'order', 'Resource type should be order');
    assert.strictEqual(result.resourceId, 'ORDER-123', 'Resource ID should be the order ID');
    assert.strictEqual(result.uid, 'user-order', 'UID should come from purchase_units custom_id');
    assert.strictEqual(result.eventType, 'CHECKOUT.ORDER.APPROVED', 'Event type should match');
  });

  test('order-approved-null-uid-when-no-purchase-units', async () => {
    const result = parseWebhook({
      id: 'WH-order-no-units',
      event_type: 'CHECKOUT.ORDER.APPROVED',
      resource: { id: 'ORDER-NO-UNITS' },
    });

    assert.strictEqual(result.category, 'one-time', 'Category should still be one-time');
    assert.strictEqual(result.resourceType, 'order', 'Resource type should be order');
    assert.strictEqual(result.uid, null, 'UID should be null when no purchase_units');
  });

  test('order-approved-names-the-person-of-its-own-custom-id', async () => {
    const result = parseWebhook({
      id: 'WH-order-own-custom-id',
      event_type: 'CHECKOUT.ORDER.APPROVED',
      resource: { id: 'ORDER-OWN-ID', custom_id: 'uid:user-own-id,orderId:ord-own-id', purchase_units: [{ reference_id: 'default' }] },
    });

    assert.strictEqual(result.uid, 'user-own-id', 'UID from the order\'s own custom_id when no purchase unit carries one');
  });

  test('order-approved-null-uid-when-empty-custom-id', async () => {
    const result = parseWebhook({
      id: 'WH-order-empty',
      event_type: 'CHECKOUT.ORDER.APPROVED',
      resource: {
        id: 'ORDER-EMPTY',
        purchase_units: [{ custom_id: '' }],
      },
    });

    assert.strictEqual(result.uid, null, 'UID should be null when custom_id is empty');
    assert.strictEqual(result.category, 'one-time', 'Category should still be one-time');
  });

  // ─── Custom ID parsing edge cases ───
  test('custom-id-with-colon-in-uid', async () => {
    const result = parseWebhook({
      id: 'WH-colon',
      event_type: 'BILLING.SUBSCRIPTION.ACTIVATED',
      resource: {
        id: 'I-COLON',
        custom_id: 'uid:firebase:auth:user123,orderId:ord-c',
      },
    });

    assert.strictEqual(result.uid, 'firebase:auth:user123', 'Should handle colons in uid value');
  });

  test('custom-id-uid-only', async () => {
    const result = parseWebhook({
      id: 'WH-uid-only',
      event_type: 'BILLING.SUBSCRIPTION.ACTIVATED',
      resource: {
        id: 'I-UID-ONLY',
        custom_id: 'uid:user-only',
      },
    });

    assert.strictEqual(result.uid, 'user-only', 'Should parse uid without orderId');
  });

  // ─── Raw passthrough ───
  test('raw-contains-full-event', async () => {
    const event = {
      id: 'WH-raw',
      event_type: 'BILLING.SUBSCRIPTION.UPDATED',
      resource: { id: 'I-RAW', custom_id: 'uid:user-raw,orderId:ord-raw' },
      extra_field: 'preserved',
    };

    const result = parseWebhook(event);
    assert.strictEqual(result.raw, event, 'Raw should be the full event object');
    assert.strictEqual(result.raw.extra_field, 'preserved', 'Extra fields preserved in raw');
  });

  // ─── Unsupported event type passthrough ───
  test('unsupported-event-returns-null-category', async () => {
    const result = parseWebhook({
      id: 'WH-unsupported',
      event_type: 'PAYMENT.ORDER.CREATED',
      resource: { id: 'ORDER-123' },
    });

    assert.strictEqual(result.category, null, 'Unsupported event → null category');
    assert.strictEqual(result.resourceType, null, 'No resource type');
    assert.strictEqual(result.resourceId, null, 'No resource ID');
    assert.strictEqual(result.eventId, 'WH-unsupported', 'Should still return event ID');
    assert.strictEqual(result.eventType, 'PAYMENT.ORDER.CREATED', 'Should still return event type');
  });

  // ─── Real PayPal sandbox fixtures ───
  test('fixture-subscription-activated-parses-correctly', async () => {
    const result = parseWebhook({
      id: 'WH-fixture-sub',
      event_type: 'BILLING.SUBSCRIPTION.ACTIVATED',
      resource: FIXTURE_SUBSCRIPTION_ACTIVE,
    });

    assert.strictEqual(result.category, 'subscription', 'Category should be subscription');
    assert.strictEqual(result.resourceType, 'subscription', 'Resource type should be subscription');
    assert.strictEqual(result.resourceId, 'I-MTPRX0B9LV4R', 'Resource ID from fixture');
    assert.strictEqual(result.uid, 'test-user-789', 'UID from fixture custom_id');
    assert.strictEqual(result.eventType, 'BILLING.SUBSCRIPTION.ACTIVATED', 'Event type should match');
  });

  test('fixture-order-approved-parses-correctly', async () => {
    const result = parseWebhook({
      id: 'WH-fixture-order',
      event_type: 'CHECKOUT.ORDER.APPROVED',
      resource: FIXTURE_ORDER_APPROVED,
    });

    assert.strictEqual(result.category, 'one-time', 'Category should be one-time');
    assert.strictEqual(result.resourceType, 'order', 'Resource type should be order');
    assert.strictEqual(result.resourceId, '5UX02069M9686893E', 'Resource ID from fixture');
    assert.strictEqual(result.uid, 'test-user-123', 'UID from fixture purchase_units custom_id');
    assert.strictEqual(result.eventType, 'CHECKOUT.ORDER.APPROVED', 'Event type should match');
  });

  // ─── PAYMENT.CAPTURE.REFUNDED: the v2 one-time refund ───
  test('fixture-capture-refunded-is-a-one-time-refund', async () => {
    // The v2 refund resource names the CAPTURE it reversed through its
    // HATEOAS `up` link: there is no parent_payment to walk, and the
    // capture reads back at /v2/payments/captures/{id}.
    const result = parseWebhook({
      id: 'WH-fixture-capture-refund',
      event_type: 'PAYMENT.CAPTURE.REFUNDED',
      resource: FIXTURE_CAPTURE_REFUNDED,
    });

    assert.strictEqual(result.category, 'one-time', 'Category should be one-time');
    assert.strictEqual(result.resourceType, 'capture', 'The capture the refund reversed is the resource');
    assert.strictEqual(result.resourceId, '2GG279541U471931P', 'Resource ID is the capture from the up link');
    assert.strictEqual(result.uid, 'test-user-123', 'UID from the refund custom_id');
    assert.strictEqual(result.eventType, 'PAYMENT.CAPTURE.REFUNDED', 'Event type should match');
  });

  test('capture-refunded-reads-an-explicit-capture-id-first', async () => {
    const result = parseWebhook({
      id: 'WH-capture-refund-explicit',
      event_type: 'PAYMENT.CAPTURE.REFUNDED',
      resource: {
        id: 'REFUND-V2',
        capture_id: 'CAPTURE-EXPLICIT',
        custom_id: 'uid:user-capture,orderId:ord-capture,productId:credits-100',
        links: [{ href: 'https://api.paypal.com/v2/payments/captures/CAPTURE-FROM-LINK', rel: 'up', method: 'GET' }],
      },
    });

    assert.strictEqual(result.resourceId, 'CAPTURE-EXPLICIT', 'An explicit capture_id wins over the link');
    assert.strictEqual(result.refundId, 'REFUND-V2', 'The refund\'s own id survives the reassignment: its amounts are looked up by it');
    assert.strictEqual(result.uid, 'user-capture', 'UID from custom_id');
  });

  test('capture-refunded-without-a-capture-link-falls-back-to-the-refund-id', async () => {
    // Nothing names the capture: the refund itself is the only id the event
    // carries, same fallback the v1 sale path takes.
    const result = parseWebhook({
      id: 'WH-capture-refund-bare',
      event_type: 'PAYMENT.CAPTURE.REFUNDED',
      resource: { id: 'REFUND-BARE' },
    });

    assert.strictEqual(result.category, 'one-time', 'Still a one-time refund');
    assert.strictEqual(result.resourceId, 'REFUND-BARE', 'Resource ID falls back to the refund ID');
    assert.strictEqual(result.uid, null, 'A refund carrying no custom_id resolves its uid downstream');
  });

  test('capture-refunded-ignores-links-that-are-not-captures', async () => {
    // A `up` link pointing at the ORDER (not a capture) is not a capture id.
    const result = parseWebhook({
      id: 'WH-capture-refund-order-link',
      event_type: 'PAYMENT.CAPTURE.REFUNDED',
      resource: {
        id: 'REFUND-ORDER-LINK',
        links: [
          { href: 'https://api.paypal.com/v2/payments/refunds/REFUND-ORDER-LINK', rel: 'self', method: 'GET' },
          { href: 'https://api.paypal.com/v2/checkout/orders/ORDER-123', rel: 'up', method: 'GET' },
        ],
      },
    });

    assert.strictEqual(result.resourceId, 'REFUND-ORDER-LINK', 'Only a captures link names a capture');
  });
});
