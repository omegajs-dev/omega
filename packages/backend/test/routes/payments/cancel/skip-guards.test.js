/**
 * Test: POST /payments/cancel: `skipGuards` is a privileged request.
 *
 * It arrives in the BODY, so any client can send it, and it waives the 24-hour
 * age guard. Only an admin, or a run outside a real deployment, may use it.
 *
 * The matrix runs in a PRODUCTION environment: a testing run permits every
 * caller, so it would prove nothing.
 *
 * Both verdicts are a 400: the age text means the guard ran, "Unknown provider"
 * means the request got past it (the persona's provider is unknown on purpose).
 */
const { buildUser, callHandler } = require('../../../lib/_route-harness.js');
const { stamp } = require('../../../lib/_webhook-harness.js');
const { productionEnv } = require('../../../lib/_signal-env.js');
const { omegaOn } = require('../../../lib/_staged-omega.js');

const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../../../dist/omega/routes/payments/cancel/post.js'));
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');

// A paid subscriber whose subscription is minutes old — the shape the age guard exists for.
function youngSubscriber(omega, { uid, admin }) {
  const nowUNIX = Math.floor(Date.now() / 1000);

  return buildUser({
    auth: { uid: uid, email: `${uid}@example.com` },
    roles: { admin: !!admin },
    subscription: {
      product: { id: 'premium', name: 'Premium' },
      status: 'active',
      cancellation: { pending: false },
      payment: {
        // Deliberately unknown: getting PAST the age guard must not reach a real provider
        provider: 'unknown-provider',
        resourceId: 'sub_test_skip_guards',
        startDate: stamp(nowUNIX),
      },
    },
  });
}

function cancel(omega, user) {
  return callHandler({
    omega,
    handler,
    functionName: 'payments-cancel',
    user,
    data: { uid: user.auth.uid, confirmed: true, skipGuards: true, reason: null, feedback: null },
  });
}

describe('Payment cancel endpoint: skipGuards is privileged', () => {
  test('skip-guards-is-ignored-for-an-ordinary-caller', async () => {
    const { omega } = await emulator();
    const user = youngSubscriber(omega, { uid: '_test-skip-guards-plain', admin: false });

    const sent = await cancel(omegaOn(omega, productionEnv()), user);

    assert.strictEqual(sent.code, 400, `An ordinary caller's skipGuards must not waive the age guard, got ${sent.code}: ${sent.body}`);
    assert.match(`${sent.body}`, /still being set up/i, 'The age guard should be the rejection');
  });

  test('skip-guards-is-honored-for-an-admin', async () => {
    const { omega } = await emulator();
    const user = youngSubscriber(omega, { uid: '_test-skip-guards-admin', admin: true });

    const sent = await cancel(omegaOn(omega, productionEnv()), user);

    assert.strictEqual(sent.code, 400, `An admin should reach the provider lookup, got ${sent.code}: ${sent.body}`);
    assert.match(`${sent.body}`, /Unknown provider/i, 'An admin should get PAST the age guard');
  });

  test('skip-guards-is-honored-outside-production', async () => {
    const { omega, ctx } = await emulator();
    assert.strictEqual(ctx.isProduction(), false, 'the suite must run outside production for this test');

    const user = youngSubscriber(omega, { uid: '_test-skip-guards-nonprod', admin: false });

    const sent = await cancel(omega, user);

    assert.strictEqual(sent.code, 400, `A non-production run should reach the provider lookup, got ${sent.code}: ${sent.body}`);
    assert.match(`${sent.body}`, /Unknown provider/i, 'A non-production run should get PAST the age guard');
  });

  test('the-age-guard-still-runs-without-skip-guards', async () => {
    const { omega } = await emulator();
    const user = youngSubscriber(omega, { uid: '_test-skip-guards-absent', admin: true });

    // An admin who never asked to bypass gets the guard like anybody else
    const sent = await callHandler({
      omega,
      handler,
      functionName: 'payments-cancel',
      user,
      data: { uid: user.auth.uid, confirmed: true, skipGuards: false, reason: null, feedback: null },
    });

    assert.strictEqual(sent.code, 400, `The age guard should reject, got ${sent.code}: ${sent.body}`);
    assert.match(`${sent.body}`, /still being set up/i, 'The age guard should be the rejection');
  });
});
