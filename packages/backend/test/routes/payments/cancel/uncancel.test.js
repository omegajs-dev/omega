/**
 * Test: POST /payments/uncancel: guards and the per-provider capability gate.
 *
 * A provider that can resume a subscription EXPORTS `uncancel`; for one that
 * lacks the export the route refuses BEFORE dispatch. That export list IS the
 * contract, so the provider modules are asserted as a capability TABLE, and the
 * route is called directly against a real ctx (test/lib/_route-harness.js).
 *
 * The full end-to-end pipeline run lives in
 * test/events/payments/cancel/journey-uncancel.test.js.
 */
const { buildUser, callHandler, recordingResponse } = require('../../../lib/_route-harness.js');
const { stamp, subscriptionPayload, withStripe } = require('../../../lib/_webhook-harness.js');

const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../../../dist/omega/routes/payments/uncancel/post.js'));
const assert = require('node:assert/strict');
const { describe, test, emulator, assertError, applyEnv } = require('@omega.js/backend/test');
const Context = require('../../../../dist/omega/context.js');

// PayPal unconfigured, so any attempt to reach it would surface as a 500. Empty,
// not absent: the boot's .env cascade fills an absent name.
applyEnv({ PAYPAL_CLIENT_SECRET: '' });

const PROVIDERS = ['stripe', 'chargebee', 'paypal', 'test'];

function providerModule(name) {
  return require(`../../../../dist/omega/routes/payments/uncancel/providers/${name}.js`);
}

// A subscriber whose cancellation is scheduled — the one state uncancel accepts.
function pendingSubscriber(omega, { uid, provider, status, pending, productId, resourceId }) {
  const lastYearUNIX = Math.floor(Date.now() / 1000) - (365 * 24 * 60 * 60);

  return buildUser({
    auth: { uid: uid, email: `${uid}@example.com` },
    roles: {},
    subscription: {
      product: { id: productId === undefined ? 'premium' : productId, name: 'Premium' },
      status: status || 'active',
      cancellation: { pending: pending === undefined ? true : pending },
      payment: {
        provider: provider === undefined ? 'test' : provider,
        resourceId: resourceId === undefined ? 'sub_test_uncancel_guard' : resourceId,
        frequency: 'monthly',
        startDate: stamp(lastYearUNIX),
      },
    },
  });
}

function uncancel(omega, user, settings) {
  return callHandler({
    omega,
    handler,
    functionName: 'payments-uncancel',
    user,
    data: { confirmed: true, ...(settings || {}) },
  });
}

/**
 * The same direct call, with the `omega-properties` header captured.
 *
 * The shared harness's recorder implements express's `res.set()`; the assistant
 * writes that header through `res.header()`/`res.get()`, so a test that needs to
 * READ the structured half of a response lends the SAME recorder those two
 * methods rather than inventing a second response shape.
 *
 * @returns {Promise<{ sent: object, properties: object|null }>}
 */
async function uncancelReadingProperties(omega, user) {
  const res = recordingResponse();
  const headers = {};

  res.header = (key, value) => {
    headers[key] = value;
    return res;
  };
  res.get = (key) => headers[key];

  const req = { method: 'POST', headers: { 'content-type': 'application/json' }, query: {}, body: {} };
  const ctx = new Context(omega, { req, res }, { functionName: 'payments-uncancel' });

  await handler({ ctx, omega, user, data: { confirmed: true } });

  return {
    sent: res.sent,
    properties: headers['omega-properties'] ? JSON.parse(headers['omega-properties']) : null,
  };
}

describe('Payment uncancel endpoint: guards + provider capability gate', () => {
  // ─── the wire guards ───
  test('rejects-unauthenticated', async () => {
    const { http } = await emulator();
    const response = await http.as('none').post('omega/payments/uncancel', {
      confirmed: true,
    });

    assertError(response, 401, 'Should reject unauthenticated request');
  });

  test('rejects-missing-confirmed', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/payments/uncancel', {});

    assertError(response, 400, 'Should reject a request that never confirmed');
  });

  // ─── the subscription-state guards ───
  test('rejects-unconfirmed', async () => {
    const { omega } = await emulator();
    const user = pendingSubscriber(omega, { uid: '_test-uncancel-unconfirmed' });

    const sent = await uncancel(omega, user, { confirmed: false });

    assert.strictEqual(sent.code, 400, `An unconfirmed uncancel must be refused, got ${sent.code}`);
  });

  test('rejects-basic-user', async () => {
    const { omega } = await emulator();
    const user = pendingSubscriber(omega, { uid: '_test-uncancel-basic', productId: 'basic' });

    const sent = await uncancel(omega, user);

    assert.strictEqual(sent.code, 400, `A free user has no cancellation to undo, got ${sent.code}`);
  });

  test('rejects-no-pending-cancellation', async () => {
    const { omega } = await emulator();
    const user = pendingSubscriber(omega, { uid: '_test-uncancel-not-pending', pending: false });

    const sent = await uncancel(omega, user);

    assert.strictEqual(sent.code, 400, `Nothing is scheduled, so there is nothing to resume, got ${sent.code}`);
    assert.match(`${sent.body}`, /not scheduled to cancel/i, `Expected the no-pending-cancellation message, got: ${sent.body}`);
  });

  test('rejects-a-subscription-that-is-no-longer-active', async () => {
    const { omega } = await emulator();
    // A suspended (or fully cancelled) subscription cannot be resumed by
    // clearing a scheduled cancellation: the term is already broken.
    const user = pendingSubscriber(omega, { uid: '_test-uncancel-suspended', status: 'suspended' });

    const sent = await uncancel(omega, user);

    assert.strictEqual(sent.code, 400, `Only an ACTIVE subscription can be resumed, got ${sent.code}`);
  });

  test('rejects-missing-payment-details', async () => {
    const { omega } = await emulator();
    const user = pendingSubscriber(omega, { uid: '_test-uncancel-no-provider', provider: null, resourceId: null });

    const sent = await uncancel(omega, user);

    assert.strictEqual(sent.code, 400, `Without a provider there is nothing to call, got ${sent.code}`);
  });

  test('rejects-unknown-provider', async () => {
    const { omega } = await emulator();
    const user = pendingSubscriber(omega, { uid: '_test-uncancel-unknown', provider: 'unknown-provider' });

    const sent = await uncancel(omega, user);

    assert.strictEqual(sent.code, 400, `An unknown provider must be refused, got ${sent.code}`);
  });

  // ─── the capability gate ───
  test('paypal-is-gated-before-any-api-call', async () => {
    const { omega } = await emulator();
    const user = pendingSubscriber(omega, { uid: '_test-uncancel-paypal', provider: 'paypal', resourceId: 'I-TESTUNCANCEL' });

    // This file's process holds no PayPal secret (the client id is config, which a
    // route test never rewrites), so a 400 is proof the route refused BEFORE
    // dispatch, with no network at all.
    const sent = await uncancel(omega, user);

    assert.strictEqual(sent.code, 400, `An unsupported operation is a client fault, not an outage, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.match(`${sent.body}`, /billing portal/i, `The refusal should point at the billing portal, got: ${sent.body}`);
    assert.ok(!/paypal api/i.test(`${sent.body}`), `No PayPal call may be attempted, got: ${sent.body}`);
  });

  test('the-gate-carries-a-structured-code', async () => {
    const { omega } = await emulator();
    // The client branches on the code, not on the sentence, so the code
    // rides the response's own properties, where every 4xx carries its
    // machine-readable half.
    const user = pendingSubscriber(omega, { uid: '_test-uncancel-paypal-code', provider: 'paypal', resourceId: 'I-TESTUNCANCEL' });

    const { sent, properties } = await uncancelReadingProperties(omega, user);

    assert.strictEqual(sent.code, 400, `Expected the capability gate, got ${sent.code}`);
    assert.strictEqual(properties?.additional?.code, 'not-supported-by-provider', `Expected a branchable code on omega-properties, got: ${JSON.stringify(properties?.additional)}`);
  });

  // ─── Stripe, which ends a plan by a flag or by a date ───
  const TERM_END = Math.floor(Date.now() / 1000) + (25 * 24 * 60 * 60);
  for (const [how, ending] of [
    ['at-the-end-of-its-period', { cancel_at_period_end: true, cancel_at: null }],
    ['on-the-last-day-of-its-period', { cancel_at_period_end: false, cancel_at: TERM_END }],
  ]) {
    test(`a-stripe-plan-that-ends-${how}-goes-on`, async () => {
      const { omega } = await emulator();
      const user = pendingSubscriber(omega, { uid: '_test-uncancel-stripe', provider: 'stripe', resourceId: 'sub_1' });
      const held = { ...subscriptionPayload({ uid: '_test-uncancel-stripe', orderId: null, resourceId: 'sub_1' }), ...ending };
      held.items.data[0].current_period_end = TERM_END;
      // Stripe is a cloud: the plan it holds takes what it is sent, an empty date taking one off
      const stripe = {
        subscriptions: {
          retrieve: async () => structuredClone(held),
          update: async (id, params) => structuredClone(Object.assign(held, params, 'cancel_at' in params && { cancel_at: params.cancel_at || null })),
        },
      };

      const sent = await withStripe(stripe, () => uncancel(omega, user));

      assert.strictEqual(sent.code, 200, JSON.stringify(sent.body));
      assert.deepStrictEqual([held.cancel_at_period_end, held.cancel_at], [false, null]);
    });
  }

  // ─── the capability TABLE: the export list IS the contract ───
  test('every-provider-module-loads', async () => {
    PROVIDERS.forEach((name) => {
      assert.ok(providerModule(name), `routes/payments/uncancel/providers/${name}.js should exist so the route can ask it about the operation`);
    });
  });

  test('stripe-chargebee-and-test-support-uncancel', async () => {
    ['stripe', 'chargebee', 'test'].forEach((name) => {
      assert.strictEqual(typeof providerModule(name).uncancel, 'function', `${name} should export uncancel()`);
    });
  });

  test('paypal-ships-no-uncancel-export', async () => {
    // PayPal's API cannot resume a cancelled subscription: activate only
    // works on a SUSPENDED one. The missing export is the whole gate.
    assert.strictEqual(typeof providerModule('paypal').uncancel, 'undefined', 'paypal must not export uncancel(): its API cannot resume a cancelled subscription');
  });
});
