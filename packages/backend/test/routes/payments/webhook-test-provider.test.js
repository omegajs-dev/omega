/**
 * Test: POST /payments/webhook — the test provider's production guard
 * ([#50](https://github.com/Omega-JS-Stack/omega/issues/50)).
 *
 * The shared `?key=OMEGA_WEBHOOK_KEY` compare is the whole verification story for
 * the webhook door. The `test` provider fabricates Stripe-shaped events, so it is
 * non-production only — the same rule the intent side enforces inside
 * `intent/providers/test.js`. The webhook providers receive only the raw req
 * (no ctx), so the guard lives at the route's dispatch layer.
 *
 * The handler is called directly with a real ctx a real Context;
 * only `res` is a stand-in (the external sink), per the no-mock doctrine.
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, withEnv } = require('@omega.js/backend/test');
const Context = require('../../../dist/omega/context.js');

// The environment resolving to production, named the way a deployed lane names
// it: getEnvironment() reads these live, so the test lane's testing is
// overwritten and the ambient signals come off. A case holds it for the call's start.
const PRODUCTION = {
  OMEGA_ENVIRONMENT: 'production',
  ENVIRONMENT: 'production',
  TERM_PROGRAM: undefined,
  FUNCTIONS_EMULATOR: undefined,
};

// A minimal express-shaped response recorder — the one external sink respond() writes to.
function recordingResponse() {
  const sent = { code: null, body: null, headers: {} };

  return {
    sent,
    headersSent: false,
    status(code) {
      sent.code = code;
      return this;
    },
    set(key, value) {
      sent.headers[key] = value;
      return this;
    },
    json(payload) {
      sent.body = payload;
      return this;
    },
    send(payload) {
      sent.body = payload;
      return this;
    },
  };
}

// Build a real ctx for a webhook request, then run the handler against it.
async function callWebhook({ omega, query, body }) {
  const res = recordingResponse();
  const req = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    query: query,
    body: body,
  };
  const ctx = new Context(omega, { req, res }, { functionName: 'payments-webhook' });
  const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
  const handler = loadHandler(require.resolve('../../../dist/omega/routes/payments/webhook/post.js'));

  await handler({ ctx, omega });

  return res.sent;
}

const VALID_KEY = () => process.env.OMEGA_WEBHOOK_KEY;

describe('Webhook test provider is non-production only', () => {
  test('test-provider-is-blocked-in-production', async () => {
    const { omega } = await emulator();
    let call;
    withEnv(PRODUCTION, () => {
      call = callWebhook({
        omega,
        query: { provider: 'test', key: VALID_KEY() },
        body: { id: '_test-evt-prod-guard', type: 'customer.subscription.updated', data: { object: { id: 'sub_guard' } } },
      });
    });
    const sent = await call;

    assert.strictEqual(sent.code, 403, `Test provider should be forbidden in production, got ${sent.code}`);
  });

  test('real-providers-are-untouched-in-production', async () => {
    const { omega } = await emulator();
    let call;
    withEnv(PRODUCTION, () => {
      call = callWebhook({
        omega,
        query: { provider: 'stripe', key: VALID_KEY() },
        // An unsupported event type: the handler ignores it before any Firestore write.
        body: { id: '_test-evt-prod-stripe', type: 'ping.unsupported', data: { object: {} } },
      });
    });
    const sent = await call;

    assert.strictEqual(sent.code, 200, `Stripe should still be accepted in production, got ${sent.code}`);
    assert.strictEqual(sent.body.ignored, true, 'Unsupported event should be ignored');
  });

  test('test-provider-is-allowed-outside-production', async () => {
    const { omega, ctx } = await emulator();
    assert.strictEqual(ctx.isProduction(), false, 'the suite must run outside production for this test');

    const sent = await callWebhook({
      omega,
      query: { provider: 'test', key: VALID_KEY() },
      // An unsupported event type: proves dispatch got past the guard without a write.
      body: { id: '_test-evt-nonprod-guard', type: 'ping.unsupported', data: { object: {} } },
    });

    assert.strictEqual(sent.code, 200, `Test provider should be accepted outside production, got ${sent.code}`);
    assert.strictEqual(sent.body.ignored, true, 'Unsupported event should be ignored');
  });

  test('the-key-still-gates-before-the-provider-guard', async () => {
    const { omega } = await emulator();
    let call;
    withEnv(PRODUCTION, () => {
      call = callWebhook({
        omega,
        query: { provider: 'test', key: 'wrong-key' },
        body: { id: '_test-evt-prod-badkey', type: 'customer.subscription.updated', data: { object: { id: 'sub_guard' } } },
      });
    });
    const sent = await call;

    assert.strictEqual(sent.code, 401, `A wrong key should still be the first rejection, got ${sent.code}`);
  });
});
