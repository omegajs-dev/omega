/**
 * What the intent route is ASKED for versus what the checkout page SHOWED.
 *
 * When the trial-eligibility check times out or fails, the DISPLAY quotes no
 * trial (a price the server has not confirmed is never shown), but the payload
 * still asks for one. The intent route re-checks eligibility and downgrades a
 * buyer who does not qualify, so asking costs nothing, while NOT asking costs a
 * qualifying buyer their offer over a slow network.
 *
 * Each case sends one intent through the REAL api module over the REAL state it
 * reads, and checks the payload the intent route received.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { checkoutModules } = require('../../lib/checkout-boot.js');

// A plan that sells a 14-day trial, and one that sells none.
const TRIAL_PRODUCT = { id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { annually: 10000 }, trial: { days: 14 } };
const NO_TRIAL_PRODUCT = { id: 'basic', name: 'Basic', type: 'subscription', unitAmount: { annually: 5000 } };

/** Send one intent from a page the server gave this trial answer (none: it is still UNKNOWN); hand back the payload. */
async function intentFor({ answer, product = TRIAL_PRODUCT } = {}) {
  const { bindings, sendIntent } = await checkoutModules({ config: { environment: 'production' } });
  const answered = answer === undefined ? {} : { trialEligibility: answer, trialEligible: answer };

  const { order } = await bindings({ product, frequency: 'annually', ...answered });
  assert.strictEqual(order.trial.show, answer === true, 'the page quotes a trial only on a confirmed yes');

  return sendIntent();
}

describe('checkout-trial-payload', () => {
  test('an UNKNOWN answer still asks the route for the trial the page did not quote', async () => {
    const payload = await intentFor();

    assert.strictEqual(payload.trial, true, 'the buyer keeps the offer the server can still grant them');
  });

  test('an unknown answer on a product that sells no trial asks for nothing', async () => {
    const payload = await intentFor({ product: NO_TRIAL_PRODUCT });

    assert.strictEqual(payload.trial, false, 'there is no trial to ask for');
  });

  test('a confirmed NO is sent as a no', async () => {
    const payload = await intentFor({ answer: false });

    assert.strictEqual(payload.trial, false, 'the server already said this buyer has had their trial');
  });

  test('a confirmed YES is sent as a yes, exactly as the page quoted it', async () => {
    const payload = await intentFor({ answer: true });

    assert.strictEqual(payload.trial, true);
  });
});
