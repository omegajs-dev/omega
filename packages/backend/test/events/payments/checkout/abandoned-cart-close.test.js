/**
 * Only a completed purchase closes the owner's abandoned cart, and only one that exists:
 * a paid subscription start (a trial start included), a win-back and a one-time purchase
 * close an open cart, while a failed payment, a refund and a renewal leave it as it is.
 * No payment event creates a cart, and a cart already closed takes no second write.
 *
 * The real trigger over a project of the case's own on the emulator (_webhook-harness.js);
 * a refund's Stripe answers are its one stand-in.
 */
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const onWrite = loadHandler(require.resolve('../../../../dist/omega/events/firestore/payments-webhooks/on-write.js'));
const { CONFIG, runTrigger, subscriptionPayload, subscriberDocs, stripeAccount, stripeRefund, stamp } = require('../../../lib/_webhook-harness.js');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../../lib/_own-omega.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-abandoned-cart-close-uid';
const ORDER_ID = '_test-abandoned-cart-close-order';
const RESOURCE_ID = '_test-abandoned-cart-close-sub';
const EVENT_ID = '_test-abandoned-cart-close-evt';
const CART_PATH = `payments-carts/${UID}`;

const nowUNIX = () => Math.floor(Date.now() / 1000);

/** An open cart of the owner's at <status>, last touched at a time no run writes */
function storedCart(status = 'pending') {
  return {
    id: UID,
    owner: UID,
    status,
    productId: 'premium',
    type: 'subscription',
    frequency: 'monthly',
    reminderIndex: 1,
    nextReminderAt: 1900000900,
    metadata: {
      created: stamp(1900000000),
      updated: stamp(1900000000),
    },
  };
}

/** A user on basic, who has never paid */
const basicUser = () => ({ auth: { uid: UID, email: 'cart-close@test.dev' }, subscription: { product: { id: 'basic', name: 'Basic' }, status: 'active' } });

/** The owner's subscription to Premium on the test provider, as last written, at <status> */
function premiumOf(status) {
  return {
    product: { id: 'premium', name: 'Premium' },
    status,
    trial: { claimed: false },
    cancellation: { pending: false },
    payment: { provider: 'test', resourceId: RESOURCE_ID, orderId: ORDER_ID, frequency: 'monthly', unitAmount: 499, currency: 'USD' },
  };
}

/** The subscription resource the test provider sends: active Premium, `fields` over it */
const subscriptionResource = (fields = {}) => ({ ...subscriptionPayload({ uid: UID, orderId: ORDER_ID, resourceId: RESOURCE_ID }), ...fields });

// Each event below, as the webhook route stores it, and what the owner holds before it
const EVENTS = {
  'new-subscription': () => ({ eventType: 'customer.subscription.created', seed: { [`users/${UID}`]: basicUser() } }),
  trial: () => ({
    eventType: 'customer.subscription.created',
    payload: subscriptionResource({ status: 'trialing', trial_start: nowUNIX(), trial_end: nowUNIX() + 14 * 86400 }),
    seed: { [`users/${UID}`]: basicUser() },
  }),
  'subscription-winback': () => ({
    eventType: 'customer.subscription.created',
    seed: subscriberDocs({ uid: UID, orderId: ORDER_ID, resourceId: RESOURCE_ID, provider: 'test', subscription: premiumOf('cancelled') }),
  }),
  'purchase-completed': () => ({
    eventType: 'checkout.session.completed',
    category: 'one-time',
    resourceType: 'session',
    payload: { id: RESOURCE_ID, object: 'checkout.session', mode: 'payment', status: 'complete', amount_total: 499, currency: 'usd', metadata: { uid: UID, orderId: ORDER_ID, productId: 'premium' } },
    seed: { [`users/${UID}`]: basicUser() },
  }),
  'payment-failed': () => ({
    eventType: 'customer.subscription.updated',
    payload: subscriptionResource({ status: 'past_due' }),
    seed: subscriberDocs({ uid: UID, orderId: ORDER_ID, resourceId: RESOURCE_ID, provider: 'test', subscription: premiumOf('active') }),
  }),
  'purchase-failed': () => ({
    eventType: 'invoice.payment_failed',
    category: 'one-time',
    resourceType: 'invoice',
    payload: { id: RESOURCE_ID, object: 'invoice', billing_reason: 'manual', amount_due: 499, amount_paid: 0, status: 'open', metadata: { uid: UID, orderId: ORDER_ID, productId: 'premium' } },
    seed: { [`users/${UID}`]: basicUser() },
  }),
  renewal: () => ({
    eventType: 'invoice.payment_succeeded',
    seed: subscriberDocs({ uid: UID, orderId: ORDER_ID, resourceId: RESOURCE_ID, provider: 'test', subscription: premiumOf('active') }),
  }),
};

/**
 * Process the named event once over the owner's <cart> (none when null)
 * @param {string} name - A key of EVENTS
 * @param {object|null} cart - The cart the owner holds
 * @param {object} [options] - runTrigger's `failPath`
 * @returns {Promise<{ store: Map, logs: string[], calls: object[], webhook: object, cart: object|undefined }>}
 */
async function processed(name, cart, options = {}) {
  const { seed, ...event } = EVENTS[name]();
  const { store, logs, calls } = await runTrigger({
    uid: UID,
    orderId: ORDER_ID,
    resourceId: RESOURCE_ID,
    eventId: EVENT_ID,
    ...event,
    seed: { ...seed, ...(cart ? { [CART_PATH]: cart } : {}) },
    ...options,
  });
  const webhook = store.get(`payments-webhooks/${EVENT_ID}`);

  assert.strictEqual(webhook.status, 'completed', `the event completes, got ${webhook.status}: ${webhook.error || 'no error'}; the run logged: ${logs.join(' | ').slice(0, 3000)}`);

  return { store, logs, calls, webhook, cart: store.get(CART_PATH) };
}

// A refund of the owner's on Stripe, which the test provider does not send
const refund = stripeRefund({
  uid: UID,
  orderId: ORDER_ID,
  subscriptionId: RESOURCE_ID,
  invoiceId: 'in_test_abandoned_cart_close',
  chargeId: 'ch_test_abandoned_cart_close',
  intentId: 'pi_test_abandoned_cart_close',
  checkoutId: 'cs_test_abandoned_cart_close',
  refundId: 're_test_abandoned_cart_close',
  eventId: EVENT_ID,
});

/** The charge.refunded envelope Stripe sends for <charge> */
function refundEnvelope(charge) {
  const { refunds, ...rest } = charge;

  return { id: EVENT_ID, type: 'charge.refunded', data: { object: { object: 'charge', ...rest, refunds: { object: 'list', data: refunds } } } };
}

describe('Payment webhook trigger: only a completed purchase closes the owner\'s cart', () => {
  test('a paid subscription start for a user with no cart creates none', async () => {
    const { store } = await processed('new-subscription', null);

    assert.strictEqual(store.get(CART_PATH), undefined, 'no payments-carts document exists afterwards');
  });

  test('a paid subscription start closes a pending cart and logs it', async () => {
    const { cart, webhook, logs } = await processed('new-subscription', storedCart());

    assert.strictEqual(webhook.transition, 'new-subscription', 'the event is a paid subscription start');
    assert.strictEqual(cart.status, 'completed');
    assert.ok(logs.some((line) => line.includes(`Updated payments-carts/${UID}: status=completed`)), `the run logs the close; it logged: ${logs.join(' | ').slice(0, 3000)}`);
  });

  test('a trial start closes a pending cart', async () => {
    const { cart, webhook, store } = await processed('trial', storedCart());

    assert.strictEqual(webhook.transition, 'new-subscription', 'the event is a subscription start');
    assert.strictEqual(store.get(`users/${UID}`).subscription.trial.claimed, true, 'with a trial claimed');
    assert.strictEqual(cart.status, 'completed');
  });

  test('a win-back closes a pending cart', async () => {
    const { cart, webhook } = await processed('subscription-winback', storedCart());

    assert.strictEqual(webhook.transition, 'subscription-winback', 'the event is a win-back');
    assert.strictEqual(cart.status, 'completed');
  });

  test('a completed one-time purchase closes a pending cart', async () => {
    const { cart, webhook } = await processed('purchase-completed', storedCart());

    assert.strictEqual(webhook.transition, 'purchase-completed', 'the event is a completed one-time purchase');
    assert.strictEqual(cart.status, 'completed');
  });

  for (const name of ['payment-failed', 'purchase-failed']) {
    test(`a failed payment (${name}) leaves a pending cart as it is`, async () => {
      const { cart, webhook } = await processed(name, storedCart());

      assert.strictEqual(webhook.transition, name, `the event is ${name}`);
      assert.strictEqual(cart.status, 'pending', 'the cart is still open');
      assert.deepStrictEqual(cart.metadata.updated, storedCart().metadata.updated, 'and untouched');
    });
  }

  test('a subscription refund (payment-refunded) leaves a pending cart as it is', async () => {
    const { store } = await refund.deliver({
      stripe: refund.subscriptionAccount(),
      envelope: refundEnvelope(refund.refundedCharge({})),
      seed: { ...refund.subscriberDocs(), [CART_PATH]: storedCart() },
    });
    const cart = store.get(CART_PATH);

    assert.strictEqual(store.get(`payments-webhooks/${EVENT_ID}`).transition, 'payment-refunded', 'the event is a subscription refund');
    assert.strictEqual(cart.status, 'pending', 'the cart is still open');
    assert.deepStrictEqual(cart.metadata.updated, storedCart().metadata.updated, 'and untouched');
  });

  test('a one-time refund (purchase-refunded) leaves a pending cart as it is', async () => {
    const charge = refund.refundedCharge({ uid: UID, orderId: ORDER_ID, productId: 'premium' });
    const { store } = await refund.deliver({
      stripe: stripeAccount({ charges: [charge] }),
      envelope: refundEnvelope(charge),
      seed: { ...refund.oneTimeOrder(), [CART_PATH]: storedCart() },
    });
    const cart = store.get(CART_PATH);

    assert.strictEqual(store.get(`payments-webhooks/${EVENT_ID}`).transition, 'purchase-refunded', 'the event is a one-time refund');
    assert.strictEqual(cart.status, 'pending', 'the cart is still open');
    assert.deepStrictEqual(cart.metadata.updated, storedCart().metadata.updated, 'and untouched');
  });

  test('a renewal that names no transition leaves a pending cart unchanged', async () => {
    const { cart, webhook } = await processed('renewal', storedCart());

    assert.strictEqual(webhook.transition, null, 'the event names no transition');
    assert.deepStrictEqual(cart, storedCart());
  });

  test('a completed purchase closes an exhausted cart', async () => {
    const { cart } = await processed('new-subscription', storedCart('exhausted'));

    assert.strictEqual(cart.status, 'completed');
  });

  test('a fresh completed purchase writes nothing to a cart already completed', async () => {
    const { cart, webhook } = await processed('new-subscription', storedCart('completed'));

    assert.strictEqual(webhook.transition, 'new-subscription', 'the event is a completed purchase, so the close is reached');
    assert.deepStrictEqual({ status: cart.status, updated: cart.metadata.updated }, { status: 'completed', updated: storedCart().metadata.updated }, 'the completed cart takes no write');
  });

  test('the same completed purchase processed a second time leaves the close the first run wrote', async () => {
    const { seed, eventType } = EVENTS['new-subscription']();
    const webhookDoc = {
      id: EVENT_ID,
      provider: 'test',
      status: 'pending',
      raw: { id: EVENT_ID, type: eventType, data: { object: subscriptionResource() } },
      owner: UID,
      event: { type: eventType, category: 'subscription', resourceType: 'subscription', resourceId: RESOURCE_ID, refundId: null, chargeId: null },
      metadata: { created: { timestampUNIX: nowUNIX() } },
    };
    const own = await ownFirestore({ docs: { [`payments-webhooks/${EVENT_ID}`]: webhookDoc, ...seed, [CART_PATH]: storedCart() }, authUids: [UID] });
    const { ctx, logs } = ownContext(ownOmega({ config: CONFIG, admin: own.admin }));
    // The second pass is a redelivery: the doc it is handed already completed once
    const run = (before) => onWrite({ ctx, change: { before: { data: () => before }, after: { data: () => webhookDoc } }, context: { params: { eventId: EVENT_ID } } });

    await run(webhookDoc);
    const first = await own.read(CART_PATH);
    assert.strictEqual(first.status, 'completed', `the first run closes the cart; it logged: ${logs.join(' | ').slice(0, 3000)}`);

    await own.admin.firestore().doc(`payments-webhooks/${EVENT_ID}`).update({ status: 'pending' });
    await run({ ...webhookDoc, status: 'completed' });
    assert.strictEqual((await own.read(`payments-webhooks/${EVENT_ID}`)).status, 'completed', 'the second run went to its end');
    assert.deepStrictEqual((await own.read(CART_PATH)).metadata.updated, first.metadata.updated, 'the second run writes nothing to the completed cart');
  });

  test('a cart whose write fails never fails the purchase: the order and user writes land and the cart error is logged', async () => {
    const { store, calls } = await processed('new-subscription', storedCart(), { failPath: CART_PATH });

    assert.strictEqual(store.get(`users/${UID}`).subscription.product.id, 'premium', 'the user\'s subscription is written');
    assert.ok(store.get(`payments-orders/${ORDER_ID}`), 'and the order');
    assert.strictEqual(store.get(CART_PATH).status, 'pending', 'the cart write did not land');
    assert.ok(
      calls.some(({ level, line }) => level === 'error' && line.includes('payments-carts')),
      `the run logs the cart error; it logged: ${calls.map(({ level, line }) => `${level}: ${line}`).join(' | ').slice(0, 3000)}`,
    );
  });
});
