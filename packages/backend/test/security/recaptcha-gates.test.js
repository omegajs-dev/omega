/**
 * Test: the two routes reCAPTCHA guards ask for the secret of the instance that
 * serves the request. This process holds none, so a gate that read the process
 * would pass every token, and each route would go on past it.
 *
 * Each handler is called directly on a production instance of the case's own,
 * since a testing run skips the gate. No secret means no call to Google, and a
 * missing token is refused before one.
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, applyEnv } = require('@omega.js/backend/test');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const { User } = require('../../dist/omega/helpers/account.js');
const { buildUser, callHandler } = require('../lib/_route-harness.js');
const { productionEnv } = require('../lib/_signal-env.js');
const { omegaOn } = require('../lib/_staged-omega.js');

const intentHandler = loadHandler(require.resolve('../../dist/omega/routes/payments/intent/post.js'));
const contactHandler = loadHandler(require.resolve('../../dist/omega/routes/marketing/contacts/post.js'));

// Empty, not absent: the boot's .env cascade fills an absent name.
applyEnv({ RECAPTCHA_SECRET_KEY: '' });

/** The run's brand in production, on an env of the case's own that holds a secret. */
async function keyedOmega() {
  const { omega } = await emulator();

  return omegaOn(omega, productionEnv({ RECAPTCHA_SECRET_KEY: 'test-secret-never-sent' }));
}

/** The request was refused by the gate: a 403 in its own words, which no other guard of these routes uses. */
function assertGated(sent) {
  assert.strictEqual(sent.code, 403, `a request with no token is refused, got ${sent.code}: ${JSON.stringify(sent.body)}`);
  assert.match(`${sent.body}`, /^Request could not be verified/, 'and the refusal is the reCAPTCHA gate\'s');
}

describe('the reCAPTCHA gates read the secret off the instance', () => {
  test('the payment intent route refuses a request with no token', async () => {
    const { accounts, firestore } = await emulator();
    // A purchaser with an auth user and a user doc, so no other guard answers first
    const sent = await callHandler({
      omega: await keyedOmega(),
      handler: intentHandler,
      functionName: 'payments-intent',
      user: buildUser(await firestore.get(`users/${accounts.basic.uid}`)),
      data: { provider: 'stripe', productId: 'premium', frequency: 'monthly', trial: false, verification: {}, attribution: null, trackingConsent: null, discount: null, supplemental: {}, simulate: null },
    });

    assertGated(sent);
  });

  test('the marketing contact route refuses a public request with no token', async () => {
    const sent = await callHandler({
      omega: await keyedOmega(),
      handler: contactHandler,
      functionName: 'marketing-contact',
      user: new User({}),
      data: { email: 'rachel.greene@gmail.com', source: 'backend-test' },
    });

    assertGated(sent);
  });
});
