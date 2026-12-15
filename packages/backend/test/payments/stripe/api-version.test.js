/**
 * Test: omega speaks to Stripe in one stated API version.
 *
 * Stripe changes the shape of its answers between versions, and its Node library asks
 * for its own version when the caller names none, so an upgrade of the library would
 * change every field the backend reads with nothing here saying so. The version is one
 * constant, every client asks for it, and it holds the installed library's major.
 *
 * Plain node: the SDK builds its client with no call to Stripe.
 */
const Stripe = require('../../../dist/omega/libraries/payment/providers/stripe.js');
const { STRIPE_API_VERSION } = require('../../../dist/vendor/config/index.js');
const StripeSdk = require('stripe');
const assert = require('node:assert/strict');
const { describe, test, ownEnv } = require('@omega.js/backend/test');

/** The word after the dot: Stripe's monthly versions inside one major break nothing */
const major = (version) => String(version).split('.')[1];

describe('The Stripe API version', () => {
  test('the stated version has the same major as the installed library\'s own', () => {
    assert.strictEqual(typeof STRIPE_API_VERSION, 'string', '@omega.js/config states the version');
    assert.ok(major(STRIPE_API_VERSION), `the stated version names a major, got ${STRIPE_API_VERSION}`);
    assert.strictEqual(major(StripeSdk.API_VERSION), major(STRIPE_API_VERSION), 'a library upgrade that changes the shape fails here first');
  });

  test('the backend\'s client asks for the stated version', () => {
    const client = Stripe.init({ env: ownEnv({ OMEGA_LICENSE_STATUS: undefined, STRIPE_SECRET_KEY: 'sk_test_api_version' }) });

    assert.strictEqual(client.getApiField('version'), STRIPE_API_VERSION, 'every request the client makes names the stated version');
  });
});
