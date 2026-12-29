/**
 * Test: Payment Journey - Declined Checkout (subscription)
 * Simulates: basic → POST /payments/intent { simulate: 'decline' } → suspended
 *            → payment recovers → active
 *
 * This journey reaches the decline THROUGH checkout: the test provider fires the
 * subscription in a dunning state plus its failed first invoice. Suspended is
 * the dunning ENTRY state, not an access state: the user holds the attempted
 * product but resolves to no access until the payment recovers.
 * Product-agnostic: resolves the first paid subscription product from config.
 */
const { User } = require('../../../../dist/omega/helpers/account.js');
const { subscriptionItems } = require('../../../../dist/omega/libraries/payment/providers/test.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');

describe('Payment journey: declined checkout → suspended (no access) → recovered', () => {
  const state = {};
  const step = steps();

  test('declined-checkout-suspends-user', step(async (t) => {
    const { http, accounts, firestore, config, payments } = await emulator();
    const uid = accounts['journey-payments-decline'].uid;

    // Resolve first paid subscription product. If the brand has none configured,
    // skip the entire journey: this is a config-gap, not a code failure.
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.type === 'subscription' && p.unitAmount);
    if (!paidProduct) {
      return t.skip('No paid subscription product configured in this brand');
    }

    state.uid = uid;
    state.paidProductId = paidProduct.id;
    state.product = payments.products[paidProduct.id];

    const response = await http.as('journey-payments-decline').post('omega/payments/intent', {
      provider: 'test',
      productId: paidProduct.id,
      frequency: state.product.frequency,
      simulate: 'decline',
    });

    assertSuccess(response, 'Intent should succeed: the checkout starts, the payment is what fails');
    state.orderId = response.data.orderId;

    // Wait for the declined subscription to land on the user
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${uid}`);
      assert.ok(userDoc?.subscription?.status === 'suspended');
    }, { timeout: 20000, interval: 500 });

    const userDoc = await firestore.get(`users/${uid}`);
    assert.strictEqual(userDoc.subscription.status, 'suspended', 'Status should be suspended after a declined checkout');
    assert.strictEqual(userDoc.subscription.product.id, paidProduct.id, 'Product should be the ATTEMPTED product');
    assert.strictEqual(userDoc.subscription.payment.orderId, state.orderId, 'Order ID should match the intent');

    state.subscriptionId = userDoc.subscription.payment.resourceId;
  }));

  test('suspended-grants-no-access', step(async () => {
    const { firestore } = await emulator();
    const userDoc = await firestore.get(`users/${state.uid}`);
    const resolved = new User(userDoc);

    assert.strictEqual(resolved.active, false, 'Suspended should grant no access');
    assert.strictEqual(resolved.plan, 'basic', 'Effective plan should fall back to basic');
    assert.strictEqual(resolved.trialing, false, 'A declined checkout should claim no trial');
  }));

  test('checkout-declined-transition-detected', step(async (t) => {
    const { firestore } = await emulator();
    // A user doc is 'active' on 'basic' from birth, so a FIRST-checkout decline
    // must not read as active → suspended (the renewal-dunning email): the
    // basic-before rule names it for what it is, a checkout the user watches fail.
    const snapshot = await t.waitFor(async () => {
      const query = await firestore.collection('payments-webhooks')
        .where('owner', '==', state.uid)
        .where('event.type', '==', 'customer.subscription.created')
        .limit(1)
        .get();

      assert.ok(!query.empty, 'the webhook doc is written');

      const status = query.docs[0].data().status;
      assert.ok(status === 'completed' || status === 'failed', `the webhook settles, got ${status}`);
      return query;
    }, { timeout: 30000, interval: 500 });

    const webhookDoc = snapshot.docs[0].data();

    assert.strictEqual(webhookDoc.status, 'completed', 'Subscription webhook should process cleanly');
    assert.strictEqual(webhookDoc.transition, 'checkout-declined', 'Transition should be checkout-declined, not the renewal-dunning payment-failed');
  }));

  test('failed-invoice-webhook-recorded', step(async (t) => {
    const { firestore } = await emulator();
    // The declined checkout fires TWO events: the dunning subscription, then its
    // failed first invoice (billing_reason: subscription_create)
    const snapshot = await t.waitFor(async () => {
      const query = await firestore.collection('payments-webhooks')
        .where('owner', '==', state.uid)
        .where('event.type', '==', 'invoice.payment_failed')
        .limit(1)
        .get();

      assert.ok(!query.empty, 'the webhook doc is written');

      const status = query.docs[0].data().status;
      assert.ok(status === 'completed' || status === 'failed', `the webhook settles, got ${status}`);
      return query;
    }, { timeout: 30000, interval: 500 });

    const webhookDoc = snapshot.docs[0].data();

    assert.strictEqual(webhookDoc.status, 'completed', 'Failed-invoice webhook should process cleanly');
    assert.strictEqual(webhookDoc.event.category, 'subscription', 'Category should be subscription');
    assert.strictEqual(webhookDoc.event.resourceId, state.subscriptionId, 'Resource ID should be the subscription');
    assert.strictEqual(webhookDoc.orderId, state.orderId, 'Webhook should resolve to the checkout order');

    // The subscription event already suspended the user, so the invoice event is
    // suspended → suspended: no second transition, no duplicate dunning email.
    assert.strictEqual(webhookDoc.transition, null, 'The failed invoice should not re-fire the dunning transition');
  }));

  test('order-doc-holds-the-attempted-product', step(async () => {
    const { firestore } = await emulator();
    const orderDoc = await firestore.get(`payments-orders/${state.orderId}`);

    assert.ok(orderDoc, 'Order doc should exist');
    assert.strictEqual(orderDoc.type, 'subscription', 'Type should be subscription');
    assert.strictEqual(orderDoc.owner, state.uid, 'Owner should match');
    assert.strictEqual(orderDoc.productId, state.paidProductId, 'Order should name the attempted product');
    assert.strictEqual(orderDoc.unified.status, 'suspended', 'Unified status should be suspended');
  }));

  test('intent-doc-reflects-webhook-outcome', step(async () => {
    const { firestore } = await emulator();
    const intentDoc = await firestore.get(`payments-intents/${state.orderId}`);

    assert.ok(intentDoc, 'Intent doc should exist');
    assert.strictEqual(intentDoc.id, state.orderId, 'ID should match orderId');

    // 'completed' means the PIPELINE completed, not that the payment succeeded:
    // the intent sync is outcome-blind. A decline that ends 'failed' needs the
    // pipeline's intent sync to read the payment outcome.
    assert.strictEqual(intentDoc.status, 'completed', 'Intent status tracks webhook processing, not payment outcome');
    assert.ok(intentDoc.metadata?.completed?.timestampUNIX > 0, 'Completed timestamp should be set');
    assert.strictEqual(intentDoc.simulate, undefined, 'simulate is request-only: never persisted');
  }));

  test('send-recovery-webhook', step(async () => {
    const { http, config, payments } = await emulator();
    const futureDate = new Date();
    futureDate.setMonth(futureDate.getMonth() + 1);

    state.recoveryEventId = `_test-evt-journey-decline-recover-${Date.now()}`;

    const response = await http.as('none').post(`omega/payments/webhook?provider=test&key=${config.webhookKey}`, {
      id: state.recoveryEventId,
      type: 'customer.subscription.updated',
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
          items: subscriptionItems({
            product: payments.stripeProductIds[state.paidProductId],
            interval: state.product.interval,
            periodStart:Math.floor(Date.now() / 1000),
            periodEnd:Math.floor(futureDate.getTime() / 1000),
          }),
        },
      },
    });

    assertSuccess(response, 'Recovery webhook should be accepted');
  }));

  test('recovered-subscription-grants-access', step(async (t) => {
    const { firestore } = await emulator();
    await t.waitFor(async () => {
      const doc = await firestore.get(`payments-webhooks/${state.recoveryEventId}`);
      assert.ok(doc?.status === 'completed');
    }, { timeout: 20000, interval: 500 });

    const webhookDoc = await firestore.get(`payments-webhooks/${state.recoveryEventId}`);
    assert.strictEqual(webhookDoc.transition, 'payment-recovered', 'Transition should be payment-recovered');

    const userDoc = await firestore.get(`users/${state.uid}`);
    assert.strictEqual(userDoc.subscription.status, 'active', 'Status should be active after recovery');
    assert.strictEqual(userDoc.subscription.product.id, state.paidProductId, `Product should still be ${state.paidProductId}`);

    const resolved = new User(userDoc);
    assert.strictEqual(resolved.active, true, 'Recovered subscription should grant access');
    assert.strictEqual(resolved.plan, state.paidProductId, 'Effective plan should be the paid product');
  }));
});
