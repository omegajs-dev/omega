/**
 * Test: the deployed license verdict gates LIVE payment processing
 * ([#320](https://github.com/Omega-JS-Stack/omega/issues/320)).
 *
 * A deploy asks omegajs.dev once and composes the answer into the artifact's
 * own .env as OMEGA_LICENSE_STATUS; nothing here phones home. Every real
 * provider library refuses to initialize on `keyless`, and NOTHING else
 * changes: an absent status (every local lane, the emulator, every test) and a
 * `licensed` one both leave each init exactly as it was, and the `test`
 * provider is never gated: "payments gated" means test mode still works.
 */
const Stripe = require('../../../dist/omega/libraries/payment/providers/stripe.js');
const PayPal = require('../../../dist/omega/libraries/payment/providers/paypal.js');
const Chargebee = require('../../../dist/omega/libraries/payment/providers/chargebee.js');
const Coinbase = require('../../../dist/omega/libraries/payment/providers/coinbase.js');
const Test = require('../../../dist/omega/libraries/payment/providers/test.js');
const assert = require('node:assert/strict');
const { describe, test, withEnv } = require('@omega.js/backend/test');

const REAL_PROVIDERS = [['stripe', Stripe], ['paypal', PayPal], ['chargebee', Chargebee], ['coinbase', Coinbase]];
// Each real provider's credential in the env: a case meaning "no key" clears them, whatever the brand holds.
const PROVIDER_KEYS = ['STRIPE_SECRET_KEY', 'PAYPAL_CLIENT_SECRET', 'CHARGEBEE_API_KEY', 'COINBASE_COMMERCE_API_KEY'];

/** The error a call throws, or a failure saying it did not throw */
async function throwsFrom(fn, why) {
  try {
    await fn();
  } catch (e) {
    return e;
  }

  assert.fail(why);
}

describe('The deployed license verdict gates live payment processing (#320)', () => {
  test('a-keyless-deploy-refuses-every-real-provider', async () => {
    await withEnv({ OMEGA_LICENSE_STATUS: 'keyless' }, async () => {
      for (const [name, library] of REAL_PROVIDERS) {
        const error = await throwsFrom(() => library.init(), `${name} must refuse to initialize on a keyless deploy`);

        assert.strictEqual(error.name, 'UnlicensedPaymentsError', `${name} refuses for the license, not for credentials`);
        assert.strictEqual(error.code, 500, 'a misconfigured server, never the caller\'s input');
        assert.match(error.message, /OMEGA_LICENSE_KEY/, 'the refusal names the key that fixes it');
        assert.match(error.message, /omegajs\.dev/, 'and where the license comes from');
      }
    });
  });

  // "Payments gated" MEANS test mode keeps working: the test provider is the
  // whole of test mode, so the gate must not touch it.
  test('the-test-provider-is-never-gated', async () => {
    await withEnv({ OMEGA_LICENSE_STATUS: 'keyless' }, async () => {
      assert.strictEqual(Test.init(), null, 'the test provider initializes on a keyless deploy like always');
    });
  });

  // Absent is the local shape: only a deploy writes the status. Each init is
  // then blocked by its OWN missing input: a credential in the env, or a key
  // in config/omega.json5 the offline fixture leaves null.
  test('licensed-and-absent-both-leave-init-exactly-as-it-was', async () => {
    for (const status of ['licensed', undefined]) {
      const noKeys = Object.fromEntries(PROVIDER_KEYS.map((key) => [key, undefined]));

      await withEnv({ ...noKeys, OMEGA_LICENSE_STATUS: status }, async () => {
        for (const [name, library] of REAL_PROVIDERS) {
          const error = await throwsFrom(() => library.init(), `${name} still needs its credentials`);

          assert.notStrictEqual(error.name, 'UnlicensedPaymentsError', `${name} must not be license-gated when status is ${status}`);
          assert.match(error.message, /environment variables? (is|are) required|is required in config\/omega\.json5/, `${name} fails for its own missing input, got: ${error.message}`);
        }
      });
    }
  });
});
