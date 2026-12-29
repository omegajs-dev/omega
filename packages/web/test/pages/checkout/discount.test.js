/**
 * The checkout discount code, client end (`core/js/pages/payment/checkout/
 * modules/discount.js` + `modules/api.js`): a code the server accepts must land
 * as an APPLIED discount, not as "Invalid discount code".
 *
 * wonderful-fetch defaults `response` to `'raw'`: without `response: 'json'` every
 * body property reads `undefined` and every code falls into the invalid branch. So
 * the REAL library asks here, and only the payment route's answer is the case's.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { clientConfig } = require('../../../dist/vendor/config/index.js');
const { checkoutModules, DISCOUNT } = require('../../lib/checkout-boot.js');

// The plan the summary prices against: $100 a year, the state's default cycle.
const PRODUCT = { id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { monthly: 1000, annually: 10000 } };

// The same plan sold with a free trial, for the cases where the trial is what
// changes the sentence the receipt writes.
const TRIAL_PRODUCT = { ...PRODUCT, trial: { days: 14 } };

/**
 * A checkout with this in its state.
 * @param {object} [product] - the product on the page
 * @param {object} [options] - `trialEligible`, the flag the trial routes read
 */
async function checkoutFor(product = PRODUCT, { trialEligible = false } = {}) {
  const checkout = await checkoutModules();
  await checkout.bindings({ product, trialEligible });

  return checkout;
}

describe('checkout-discount', () => {
  test('discount: a code the server accepts is applied, not rejected', async () => {
    const { applyCode } = await checkoutFor();
    const { ui, state } = await applyCode('save20', { valid: true, code: 'SAVE20', percent: 20 });

    assert.strictEqual(ui.success, true, 'a server answer of valid=true must reach the success state');
    assert.strictEqual(ui.error, false, 'and must never render the invalid message');
    assert.strictEqual(ui.message, 'Discount applied: 20% off', 'the percent comes off the parsed body');
    assert.strictEqual(state.discountCode, 'SAVE20', 'the applied code is what the intent call sends');
    assert.strictEqual(state.discountPercent, 20, 'and the percent is what the receipt rows price against');
  });

  test('discount: the validate call sends the normalized code to the discount route, once', async () => {
    const { applyCode, requests } = await checkoutFor();
    await applyCode(' save20 ', { valid: true, code: 'SAVE20', percent: 20 });

    const asked = requests(DISCOUNT);
    assert.strictEqual(asked.length, 1, 'one validation request per apply');
    assert.strictEqual(new URL(asked[0].url).origin, 'https://api.brand.test', 'on the brand\'s API');
    assert.strictEqual(asked[0].query.code, 'SAVE20', 'the code is normalized before it is sent');
  });

  test('discount: a percent code prices the receipt against the percent', async () => {
    // The shape that always worked, pinned beside the amount shape below: the
    // two must stay computed the same way.
    const { applyCode } = await checkoutFor();
    const { bindings } = await applyCode('save20', { valid: true, code: 'SAVE20', percent: 20, duration: 'once' });

    assert.strictEqual(bindings.checkout.discount.hasDiscount, true, 'the receipt shows a discount row');
    assert.strictEqual(bindings.checkout.discount.label, '20%', 'labelled by the percent it takes off');
    assert.strictEqual(bindings.checkout.discount.amount, '$20.00', '20% of $100, the whole price with its sign');
    assert.strictEqual(bindings.order.total, '$80.00', 'and the total is what the card will be charged');
  });

  test('discount: half a cent goes up, as the backend charges it, and the lines still add up', async () => {
    // Half of 1999 is 999.5: the backend charges 1000, so 999 came off
    const { applyCode } = await checkoutFor({ id: 'kit', name: 'Kit', type: 'one-time', unitAmount: { once: 1999 } });
    const { bindings } = await applyCode('half', { valid: true, code: 'HALF', percent: 50, duration: 'once' });

    assert.deepStrictEqual([bindings.checkout.pricing.subtotal, bindings.checkout.discount.amount, bindings.order.total], ['$19.99', '$9.99', '$10.00']);
  });

  test('discount: an amount code is money off, not an undefined percent', async () => {
    // The backend also issues FLAT codes, `{ unitAmount: 1000, duration: 'once' }`
    // with no `percent` key at all (the seeded WELCOME10OFF): reading only
    // `result.percent` says "undefined% off" and reports no discount, while the
    // backend charges one.
    const { applyCode } = await checkoutFor();
    const { ui, state, bindings } = await applyCode('welcome10off', { valid: true, code: 'WELCOME10OFF', unitAmount: 1000, duration: 'once' });

    assert.strictEqual(ui.success, true, 'a valid flat code is applied');
    assert.strictEqual(ui.message, 'Discount applied: $10.00 off', 'and says what it takes off, in the page\'s money format');
    assert.strictEqual(state.discountPercent, 0, 'there is no percent in this shape');

    assert.strictEqual(bindings.checkout.discount.hasDiscount, true, 'the receipt shows the discount the backend WILL charge');
    assert.strictEqual(bindings.checkout.discount.amount, '$10.00', '$10 off the first charge');
    assert.strictEqual(bindings.checkout.discount.label, 'WELCOME10OFF', 'labelled by the code: "$10.00" beside "-$10.00" says it twice');
    assert.strictEqual(bindings.order.total, '$90.00', '$100 less $10 due today');
    assert.match(bindings.order.termsText, /first payment only/, 'and the first-payment-only note still rides along');

    assert.ok(!JSON.stringify(bindings).includes('undefined'), 'no binding renders the word undefined');
  });

  test('discount: a brand in euros refuses a charge of nothing in euros too', async () => {
    // PayPal alone, so a code that covers the whole price leaves no way to pay
    const { payment } = clientConfig({ payment: { currency: 'EUR', providers: { paypal: { clientId: 'paypal-client-id' } } } });
    const { applyCode, bindings: open } = await checkoutModules({ config: { payment } });
    await open({ product: PRODUCT, providers: payment.providers, capabilities: payment.capabilities });

    const { bindings } = await applyCode('hundredoff', { valid: true, code: 'HUNDREDOFF', unitAmount: 10000, duration: 'once' });

    assert.strictEqual(bindings.checkout.discount.error, true, 'the premise: the code is refused');
    assert.ok(bindings.checkout.discount.errorMessage.includes('can take a €0.00 charge'), bindings.checkout.discount.errorMessage);
  });

  test('discount: a once code discounts today and leaves the renewal at list price', async () => {
    // The receipt must not reduce the recurring row too: a $100 plan with a 15%
    // code would advertise a $85 renewal the backend charges $100 for. The
    // server's own `duration` decides it, in BOTH code shapes.
    const { applyCode } = await checkoutFor();
    const percent = await applyCode('welcome15', { valid: true, code: 'WELCOME15', percent: 15, duration: 'once' });

    assert.strictEqual(percent.state.discountDuration, 'once', 'the server\'s duration reaches the state');
    assert.strictEqual(percent.bindings.order.total, '$85.00', 'the discount comes off today');
    assert.match(percent.bindings.order.termsText, /renew on .* for \$100\.00/, 'the terms line quotes the list-price renewal we will actually charge');

    const amount = await applyCode('welcome10off', { valid: true, code: 'WELCOME10OFF', unitAmount: 1000, duration: 'once' });

    assert.strictEqual(amount.bindings.order.total, '$90.00', 'the flat shape comes off today the same way');
    assert.match(amount.bindings.order.termsText, /renew on .* for \$100\.00/, 'and its terms line leaves the renewal at list price too');
  });

  test('discount: a trial + a once code quotes the DISCOUNTED first charge', async () => {
    // The trial terms line names the charge that lands when the trial ends: the
    // first invoice, the one the `once` coupon is attached to (stripe sends
    // `discounts: [{ coupon }]` beside `trial_period_days`). List price there
    // would promise a bigger first charge than the card will see.
    const { applyCode } = await checkoutFor(TRIAL_PRODUCT, { trialEligible: true });
    const { bindings } = await applyCode('welcome15', { valid: true, code: 'WELCOME15', percent: 15, duration: 'once' });

    assert.strictEqual(bindings.order.total, '$0.00', 'nothing is due today: it is a free trial');
    assert.match(bindings.order.termsText, /charged \$85\.00/, 'the first charge after the trial carries the discount');
    assert.match(bindings.order.termsText, /renews at \$100\.00/, 'and every renewal after it is list price');
  });

  test('discount: a trial with no code quotes list price, unchanged', async () => {
    const { applyCode } = await checkoutFor(TRIAL_PRODUCT, { trialEligible: true });
    const { bindings } = await applyCode('nope', { valid: false });

    assert.strictEqual(bindings.checkout.discount.hasDiscount, false, 'no discount was applied');
    assert.match(bindings.order.termsText, /charged \$100\.00/, 'so the first charge is the list price');
    assert.ok(!/renews at/.test(bindings.order.termsText), 'and there is no second price to explain');
  });

  test('trial: the length is the catalog\'s number, never a framework constant', async () => {
    // A trial is CATALOG data, so every sentence that names its length reads the
    // product: the message AND the renewal date the terms line computes. Pinned
    // with a 3-day plan precisely because 3 is no framework constant a fallback
    // could reach for.
    const { applyCode } = await checkoutFor({ ...PRODUCT, trial: { days: 3 } }, { trialEligible: true });
    const { bindings } = await applyCode('nope', { valid: false });

    assert.strictEqual(bindings.order.trial.message, 'Start your 3-day free trial today!', 'the message states the real length');

    const renewal = new Date();
    renewal.setDate(renewal.getDate() + 3);
    const formatted = renewal.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    assert.ok(bindings.order.termsText.includes(formatted), 'and the first charge lands 3 days out, not 7');
  });

  test('discount: a code the server rejects still lands the error message', async () => {
    const { applyCode } = await checkoutFor();
    const { ui, state, bindings } = await applyCode('nope', { valid: false });

    assert.strictEqual(ui.error, true, 'an invalid code is still an error');
    assert.strictEqual(ui.success, false, 'and never a success');
    assert.strictEqual(ui.message, 'Invalid discount code', 'with the message the bindings show');
    assert.strictEqual(state.discountCode, null, 'nothing is carried into the intent call');
    assert.strictEqual(state.discountPercent, 0, 'and the receipt keeps full price');
    assert.strictEqual(bindings.checkout.discount.hasDiscount, false, 'so the receipt shows no discount row');
    assert.strictEqual(bindings.order.total, '$100.00', 'and charges full price');
  });

  test('discount: an empty code asks for one instead of calling the server', async () => {
    const { applyCode, requests } = await checkoutFor();
    const { ui } = await applyCode('   ', { valid: true, code: 'X', percent: 5 });

    assert.strictEqual(requests(DISCOUNT).length, 0, 'an empty field is answered locally');
    assert.strictEqual(ui.error, true, 'and reads as an error');
    assert.strictEqual(ui.message, 'Please enter a discount code', 'with the prompt, not the rejection');
  });
});
