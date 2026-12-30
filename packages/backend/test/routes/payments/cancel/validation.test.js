/**
 * Test: POST /payments/cancel - Validation errors
 * Tests rejection cases before any provider call is made, whose plan it ends, and what a cancel leaves of an order that is gone.
 * See test/events/payments/cancel/journey-cancel-endpoint.test.js for the full end-to-end journey.
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownOmega } = require('../../../lib/_own-omega.js');
const { ADMIN, ownBackend } = require('../../../lib/_request-lines.js');
const { buildUser, callHandler } = require('../../../lib/_route-harness.js');
const { stripeAccount, subscriberDocs, subscriptionPayload, withStripe } = require('../../../lib/_webhook-harness.js');

const cancel = loadHandler(require.resolve('../../../../dist/omega/routes/payments/cancel/post.js'));

// Whole requests to a backend of the case's own, which holds an admin, and Ada and Ben, who each
// pay for a plan. Stripe is a cloud, so the case answers for it and reads what it was asked
describe('Payment cancel endpoint: whose plan it ends', () => {
  const ADMIN_KEY = 'admin-key-of-the-case';
  const THE_ADMIN_KEY = { headers: { 'omega-admin-key': ADMIN_KEY } };
  const SUBSCRIBERS = ['ada', 'ben'].map((uid) => ({ uid, orderId: `order-of-${uid}`, resourceId: `sub_of_${uid}` }));

  /** Such a backend: ownBackend's answer, `stripe`, and `cancel(caller, body)`, one confirmed request. */
  async function backendOf(t) {
    const bought = SUBSCRIBERS.flatMap((subscriber) => Object.entries(subscriberDocs(subscriber)));
    const keyed = bought.map(([docPath, data]) => [docPath, docPath.startsWith('users/') ? { ...data, api: { clientId: `client-of-${data.auth.uid}`, privateKey: `key-of-${data.auth.uid}` } } : data]);
    const backend = await ownBackend(t, { docs: { ...ADMIN.docs, ...Object.fromEntries(keyed) }, env: { OMEGA_ADMIN_KEY: ADMIN_KEY } });
    const stripe = stripeAccount({ subscriptions: SUBSCRIBERS.map(subscriptionPayload) });

    return {
      ...backend,
      stripe,
      cancel: (caller, body = {}) => withStripe(stripe, () => backend.ask({ path: '/omega/payments/cancel', method: 'POST', body: { confirmed: true, ...body }, ...caller })),
    };
  }

  for (const [who, caller] of [['an admin', { key: ADMIN.key }], ['the admin key', THE_ADMIN_KEY]]) {
    test(`${who} who names a person ends that person's plan at its service, and their order holds the reason`, async (t) => {
      const { cancel: ask, stripe, read } = await backendOf(t);

      const { status, text } = await ask(caller, { uid: 'ada', skipGuards: true, reason: 'Cancelled by an admin' });

      assert.strictEqual(status, 200, text);
      assert.deepStrictEqual([stripe.called('subscriptions.update'), stripe.called('subscriptions.cancel')].map((calls) => calls.map(({ args }) => args)), [[['sub_of_ada', { cancel_at_period_end: true }]], []]);
      const { owner, requests } = await read('payments-orders/order-of-ada');
      assert.deepStrictEqual([owner, requests.cancellation.reason], ['ada', 'Cancelled by an admin']);
    });
  }

  test('a person who names somebody else is a 403, and the admin key that names nobody a 400: no service is asked, and no plan ends', async (t) => {
    const { cancel: ask, stripe, changed } = await backendOf(t);

    const ben = await ask({ key: 'key-of-ben' }, { uid: 'ada' });
    assert.strictEqual(ben.status, 403, ben.text);
    assert.match(ben.text, /^Admin required/);

    const nobody = await ask(THE_ADMIN_KEY);
    assert.strictEqual(nobody.status, 400, nobody.text);

    assert.deepStrictEqual([stripe.calls, await changed()], [[], []]);
  });
});

describe('Payment cancel endpoint: an order that is gone', () => {
  test('the-reason-is-kept-on-a-record-that-names-its-person', async () => {
    const own = await ownFirestore({ authUids: ['ada'] });
    const ids = { uid: 'ada', orderId: 'order-gone', resourceId: 'sub_1' };
    const { 'users/ada': record } = subscriberDocs(ids);

    // Stripe still has the plan, which the test service would read off the order
    const sent = await withStripe(stripeAccount({ subscriptions: [subscriptionPayload(ids)] }), () => callHandler({
      omega: ownOmega({ admin: own.admin }),
      handler: cancel,
      functionName: 'payments-cancel',
      user: buildUser(record),
      data: { uid: 'ada', confirmed: true, skipGuards: true, reason: 'Too expensive', feedback: null },
    }));

    assert.strictEqual(sent.code, 200, `${JSON.stringify(sent.body)}`);
    const { owner, requests } = await own.read('payments-orders/order-gone');
    assert.deepStrictEqual([owner, requests.cancellation.reason], ['ada', 'Too expensive']);
  });
});

describe('Payment cancel endpoint: validation errors', () => {
  test('rejects-unauthenticated', async () => {
    const { http } = await emulator();
    const response = await http.as('none').post('omega/payments/cancel', {
      confirmed: true,
    });

    assertError(response, 401, 'Should reject unauthenticated request');
  });

  test('rejects-missing-confirmed', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/payments/cancel', {
      reason: 'Too expensive',
    });

    assertError(response, 400, 'Should reject missing confirmed field');
  });

  test('rejects-basic-user', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/payments/cancel', {
      confirmed: true,
    });

    assertError(response, 400, 'Should reject basic user with no paid subscription');
  });

  test('rejects-no-provider-or-resource-id', async () => {
    const { http } = await emulator();
    // cancel-no-provider starts with payment.provider=null
    const response = await http.as('cancel-no-provider').post('omega/payments/cancel', {
      confirmed: true,
    });

    assertError(response, 400, 'Should reject when no provider or resourceId is set');
  });

  test('rejects-already-pending-cancellation', async () => {
    const { http } = await emulator();
    // cancel-already-pending starts with cancellation.pending=true
    const response = await http.as('cancel-already-pending').post('omega/payments/cancel', {
      confirmed: true,
    });

    assertError(response, 400, 'Should reject when cancellation already pending');
  });

  test('rejects-subscription-younger-than-24-hours', async () => {
    const { http } = await emulator();
    // cancel-too-young starts with startDate set to now (< 24 hours old)
    const response = await http.as('cancel-too-young').post('omega/payments/cancel', {
      confirmed: true,
    });

    assertError(response, 400, 'Should reject subscription younger than 24 hours');
  });

  test('rejects-unknown-provider', async () => {
    const { http } = await emulator();
    // cancel-unknown-provider starts with provider='unknown-provider'
    const response = await http.as('cancel-unknown-provider').post('omega/payments/cancel', {
      confirmed: true,
    });

    assertError(response, 400, 'Should reject unknown provider');
  });

  test('allows-suspended-subscription', async (t) => {
    const { http, accounts, firestore, config } = await emulator();
    const uid = accounts['cancel-suspended'].uid;

    const response = await http.as('cancel-suspended').post('omega/payments/cancel', {
      confirmed: true,
      reason: 'Subscription was suspended',
      skipGuards: true,
    });

    assertSuccess(response, 'Should allow cancelling a suspended subscription');
    assert.strictEqual(response.data.success, true, 'Should return success: true');

    // It ends at once, never at the end of a term
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${uid}`);
      assert.strictEqual(userDoc?.subscription?.status, 'cancelled');
    }, { timeout: 15000, interval: 500 });
  });

  test('succeeds-with-test-provider', async (t) => {
    const { http, accounts, firestore, config } = await emulator();
    const uid = accounts['route-cancel-success'].uid;
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount?.monthly);
    if (!paidProduct) {
      return t.skip('No paid product with monthly price configured in this brand');
    }

    // Step 1: Create a test subscription intent to set up a proper paid subscription
    const intentResponse = await http.as('route-cancel-success').post('omega/payments/intent', {
      provider: 'test',
      productId: paidProduct.id,
      frequency: 'monthly',
    });

    assertSuccess(intentResponse, 'Intent should succeed');

    // Wait for the auto-webhook to activate the subscription
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${uid}`);
      assert.ok(userDoc?.subscription?.payment?.provider === 'test'
        && userDoc?.subscription?.payment?.resourceId
        && userDoc?.subscription?.status === 'active');
    }, { timeout: 15000, interval: 500 });

    // Step 2: Call the cancel endpoint (skipGuards bypasses the 24-hour age guard)
    const cancelResponse = await http.as('route-cancel-success').post('omega/payments/cancel', {
      confirmed: true,
      reason: 'Too expensive',
      skipGuards: true,
    });

    assertSuccess(cancelResponse, 'Cancel should succeed');
    assert.strictEqual(cancelResponse.data.success, true, 'Should return success: true');

    // Step 3: Verify cancellation.pending was set via the webhook pipeline
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${uid}`);
      assert.ok(userDoc?.subscription?.cancellation?.pending === true);
    }, { timeout: 15000, interval: 500 });

    const userDoc = await firestore.get(`users/${uid}`);
    assert.strictEqual(userDoc?.subscription?.cancellation?.pending, true, 'Cancellation should be pending');
  });
});
