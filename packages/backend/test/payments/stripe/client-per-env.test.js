/**
 * Test: the Stripe library keeps one client per env, so an instance is never
 * answered with the client another instance's key opened.
 *
 * Plain node: the SDK makes its client with no call to Stripe. Each compare is
 * a boolean, since a failed compare of a client would print its key.
 */
const Stripe = require('../../../dist/omega/libraries/payment/providers/stripe.js');
const assert = require('node:assert/strict');
const { test, ownEnv } = require('@omega.js/backend/test');

/** An env of the case's own whose Stripe key is `key`. */
const keyed = (key) => ownEnv({ OMEGA_LICENSE_STATUS: undefined, STRIPE_SECRET_KEY: key });

test('two envs with different keys get two clients, and one env gets the same client again', () => {
  const env = keyed('sk_test_first');
  const client = Stripe.init({ env });
  const other = Stripe.init({ env: keyed('sk_test_second') });

  assert.strictEqual(Boolean(client) && Boolean(other), true, 'each env gets a client');
  assert.strictEqual(client === other, false, 'never the client another env opened');
  assert.strictEqual(Stripe.init({ env }) === client, true, 'the same env gets its own client, after another was made');
});
