/**
 * Test: POST /payments/cancel — only "already gone" force-cancels.
 *
 * A subscriber whose plan the provider says is cancelled gets their subscription reset
 * directly, so they can re-subscribe, and so does a suspended one whose provider record
 * is gone. Any other provider error (a network blip, a wrong key, a rate limit) returns
 * the failure with NOTHING written: it must never downgrade a paying user to Basic and
 * report success. Two layers: the classifier against REAL SDK error objects (Stripe's own
 * error classes, the exact strings the PayPal and Chargebee clients here throw), and the
 * route against a Stripe the case answers for, or one with no STRIPE_SECRET_KEY.
 */
const Stripe = require('stripe');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownOmega } = require('../../../lib/_own-omega.js');
const { buildUser, callHandler } = require('../../../lib/_route-harness.js');
const { stamp, paidSubscription, stripeAccount, stripeError, subscriberDocs, subscriptionPayload, withStripe, OTHER_MODE } = require('../../../lib/_webhook-harness.js');

const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../../../dist/omega/routes/payments/cancel/post.js'));
const isAlreadyGone = require('../../../../dist/omega/libraries/payment/provider-errors.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, applyEnv } = require('@omega.js/backend/test');

// Stripe unconfigured. Empty, not absent: the boot's .env cascade fills an absent name.
applyEnv({ STRIPE_SECRET_KEY: '' });

// A subscriber on a real provider, old enough to clear the age guard.
function subscriber(omega, { uid, status, provider }) {
  const lastYearUNIX = Math.floor(Date.now() / 1000) - (365 * 24 * 60 * 60);

  return buildUser({
    auth: { uid: uid, email: `${uid}@example.com` },
    roles: {},
    subscription: {
      product: { id: 'premium', name: 'Premium' },
      status: status,
      cancellation: { pending: false },
      payment: {
        provider: provider,
        resourceId: 'sub_test_provider_error',
        startDate: stamp(lastYearUNIX),
      },
    },
  });
}

// Cancel as the person does. Where the case answers nothing for Stripe it is unconfigured:
// StripeLib.init() throws, the transient failure closest to a real outage that can be
// produced offline.
function cancel(omega, user) {
  return callHandler({
    omega,
    handler,
    functionName: 'payments-cancel',
    user,
    data: { uid: user.auth.uid, confirmed: true, skipGuards: false, reason: null, feedback: null },
  });
}

describe('Payment cancel endpoint: provider error classification', () => {
  // ─── the route ───
  test('a-transient-failure-on-a-suspended-subscription-writes-nothing', async () => {
    const { firestore, omega } = await emulator();
    const uid = '_test-cancel-transient-suspended';
    const user = subscriber(omega, { uid, status: 'suspended', provider: 'stripe' });

    assert.strictEqual(await firestore.exists(`users/${uid}`), false, 'the case starts with no user doc to overwrite');

    const sent = await cancel(omega, user);

    assert.strictEqual(sent.code, 500, `A transient failure must reach the caller, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(await firestore.exists(`users/${uid}`), false, 'A transient failure must never write a cancelled subscription');
  });

  test('a-transient-failure-on-an-active-subscription-writes-nothing', async () => {
    const { firestore, omega } = await emulator();
    const uid = '_test-cancel-transient-active';
    const user = subscriber(omega, { uid, status: 'active', provider: 'stripe' });

    const sent = await cancel(omega, user);

    assert.strictEqual(sent.code, 500, `A transient failure must reach the caller, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(await firestore.exists(`users/${uid}`), false, 'A transient failure must never write a cancelled subscription');
  });

  test('the-failure-response-carries-no-sdk-detail', async () => {
    const { omega } = await emulator();
    const user = subscriber(omega, { uid: '_test-cancel-neutral-message', status: 'active', provider: 'stripe' });

    const sent = await cancel(omega, user);

    assert.strictEqual(sent.code, 500, `Expected the provider failure, got ${sent.code}`);
    assert.ok(!/STRIPE_SECRET_KEY/.test(`${sent.body}`), `The SDK detail must stay in the logs, got: ${sent.body}`);
    assert.match(`${sent.body}`, /could not cancel your subscription/i, 'The client should get the neutral message');
  });

  // ─── the route, where Stripe answers: only its clear word ends a plan ───
  const IDS = { uid: 'ada', orderId: 'order-1', resourceId: 'sub_1' };

  /** Cancel as a subscriber whose record and order have this status, with Stripe answered by `stripe`: what was sent, and the project. */
  async function cancelWhile(status, stripe) {
    const docs = subscriberDocs({ ...IDS, subscription: { ...paidSubscription(IDS), status } });
    const own = await ownFirestore({ docs, authUids: ['ada'] });
    const sent = await withStripe(stripe, () => cancel(ownOmega({ admin: own.admin }), buildUser(docs['users/ada'])));

    return { ...own, sent };
  }

  /** A Stripe that refuses every call about a subscription with this error. */
  const refusing = (kind, message) => ({
    subscriptions: Object.fromEntries(['retrieve', 'update', 'cancel'].map((call) => [call, async () => { throw stripeError(kind, message); }])),
  });

  for (const [what, status, subscriptions] of [
    ['an-active-subscription-stripe-says-is-cancelled', 'active', [{ ...subscriptionPayload(IDS), status: 'canceled', canceled_at: 1767225600 }]],
    ['a-suspended-subscription-stripe-does-not-have', 'suspended', []],
  ]) {
    test(`${what}-is-over-on-the-record-and-on-its-order`, async () => {
      const stripe = stripeAccount({ subscriptions });
      const { update } = stripe.subscriptions;
      // Stripe schedules nothing on a subscription that is cancelled
      stripe.subscriptions.update = async (...args) => {
        const held = await update(...args);
        if (held.status === 'canceled') throw stripeError('invalid', 'A canceled subscription can only update its cancellation_details and metadata.');

        return held;
      };

      const { sent, read } = await cancelWhile(status, stripe);

      assert.deepStrictEqual([sent.code, sent.body.ended], [200, true], JSON.stringify(sent.body));
      const { subscription } = await read('users/ada');
      assert.deepStrictEqual([subscription.status, subscription.product.id, subscription.cancellation.pending], ['cancelled', 'basic', false]);
      const { unified } = await read('payments-orders/order-1');
      assert.deepStrictEqual([unified.status, unified.cancellation?.pending], ['cancelled', false]);
    });
  }

  for (const [what, status, stripe] of [
    ['an-active-subscription-stripe-does-not-have', 'active', stripeAccount()],
    ['an-active-subscription-asked-about-with-a-key-of-the-other-mode', 'active', refusing('missing', OTHER_MODE.test)],
    ['a-suspended-subscription-asked-about-with-a-key-of-the-other-mode', 'suspended', refusing('missing', OTHER_MODE.live)],
    ['an-active-subscription-stripe-cannot-be-asked-about', 'active', stripeAccount({ unreachable: ['*'] })],
  ]) {
    test(`${what}-is-a-500-and-nothing-is-written`, async () => {
      const { sent, changed } = await cancelWhile(status, stripe);

      assert.strictEqual(sent.code, 500, JSON.stringify(sent.body));
      assert.deepStrictEqual(await changed(), []);
    });
  }

  // ─── the classifier: already gone ───
  test('classifies-a-stripe-missing-resource-as-gone', async () => {
    // The SDK's own error class, generated from the payload Stripe returns
    // for a subscription that does not exist.
    const error = Stripe.errors.StripeInvalidRequestError.generate({
      type: 'invalid_request_error',
      code: 'resource_missing',
      statusCode: 404,
      message: "No such subscription: 'sub_test_provider_error'",
    });

    assert.strictEqual(isAlreadyGone(error), true, 'Stripe resource_missing means the subscription is gone');
  });

  test('classifies-a-chargebee-404-as-gone', async () => {
    // The shape libraries/payment/providers/chargebee.js throws
    const error = new Error('Chargebee API 404: Sorry, we couldn\'t find that resource');
    error.statusCode = 404;

    assert.strictEqual(isAlreadyGone(error), true, 'A Chargebee 404 means the subscription is gone');
  });

  test('classifies-a-paypal-404-as-gone', async () => {
    // The shape libraries/payment/providers/paypal.js throws: status in the message only
    const error = new Error('PayPal API 404: The specified resource does not exist.');

    assert.strictEqual(isAlreadyGone(error), true, 'A PayPal 404 means the subscription is gone');
  });

  // ─── the classifier: everything else ───
  for (const [key, message] of Object.entries(OTHER_MODE)) {
    test(`does-not-classify-a-subscription-of-the-other-mode-as-gone-for-a-${key}-key`, async () => {
      const error = Stripe.errors.StripeInvalidRequestError.generate({ type: 'invalid_request_error', code: 'resource_missing', statusCode: 404, message });

      assert.strictEqual(isAlreadyGone(error), false, 'Stripe has it, and the key is the wrong one');
    });
  }

  test('does-not-classify-a-stripe-outage-as-gone', async () => {
    const error = Stripe.errors.StripeAPIError.generate({
      type: 'api_error',
      statusCode: 503,
      message: 'Stripe is temporarily unavailable',
    });

    assert.strictEqual(isAlreadyGone(error), false, 'A Stripe outage is transient, not gone');
  });

  test('does-not-classify-a-stripe-auth-failure-as-gone', async () => {
    const error = Stripe.errors.StripeAuthenticationError.generate({
      type: 'invalid_request_error',
      statusCode: 401,
      message: 'Invalid API Key provided',
    });

    assert.strictEqual(isAlreadyGone(error), false, 'A rotated key is transient, not gone');
  });

  test('does-not-classify-a-paypal-422-as-gone', async () => {
    // PayPal answers 422 for an already-cancelled subscription too, but the
    // client surfaces no issue code, so it stays in the transient bucket
    // rather than becoming a guess that writes.
    const error = new Error('PayPal API 422: The requested action could not be performed, semantically incorrect, or failed business validation.');

    assert.strictEqual(isAlreadyGone(error), false, 'An unreadable PayPal 422 must not force a cancellation');
  });

  test('does-not-classify-a-paypal-outage-as-gone', async () => {
    const error = new Error('PayPal API 503: Service Unavailable');

    assert.strictEqual(isAlreadyGone(error), false, 'A PayPal outage is transient, not gone');
  });

  test('does-not-classify-a-configuration-error-as-gone', async () => {
    const error = new Error('STRIPE_SECRET_KEY environment variable is required');

    assert.strictEqual(isAlreadyGone(error), false, 'A misconfiguration is not a missing subscription');
  });

  test('does-not-classify-an-unknown-error-as-gone', async () => {
    assert.strictEqual(isAlreadyGone(new Error('socket hang up')), false, 'An unrecognized error must never be the one that writes');
    assert.strictEqual(isAlreadyGone(undefined), false, 'A missing error must never be the one that writes');
  });
});
