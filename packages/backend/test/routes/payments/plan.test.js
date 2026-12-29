/**
 * Test: POST /payments/plan: guards and the per-provider capability gate.
 *
 * Plan-switch is an OWNED route next to cancel, cross-provider and capability-gated
 * the same way uncancel is: a provider that can move a live subscription between
 * plans EXPORTS `switchPlan`, one that cannot simply lacks the export.
 *
 * The route is called directly against a real ctx (the _route-harness technique),
 * so one test can choose a provider, a product and a frequency without minting a
 * persona per permutation. The full pipeline run is
 * events/payments/plans/journey-plan-switch.test.js.
 */
const { buildUser, callHandler, recordingResponse } = require('../../lib/_route-harness.js');
const { stamp, stripeAccount, withStripe } = require('../../lib/_webhook-harness.js');
const { ownOmega } = require('../../lib/_own-omega.js');

const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../../dist/omega/routes/payments/plan/post.js'));
const assert = require('node:assert/strict');
const { describe, test, emulator, assertError } = require('@omega.js/backend/test');
const Context = require('../../../dist/omega/context.js');

const PROVIDERS = ['stripe', 'chargebee', 'paypal', 'test'];

function providerModule(name) {
  return require(`../../../dist/omega/routes/payments/plan/providers/${name}.js`);
}

// Two distinct paid subscription products from the brand's own config: the
// switch has no meaning without them, so a brand that lacks a pair skips.
function paidPair(t, config) {
  const paid = (config.payment?.products || []).filter((p) => p.id !== 'basic' && p.type === 'subscription' && p.unitAmount);

  if (paid.length < 2) {
    t.skip('Fewer than two paid subscription products configured in this brand');
    return null;
  }

  return { from: paid[0], to: paid[1] };
}

// A paying subscriber sitting on `product` at `frequency`.
function subscriber(omega, { uid, product, frequency, provider, resourceId, pending, unitAmount, currency }) {
  const lastYearUNIX = Math.floor(Date.now() / 1000) - (365 * 24 * 60 * 60);

  return buildUser({
    auth: { uid: uid, email: `${uid}@example.com` },
    roles: {},
    subscription: {
      product: { id: product.id, name: product.name || product.id },
      status: 'active',
      cancellation: { pending: pending === true },
      payment: {
        provider: provider === undefined ? 'test' : provider,
        resourceId: resourceId === undefined ? 'sub_test_plan_guard' : resourceId,
        frequency: frequency,
        ...(currency ? { unitAmount, currency } : {}),
        startDate: stamp(lastYearUNIX),
      },
    },
  });
}

function switchPlan(omega, user, settings) {
  return callHandler({
    omega,
    handler,
    functionName: 'payments-plan',
    user,
    data: { confirmed: true, ...(settings || {}) },
  });
}

/**
 * The same direct call, with the `omega-properties` header captured: the
 * uncancel suite's technique, for the same reason: the branchable half of a 4xx
 * rides that header, so a test that asserts a CODE has to read it.
 *
 * @returns {Promise<{ sent: object, properties: object|null }>}
 */
async function switchPlanReadingProperties(omega, user, settings) {
  const res = recordingResponse();
  const headers = {};

  res.header = (key, value) => {
    headers[key] = value;
    return res;
  };
  res.get = (key) => headers[key];

  const req = { method: 'POST', headers: { 'content-type': 'application/json' }, query: {}, body: {} };
  const ctx = new Context(omega, { req, res }, { functionName: 'payments-plan' });

  await handler({ ctx, omega, user, data: { confirmed: true, ...(settings || {}) } });

  return {
    sent: res.sent,
    properties: headers['omega-properties'] ? JSON.parse(headers['omega-properties']) : null,
  };
}

// The frequency a product is actually priced at in this brand's config.
function frequencyOf(product) {
  return Object.keys(product.unitAmount)[0];
}

describe('Payment plan endpoint: guards + provider capability gate', () => {
  // ─── the wire guards ───
  test('rejects-unauthenticated', async () => {
    const { http } = await emulator();
    const response = await http.as('none').post('omega/payments/plan', {
      productId: 'premium',
      frequency: 'monthly',
      confirmed: true,
    });

    assertError(response, 401, 'Should reject unauthenticated request');
  });

  test('rejects-missing-confirmed', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/payments/plan', {
      productId: 'premium',
      frequency: 'monthly',
    });

    assertError(response, 400, 'Should reject a request that never confirmed');
  });

  test('rejects-missing-product-id', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/payments/plan', {
      confirmed: true,
    });

    assertError(response, 400, 'Should reject a switch with no target product');
  });

  // ─── the subscription-state guards ───
  test('rejects-unconfirmed', async (t) => {
    const { omega, config } = await emulator();
    const pair = paidPair(t, config);
    if (!pair) return;
    const { from, to } = pair;
    const user = subscriber(omega, { uid: '_test-plan-unconfirmed', product: from, frequency: frequencyOf(from) });

    const sent = await switchPlan(omega, user, { confirmed: false, productId: to.id, frequency: frequencyOf(to) });

    assert.strictEqual(sent.code, 400, `An unconfirmed switch must be refused, got ${sent.code}`);
  });

  test('rejects-basic-user', async (t) => {
    const { omega, config } = await emulator();
    const pair = paidPair(t, config);
    if (!pair) return;
    const { to } = pair;
    const user = subscriber(omega, { uid: '_test-plan-basic', product: { id: 'basic', name: 'Basic' }, frequency: null });

    const sent = await switchPlan(omega, user, { productId: to.id, frequency: frequencyOf(to) });

    assert.strictEqual(sent.code, 400, `A free user has no subscription to move, got ${sent.code}`);
  });

  test('rejects-a-product-the-brand-does-not-sell', async (t) => {
    const { omega, config } = await emulator();
    const pair = paidPair(t, config);
    if (!pair) return;
    const { from } = pair;
    const user = subscriber(omega, { uid: '_test-plan-unknown-product', product: from, frequency: frequencyOf(from) });

    const sent = await switchPlan(omega, user, { productId: '_not-a-configured-product', frequency: 'monthly' });

    assert.strictEqual(sent.code, 400, `An unconfigured product must be refused, got ${sent.code}`);
  });

  test('rejects-the-plan-the-user-is-already-on', async (t) => {
    const { omega, config } = await emulator();
    const pair = paidPair(t, config);
    if (!pair) return;
    const { from } = pair;
    const frequency = frequencyOf(from);
    const user = subscriber(omega, { uid: '_test-plan-same', product: from, frequency });

    const sent = await switchPlan(omega, user, { productId: from.id, frequency });

    assert.strictEqual(sent.code, 400, `Switching to the current plan is a no-op, got ${sent.code}`);
    assert.match(`${sent.body}`, /already on/i, `Expected the same-plan message, got: ${sent.body}`);
  });

  test('rejects-the-current-plan-at-EVERY-cadence-it-is-sold-at', async (t) => {
    const { omega, config } = await emulator();
    // The no-op is "this product at THIS frequency", whichever frequency the
    // account happens to sit on: a subscriber on the annual price must be
    // refused an annual "switch" exactly as a monthly one is.
    const pair = paidPair(t, config);
    if (!pair) return;
    const { from } = pair;

    for (const frequency of Object.keys(from.unitAmount)) {
      const user = subscriber(omega, { uid: `_test-plan-same-${frequency}`, product: from, frequency });

      const sent = await switchPlan(omega, user, { productId: from.id, frequency });

      assert.strictEqual(sent.code, 400, `Switching to the current plan (${frequency}) is a no-op, got ${sent.code}`);
      assert.match(`${sent.body}`, /already on/i, `Expected the same-plan message at ${frequency}, got: ${sent.body}`);
    }
  });

  test('rejects-the-current-product-when-no-frequency-is-recorded', async (t) => {
    const { omega, config } = await emulator();
    // `payment.frequency` never recorded: a pair comparison alone ('monthly'
    // === undefined) would let the no-op reach the provider, so the product id
    // decides and EVERY cadence of it is refused, the modal's own conservatism.
    const pair = paidPair(t, config);
    if (!pair) return;
    const { from } = pair;

    for (const frequency of Object.keys(from.unitAmount)) {
      const user = subscriber(omega, { uid: `_test-plan-no-frequency-${frequency}`, product: from, frequency: undefined });

      const { sent, properties } = await switchPlanReadingProperties(omega, user, { productId: from.id, frequency });

      assert.strictEqual(sent.code, 400, `An unrecorded frequency must refuse the current product at ${frequency}, got ${sent.code}`);
      assert.strictEqual(properties?.additional?.code, 'already-on-plan', `Expected already-on-plan at ${frequency}, got: ${JSON.stringify(properties?.additional)}`);
    }
  });

  test('still-lets-ANOTHER-product-through-when-no-frequency-is-recorded', async (t) => {
    const { omega, config } = await emulator();
    // The conservative branch keys on the PRODUCT: it must not become a
    // blanket refusal for an account whose frequency was never written.
    const pair = paidPair(t, config);
    if (!pair) return;
    const { from, to } = pair;
    const user = subscriber(omega, { uid: '_test-plan-no-frequency-other', product: from, frequency: undefined, provider: 'unknown-provider' });

    const sent = await switchPlan(omega, user, { productId: to.id, frequency: frequencyOf(to) });

    assert.strictEqual(sent.code, 400, `Expected the unknown-provider gate, got ${sent.code}`);
    assert.ok(!/already on/i.test(`${sent.body}`), `A different product must clear the same-plan guard, got: ${sent.body}`);
  });

  test('the-same-plan-guard-carries-a-structured-code', async (t) => {
    const { omega, config } = await emulator();
    // The client branches on the code, not on the sentence: the same
    // contract the capability gate ships under.
    const pair = paidPair(t, config);
    if (!pair) return;
    const { from } = pair;
    const frequency = frequencyOf(from);
    const user = subscriber(omega, { uid: '_test-plan-same-code', product: from, frequency });

    const { sent, properties } = await switchPlanReadingProperties(omega, user, { productId: from.id, frequency });

    assert.strictEqual(sent.code, 400, `Expected the same-plan guard, got ${sent.code}`);
    assert.strictEqual(properties?.additional?.code, 'already-on-plan', `Expected a branchable code on omega-properties, got: ${JSON.stringify(properties?.additional)}`);
  });

  test('rejects-a-switch-while-a-cancellation-is-pending', async (t) => {
    const { omega, config } = await emulator();
    // Swapping the price under a scheduled cancellation would land the user
    // on a NEW plan still set to end at period end, silently. Undo the
    // cancellation first: the provider is deliberately unknown here, so a
    // refusal before that gate is the proof nothing was dispatched.
    const pair = paidPair(t, config);
    if (!pair) return;
    const { from, to } = pair;
    const user = subscriber(omega, {
      uid: '_test-plan-cancelling',
      product: from,
      frequency: frequencyOf(from),
      provider: 'unknown-provider',
      pending: true,
    });

    const { sent, properties } = await switchPlanReadingProperties(omega, user, { productId: to.id, frequency: frequencyOf(to) });

    assert.strictEqual(sent.code, 400, `A pending cancellation must refuse the switch, got ${sent.code}`);
    assert.strictEqual(properties?.additional?.code, 'cancellation-pending', `Expected a branchable code on omega-properties, got: ${JSON.stringify(properties?.additional)}`);
    assert.match(`${sent.body}`, /cancel/i, `The refusal should name the cancellation, got: ${sent.body}`);
  });

  test('refuses-a-plan-billed-in-another-currency-than-the-brand-sells-in', async () => {
    // No payment service changes the currency of a plan that runs, so the brand's
    // new prices are out of its reach: the route says what to do instead
    const plus = { id: 'plus', name: 'Plus', type: 'subscription', unitAmount: { monthly: 999 } };
    const pro = { id: 'pro', name: 'Pro', type: 'subscription', unitAmount: { monthly: 1999 } };
    const omega = ownOmega({ config: { payment: { currency: 'EUR', products: [plus, pro] } } });
    const stripe = stripeAccount();
    const change = { productId: 'pro', frequency: 'monthly' };

    const inDollars = subscriber(omega, { uid: '_test-plan-dollars', product: plus, frequency: 'monthly', provider: 'stripe', unitAmount: 799, currency: 'USD' });
    const { sent, properties } = await withStripe(stripe, () => switchPlanReadingProperties(omega, inDollars, change));

    assert.strictEqual(sent.code, 400, `Expected a refusal, got ${sent.code}: ${sent.body}`);
    assert.strictEqual(properties?.additional?.code, 'currency-changed');
    assert.match(`${sent.body}`, /Your plan is billed in USD, and our plans are sold in EUR now\. Cancel your plan, and choose a new one when it has ended\./);
    assert.deepStrictEqual(stripe.calls, [], 'Stripe is asked for nothing');

    // One in the brand's own currency gets past it, to the gate that knows no such provider
    const inEuros = subscriber(omega, { uid: '_test-plan-euros', product: plus, frequency: 'monthly', provider: 'unknown-provider', unitAmount: 799, currency: 'EUR' });
    const other = await switchPlanReadingProperties(omega, inEuros, change);

    assert.match(`${other.sent.body}`, /Unknown provider/);
  });

  test('lets-a-frequency-change-on-the-same-product-through', async (t) => {
    const { omega, config } = await emulator();
    // Monthly → annually on ONE product is a real switch: the same-plan guard
    // keys on product AND frequency, never on product alone. The provider is
    // deliberately unknown, so the route stops at the NEXT gate: reaching it
    // is the proof, and nothing is dispatched.
    const pair = paidPair(t, config);
    if (!pair) return;
    const { from } = pair;
    const frequencies = Object.keys(from.unitAmount);

    if (frequencies.length < 2) {
      return t.skip(`Product ${from.id} is priced at a single frequency`);
    }

    const user = subscriber(omega, { uid: '_test-plan-frequency', product: from, frequency: frequencies[0], provider: 'unknown-provider' });

    const sent = await switchPlan(omega, user, { productId: from.id, frequency: frequencies[1] });

    assert.strictEqual(sent.code, 400, `Expected the unknown-provider gate, got ${sent.code}`);
    assert.ok(!/already on/i.test(`${sent.body}`), `A frequency change must clear the same-plan guard, got: ${sent.body}`);
  });

  test('rejects-missing-payment-details', async (t) => {
    const { omega, config } = await emulator();
    const pair = paidPair(t, config);
    if (!pair) return;
    const { from, to } = pair;
    const user = subscriber(omega, { uid: '_test-plan-no-provider', product: from, frequency: frequencyOf(from), provider: null, resourceId: null });

    const sent = await switchPlan(omega, user, { productId: to.id, frequency: frequencyOf(to) });

    assert.strictEqual(sent.code, 400, `Without a provider there is nothing to call, got ${sent.code}`);
  });

  test('rejects-unknown-provider', async (t) => {
    const { omega, config } = await emulator();
    const pair = paidPair(t, config);
    if (!pair) return;
    const { from, to } = pair;
    const user = subscriber(omega, { uid: '_test-plan-unknown-provider', product: from, frequency: frequencyOf(from), provider: 'unknown-provider' });

    const sent = await switchPlan(omega, user, { productId: to.id, frequency: frequencyOf(to) });

    assert.strictEqual(sent.code, 400, `An unknown provider must be refused, got ${sent.code}`);
  });

  // ─── the capability TABLE: the export list IS the contract ───
  test('every-provider-supports-plan-switch', async () => {
    // Unlike uncancel, every provider here can move a live subscription:
    // Stripe updates the item, Chargebee updates for items, PayPal revises.
    PROVIDERS.forEach((name) => {
      assert.strictEqual(typeof providerModule(name).switchPlan, 'function', `${name} should export switchPlan()`);
    });
  });
});
