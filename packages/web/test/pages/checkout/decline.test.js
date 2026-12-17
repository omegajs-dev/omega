/**
 * The dev decline simulation, checkout end (`core/js/pages/payment/checkout/
 * modules/api.js`): the ONE intent POST turns the palette's `_dev_decline` param
 * (modules/dev-section.js) into the intent route's `simulate: 'decline'`. The param
 * is the whole state, so nothing is consumed or cleared here, and it is read only
 * when omega.isDevelopment().
 *
 * Each case sends the REAL intent from a page at that address.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { checkoutModules, SUBSCRIPTION } = require('../../lib/checkout-boot.js');

/** A checkout at one address, ready to send its intent. A dev page is handed the local stack's port map. */
async function checkoutAt(search, { development = true } = {}) {
  const checkout = await checkoutModules({
    search,
    config: development ? { environment: 'development', dev: { ports: { hosting: 5002 } } } : { environment: 'production' },
  });
  await checkout.bindings({ product: SUBSCRIPTION, frequency: 'monthly' });

  return checkout;
}

describe('checkout-decline', () => {
  test('decline simulation: the applied param arms the intent, and stays armed after it', async () => {
    const { sendIntent, page } = await checkoutAt('?product=premium&_dev_decline=true');

    assert.strictEqual((await sendIntent()).simulate, 'decline', 'the armed checkout should ask the intent route to simulate a decline');
    assert.strictEqual((await sendIntent()).simulate, 'decline', 'the param is the whole state: nothing is consumed, so a retry declines too');
    assert.strictEqual(page.url(), 'https://brand.test/payment/checkout?product=premium&_dev_decline=true', 'and the address still says so');
  });

  test('decline simulation: the bare param is an arm', async () => {
    const { sendIntent } = await checkoutAt('?_dev_decline');

    assert.strictEqual((await sendIntent()).simulate, 'decline', 'presence is the arm: a hand-typed param needs no value');
  });

  test('decline simulation: an unarmed dev checkout sends no simulate', async () => {
    const { sendIntent } = await checkoutAt('?product=premium');

    assert.strictEqual(Object.hasOwn(await sendIntent(), 'simulate'), false, 'dev alone must not simulate anything');
  });

  test('decline simulation: production never reads the param', async () => {
    const { sendIntent } = await checkoutAt('?_dev_decline=true', { development: false });

    assert.strictEqual(Object.hasOwn(await sendIntent(), 'simulate'), false, 'a param a real user landed on can never decline their checkout');
  });
});
