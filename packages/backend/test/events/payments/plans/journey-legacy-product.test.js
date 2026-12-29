/**
 * Test: Payment Journey - Legacy Product ID Resolution
 * An existing subscriber's webhook carries a product ID from before a product migration:
 * resolveProduct() maps it through stripe.legacyProductIds[] to the current product.
 *
 * Flow:
 * 1. Find a config product that has stripe.legacyProductIds; with none (a brand without
 *    one; the sandbox brand's premium product has one) the whole flow skips
 * 2. Send a customer.subscription.created webhook with the legacy product ID in plan.product
 * 3. Verify: subscription.product.id resolves to the correct (current) product ID, at the
 *    price that subscriber pays, never at the one the config sells the product for today
 */

const { subscriptionItems } = require('../../../../dist/omega/libraries/payment/providers/test.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');

// What the subscriber has paid each month since before the migration
const OLD_UNIT_AMOUNT = 123;

describe('Payment journey: webhook with legacy product ID → correct product resolution', () => {
  const state = {};
  const step = steps();

  test('find-product-with-legacy-ids', step(async (t) => {
    const { accounts, config } = await emulator();
    const uid = accounts['journey-payments-legacy-product'].uid;
    state.uid = uid;

    // Find a paid product that has legacy Stripe product IDs configured
    const productWithLegacy = config.payment?.products?.find(
      p => p.id !== 'basic'
        && p.unitAmount?.monthly
        && p.stripe?.legacyProductIds?.length > 0,
    );

    // A step that skips itself skips each later step with its reason
    if (!productWithLegacy) return t.skip('no monthly product of this config has stripe.legacyProductIds');

    state.productId = productWithLegacy.id;
    state.productName = productWithLegacy.name;
    state.currentStripeProductId = productWithLegacy.stripe.productId;
    state.legacyStripeProductId = productWithLegacy.stripe.legacyProductIds[0];

    assert.ok(state.legacyStripeProductId, 'Legacy product ID should exist');
    assert.notStrictEqual(state.legacyStripeProductId, state.currentStripeProductId, 'Legacy ID should differ from current ID');
    assert.notStrictEqual(productWithLegacy.unitAmount.monthly, OLD_UNIT_AMOUNT, 'The price of today should differ from the old one');
  }));

  test('send-webhook-with-legacy-product-id', step(async () => {
    const { http, config } = await emulator();

    const futureDate = new Date();
    futureDate.setMonth(futureDate.getMonth() + 1);

    state.legacyEventId = `_test-evt-journey-legacy-prod-${Date.now()}`;
    state.subscriptionId = `sub_test_legacy_${Date.now()}`;
    // The pipeline writes an order only for a webhook that names one
    state.orderId = `_test-order-journey-legacy-prod-${Date.now()}`;

    // Send a subscription created webhook with the LEGACY product ID
    // This simulates an existing subscriber whose Stripe subscription still
    // references the old product ID from before migration
    const response = await http.as('none').post(`omega/payments/webhook?provider=test&key=${config.webhookKey}`, {
      id: state.legacyEventId,
      type: 'customer.subscription.created',
      data: {
        object: {
          id: state.subscriptionId,
          object: 'subscription',
          status: 'active',
          metadata: { uid: state.uid, orderId: state.orderId },
          cancel_at_period_end: false,
          canceled_at: null,
          start_date: Math.floor(Date.now() / 1000),
          trial_start: null,
          trial_end: null,
          // KEY: use the LEGACY product ID, not the current one
          items: subscriptionItems({
            product: state.legacyStripeProductId,
            interval: 'month',
            periodStart:Math.floor(Date.now() / 1000),
            periodEnd:Math.floor(futureDate.getTime() / 1000),
            unitAmount: OLD_UNIT_AMOUNT,
            currency: 'usd',
          }),
        },
      },
    });

    assertSuccess(response, 'Webhook with legacy product ID should be accepted');
  }));

  test('legacy-product-resolved-correctly', step(async (t) => {
    const { firestore } = await emulator();

    // Wait for webhook to complete
    await t.waitFor(async () => {
      const doc = await firestore.get(`payments-webhooks/${state.legacyEventId}`);
      assert.ok(doc?.status === 'completed' || doc?.status === 'failed');
    }, { timeout: 15000, interval: 500 });

    const webhookDoc = await firestore.get(`payments-webhooks/${state.legacyEventId}`);
    assert.strictEqual(webhookDoc.status, 'completed', 'Webhook should complete successfully');
    assert.strictEqual(webhookDoc.transition, 'new-subscription', 'Transition should be new-subscription');

    // Core assertion: the legacy product ID resolved to the correct current product
    const userDoc = await firestore.get(`users/${state.uid}`);
    assert.strictEqual(userDoc.subscription.product.id, state.productId, `Legacy product ID "${state.legacyStripeProductId}" should resolve to "${state.productId}" (not "basic")`);
    assert.strictEqual(userDoc.subscription.status, 'active', 'Status should be active');
    assert.strictEqual(userDoc.subscription.payment.provider, 'test', 'Provider should be test');
  }));

  test('order-doc-has-correct-product', step(async () => {
    const { firestore } = await emulator();

    const orderDoc = await firestore.get(`payments-orders/${state.orderId}`);
    assert.ok(orderDoc, `The webhook wrote order ${state.orderId}`);
    assert.strictEqual(orderDoc.unified?.product?.id, state.productId, `Order unified product should be "${state.productId}"`);
  }));

  test('account-and-order-hold-what-the-subscriber-pays', step(async () => {
    const { firestore } = await emulator();
    const { subscription } = await firestore.get(`users/${state.uid}`);
    const { unified } = await firestore.get(`payments-orders/${state.orderId}`);

    for (const { payment } of [subscription, unified]) {
      assert.deepStrictEqual([payment.unitAmount, payment.currency], [OLD_UNIT_AMOUNT, 'USD']);
    }
  }));
});
