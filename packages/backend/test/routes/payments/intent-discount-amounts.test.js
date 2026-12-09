/**
 * Test: the test intent provider applies a validated discount to the amounts:
 * Stripe does the math on its own checkout page, the test provider has none, so
 * the confirmation URL is where a discounted checkout must quote its price.
 *
 * Each case calls the handler DIRECTLY through the shared route harness as its
 * OWN seeded persona (`intent-discount-<case>`): every case buys a subscription,
 * so one account per case keeps the checkout guard from refusing the next.
 * Everything downstream is the real pipeline. Product-agnostic: resolves the
 * first paid product from config.payment.products.
 */
const { buildUser, callHandler } = require('./_route-harness.js');
const discountCodes = require('../../../dist/omega/libraries/payment/discount-codes.js');
const analytics = require('../../../dist/omega/events/firestore/payments-webhooks/analytics.js');

const PayPal = require('../../../dist/omega/libraries/payment/providers/paypal.js');

const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../../dist/omega/routes/payments/intent/post.js'));
const { buildConfirmationUrl } = require('../../../dist/omega/routes/payments/intent/confirmation-url.js');
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');

// What each code is worth, pinned against the discount-codes SSOT below so a
// repriced code fails here instead of silently changing what the test asserts.
// Stripe coupons come in two shapes and the seeded set now carries both: a
// percent_off code and an amount_off one
// ([#239](https://github.com/Omega-JS-Stack/omega/issues/239)).
const PERCENT_CODE = 'WELCOME15';
const ONE_TIME_CODE = 'FLASH20';
const AMOUNT_CODE = 'WELCOME10OFF';
const AMOUNT_OFF = 10;

/**
 * This suite's purchaser for one case, from the seed roster
 * ([#406](https://github.com/Omega-JS-Stack/omega/issues/406)). Every case here
 * BUYS a subscription and the checkout guard rejects a caller who already holds
 * one, so each case drives its own account: declared up front as
 * `intent-discount-<case>`, never minted mid-test. The caller is built from the
 * seeded DOC, so it is the record the route reads, not a shape invented here.
 */
async function purchaser(accounts, firestore, omega, name) {
  const account = accounts[`intent-discount-${name}`];

  if (!account) {
    throw new Error(`No seeded persona for the intent-discount case '${name}'`);
  }

  const doc = await firestore.get(`users/${account.uid}`);

  if (!doc) {
    throw new Error(`The seeded persona for '${name}' has no user doc: the checkout guard would refuse it`);
  }

  return { uid: account.uid, user: buildUser(doc) };
}

/**
 * What schemas/payments/intent/post.js resolves a bare checkout request to: the
 * handler receives settings already defaulted
 */
function checkoutSettings(overrides) {
  return {
    provider: 'test',
    frequency: null,
    trial: false,
    verification: {},
    attribution: {},
    trackingConsent: null,
    discount: null,
    supplemental: {},
    simulate: null,
    ...overrides,
  };
}

function amountFromUrl(url) {
  return new URL(url).searchParams.get('amount');
}

/**
 * The webhook doc the test provider's auto-fired event lands in
 */
async function waitForWebhook(t, firestore, eventId) {
  return t.waitFor(async () => {
    const doc = await firestore.get(`payments-webhooks/${eventId}`);
    assert.ok(doc, `the webhook ${eventId} is written`);
    return doc;
  }, { timeout: 30000, interval: 500 });
}

function eventIdFor(sessionId) {
  return sessionId.replace('_test-cs-', '_test-evt-');
}

describe('Test intent provider: discounts move the first-charge amounts', () => {
  const state = {};

  test('setup', async (t) => {
    const { config } = await emulator();
    const paidProduct = (config.payment?.products || []).find((p) => p.id !== 'basic' && p.type === 'subscription' && p.prices);

    if (!paidProduct) {
      return t.skip('No paid subscription product configured in this brand');
    }

    state.product = paidProduct;
    state.frequency = Object.keys(paidProduct.prices)[0];
    state.price = paidProduct.prices[state.frequency];
    state.oneTimeProduct = (config.payment?.products || []).find((p) => p.type === 'one-time' && p.prices?.once);

    // The other end of the same code: a frequency it covers WHOLE, which is
    // the checkout PayPal and Coinbase cannot be handed at all
    state.fullCoverFrequency = Object.keys(paidProduct.prices).find((f) => paidProduct.prices[f] > 0 && paidProduct.prices[f] <= AMOUNT_OFF) || null;
    state.fullCoverPrice = state.fullCoverFrequency ? paidProduct.prices[state.fullCoverFrequency] : null;

    // A flat-dollar code only MOVES a number on a charge bigger than it is:
    // on anything smaller it floors at $0, which is also what a trial quotes.
    // Bill the amount cases against a frequency that can show the difference.
    state.amountFrequency = Object.keys(paidProduct.prices).find((f) => paidProduct.prices[f] > AMOUNT_OFF) || null;
    state.amountPrice = state.amountFrequency ? paidProduct.prices[state.amountFrequency] : null;

    // The codes this suite spends, straight from the SSOT
    assert.strictEqual(discountCodes.DISCOUNT_CODES[PERCENT_CODE].percent, 15, `${PERCENT_CODE} should be 15% off`);
    assert.strictEqual(discountCodes.DISCOUNT_CODES[ONE_TIME_CODE].percent, 20, `${ONE_TIME_CODE} should be 20% off`);
    assert.strictEqual(discountCodes.DISCOUNT_CODES[AMOUNT_CODE].amount, AMOUNT_OFF, `${AMOUNT_CODE} should be $${AMOUNT_OFF} off`);
    assert.strictEqual(discountCodes.DISCOUNT_CODES[AMOUNT_CODE].percent, undefined, `${AMOUNT_CODE} should be amount-based, not percent-based`);
  });

  test('a-percent-discount-lands-in-the-confirmation-url', async () => {
    const { accounts, firestore, omega } = await emulator();
    const { user } = await purchaser(accounts, firestore, omega, 'percent-url');
    const expected = parseFloat((state.price * 0.85).toFixed(2));

    const sent = await callHandler({
      omega,
      handler,
      functionName: 'payments-intent',
      user,
      data: checkoutSettings({ productId: state.product.id, frequency: state.frequency, discount: PERCENT_CODE }),
    });

    assert.strictEqual(sent.code, 200, `Checkout should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(amountFromUrl(sent.body.url), String(expected), `The confirmation URL should quote the discounted first charge ($${expected}), not the full $${state.price}`);
  });

  test('the-route-discounts-the-url-for-every-provider', async () => {
    // A real provider applies its coupon on its own page and never revisits
    // this URL, whose amount the client's tracking reads into GA4/pixel revenue:
    // the route's own builder with provider=stripe proves the discount is the
    // ROUTE's promise, not the test provider's.
    const args = {
      product: state.product,
      productId: state.product.id,
      productType: 'subscription',
      frequency: state.frequency,
      provider: 'stripe',
      trial: false,
      orderId: '0000-0000-0000',
    };
    const discount = discountCodes.validate(PERCENT_CODE);
    const expected = parseFloat((state.price * 0.85).toFixed(2));

    const discounted = buildConfirmationUrl('https://example.com', { ...args, discount });
    assert.strictEqual(amountFromUrl(discounted), String(expected), `A Stripe checkout should quote the discounted first charge ($${expected}) too`);

    const undiscounted = buildConfirmationUrl('https://example.com', { ...args, discount: null });
    assert.strictEqual(amountFromUrl(undiscounted), String(state.price), 'An undiscounted checkout should be left at the list price');

    if (state.product.trial?.days) {
      const trialing = buildConfirmationUrl('https://example.com', { ...args, trial: true, discount });
      assert.strictEqual(amountFromUrl(trialing), '0', 'A trial charges nothing today, coupon or not');
    }
  });

  test('a-percent-discount-lands-on-the-webhook-subscription', async (t) => {
    const { accounts, firestore, omega } = await emulator();
    const { user } = await purchaser(accounts, firestore, omega, 'percent-payload');

    const sent = await callHandler({
      omega,
      handler,
      functionName: 'payments-intent',
      user,
      data: checkoutSettings({ productId: state.product.id, frequency: state.frequency, discount: PERCENT_CODE }),
    });

    assert.strictEqual(sent.code, 200, `Checkout should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);

    // Stripe attaches the coupon it applied to the subscription: the synthetic
    // payload carries the same thing, so a reader of the webhook can see WHICH
    // code moved the money
    const webhookDoc = await waitForWebhook(t, firestore, eventIdFor(sent.body.id));
    const coupon = webhookDoc.raw?.data?.object?.discount?.coupon;

    assert.ok(coupon, `The fired subscription should carry the discount, got ${JSON.stringify(webhookDoc.raw?.data?.object?.discount)}`);
    assert.strictEqual(coupon.percent_off, 15, 'The coupon should be 15% off');
    assert.strictEqual(coupon.duration, 'once', 'The coupon should apply to the first charge only');
    assert.strictEqual(coupon.name, PERCENT_CODE, 'The coupon should name the code that was redeemed');
  });

  test('a-declined-first-invoice-bills-the-discounted-amount', async (t) => {
    const { accounts, firestore, omega } = await emulator();
    // The subscription event carries the coupon; the INVOICE is where Stripe
    // reports the money: and the declined checkout is the one path that fires
    // one, so it is where the discounted first charge is provable end to end
    const { user } = await purchaser(accounts, firestore, omega, 'percent-invoice');
    const expectedCents = Math.round(parseFloat((state.price * 0.85).toFixed(2)) * 100);

    const sent = await callHandler({
      omega,
      handler,
      functionName: 'payments-intent',
      user,
      data: checkoutSettings({ productId: state.product.id, frequency: state.frequency, discount: PERCENT_CODE, simulate: 'decline' }),
    });

    assert.strictEqual(sent.code, 200, `A declined checkout still starts, got ${sent.code}: ${JSON.stringify(sent.body)}`);

    const invoiceDoc = await waitForWebhook(t, firestore, `${eventIdFor(sent.body.id)}-invoice`);

    assert.strictEqual(invoiceDoc.raw?.data?.object?.amount_due, expectedCents, `The failed first invoice should bill the discounted ${expectedCents} cents, not the full ${Math.round(state.price * 100)}`);
  });

  test('a-one-time-purchase-is-discounted-in-the-url-and-the-session', async (t) => {
    const { accounts, firestore, omega } = await emulator();
    if (!state.oneTimeProduct) {
      return t.skip('No one-time product configured in this brand');
    }

    const { user } = await purchaser(accounts, firestore, omega, 'one-time');
    const price = state.oneTimeProduct.prices.once;
    const expected = parseFloat((price * 0.8).toFixed(2));

    const sent = await callHandler({
      omega,
      handler,
      functionName: 'payments-intent',
      user,
      // A cadence the caller had no business sending on a one-time product,
      // the shape a live checkout sends: the route decides a one-time buy
      // bills on `once`.
      data: checkoutSettings({ productId: state.oneTimeProduct.id, frequency: 'annually', discount: ONE_TIME_CODE }),
    });

    assert.strictEqual(sent.code, 200, `Checkout should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(amountFromUrl(sent.body.url), String(expected), `The confirmation URL should quote $${expected}, not the full $${price}`);

    // What the caller asked for never reaches the record: the intent doc is
    // what the webhook and every reader after it read back
    const intentDoc = await firestore.get(`payments-intents/${sent.body.orderId}`);

    assert.strictEqual(intentDoc.frequency, 'once', `A one-time intent should record 'once', got '${intentDoc.frequency}'`);
    assert.strictEqual(new URL(sent.body.url).searchParams.get('frequency'), 'once', 'And the confirmation URL should say the same');
    assert.strictEqual(new URL(sent.body.url).searchParams.get('type'), 'one-time', 'The confirmation URL should name the product type outright');

    const webhookDoc = await waitForWebhook(t, firestore, eventIdFor(sent.body.id));
    const session = webhookDoc.raw?.data?.object;

    assert.strictEqual(session?.amount_total, Math.round(expected * 100), `The session should charge ${Math.round(expected * 100)} cents`);
    assert.strictEqual(session?.total_details?.amount_discount, Math.round((price - expected) * 100), 'The session should report what the coupon took off');
  });

  test('no-discount-leaves-the-amounts-alone', async (t) => {
    const { accounts, firestore, omega } = await emulator();
    const { user } = await purchaser(accounts, firestore, omega, 'none');

    const sent = await callHandler({
      omega,
      handler,
      functionName: 'payments-intent',
      user,
      data: checkoutSettings({ productId: state.product.id, frequency: state.frequency }),
    });

    assert.strictEqual(sent.code, 200, `Checkout should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(amountFromUrl(sent.body.url), String(state.price), 'An undiscounted checkout should still quote the full price');

    const webhookDoc = await waitForWebhook(t, firestore, eventIdFor(sent.body.id));

    assert.strictEqual(webhookDoc.raw?.data?.object?.discount, undefined, 'An undiscounted subscription should carry no coupon');
  });

  test('a-trial-with-a-discount-still-charges-nothing-now', async (t) => {
    const { accounts, firestore, omega } = await emulator();
    if (!state.product.trial?.days) {
      return t.skip('The paid product configures no trial');
    }

    const { user } = await purchaser(accounts, firestore, omega, 'trial');

    const sent = await callHandler({
      omega,
      handler,
      functionName: 'payments-intent',
      user,
      data: checkoutSettings({ productId: state.product.id, frequency: state.frequency, trial: true, discount: PERCENT_CODE }),
    });

    assert.strictEqual(sent.code, 200, `Checkout should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(amountFromUrl(sent.body.url), '0', 'A trial charges nothing today: a coupon takes its cut off nothing');
  });

  test('an-amount-discount-lands-in-the-confirmation-url', async (t) => {
    const { accounts, firestore, omega } = await emulator();
    if (!state.amountFrequency) {
      return t.skip(`No configured price is bigger than the $${AMOUNT_OFF} code`);
    }

    const { user } = await purchaser(accounts, firestore, omega, 'amount-url');
    const expected = parseFloat((state.amountPrice - AMOUNT_OFF).toFixed(2));

    const sent = await callHandler({
      omega,
      handler,
      functionName: 'payments-intent',
      user,
      data: checkoutSettings({ productId: state.product.id, frequency: state.amountFrequency, discount: AMOUNT_CODE }),
    });

    assert.strictEqual(sent.code, 200, `Checkout should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(amountFromUrl(sent.body.url), String(expected), `The confirmation URL should quote the discounted first charge ($${expected}), not the full $${state.amountPrice}`);
  });

  test('an-amount-discount-lands-on-the-webhook-subscription-in-cents', async (t) => {
    const { accounts, firestore, omega } = await emulator();
    if (!state.amountFrequency) {
      return t.skip(`No configured price is bigger than the $${AMOUNT_OFF} code`);
    }

    const { user } = await purchaser(accounts, firestore, omega, 'amount-payload');

    const sent = await callHandler({
      omega,
      handler,
      functionName: 'payments-intent',
      user,
      data: checkoutSettings({ productId: state.product.id, frequency: state.amountFrequency, discount: AMOUNT_CODE }),
    });

    assert.strictEqual(sent.code, 200, `Checkout should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);

    // Stripe's `amount_off` is CENTS while ours is dollars: the synthetic
    // payload has to convert, or a reader of the webhook sees a $10 coupon
    // as 10 cents
    const webhookDoc = await waitForWebhook(t, firestore, eventIdFor(sent.body.id));
    const coupon = webhookDoc.raw?.data?.object?.discount?.coupon;

    assert.ok(coupon, `The fired subscription should carry the discount, got ${JSON.stringify(webhookDoc.raw?.data?.object?.discount)}`);
    assert.strictEqual(coupon.amount_off, AMOUNT_OFF * 100, `The coupon should be ${AMOUNT_OFF * 100} cents off`);
    assert.strictEqual(coupon.percent_off, null, 'An amount-based coupon carries no percent');
    assert.strictEqual(coupon.duration, 'once', 'The coupon should apply to the first charge only');
    assert.strictEqual(coupon.name, AMOUNT_CODE, 'The coupon should name the code that was redeemed');
  });

  test('a-trial-with-an-amount-discount-still-charges-nothing-now', async (t) => {
    const { accounts, firestore, omega } = await emulator();
    if (!state.product.trial?.days) {
      return t.skip('The paid product configures no trial');
    }

    const { user } = await purchaser(accounts, firestore, omega, 'amount-trial');

    const sent = await callHandler({
      omega,
      handler,
      functionName: 'payments-intent',
      user,
      data: checkoutSettings({ productId: state.product.id, frequency: state.amountFrequency || state.frequency, trial: true, discount: AMOUNT_CODE }),
    });

    assert.strictEqual(sent.code, 200, `Checkout should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(amountFromUrl(sent.body.url), '0', 'A trial charges nothing today: a flat-dollar coupon comes off nothing');
  });

  test('analytics-reports-the-amount-discount-and-a-full-price-renewal', async (t) => {
    if (!state.amountFrequency) {
      return t.skip(`No configured price is bigger than the $${AMOUNT_OFF} code`);
    }

    // Revenue is reported off the same first-charge math the URL quotes. The
    // gate in front of it read `discount.percent > 0`, so an amount-based
    // code would have tracked the LIST price as revenue while the customer
    // paid less.
    const unified = {
      product: { id: state.product.id, name: state.product.name },
      status: 'active',
      trial: { claimed: false },
      payment: { frequency: state.amountFrequency, price: state.amountPrice, resourceId: 'sub_test_analytics_amount' },
    };
    const order = { discount: discountCodes.validate(AMOUNT_CODE) };
    const expected = parseFloat((state.amountPrice - AMOUNT_OFF).toFixed(2));

    const resolved = analytics.resolvePaymentEvent('subscription', 'new-subscription', 'customer.subscription.created', unified, order);
    assert.strictEqual(resolved.value, expected, `Tracked revenue should be the discounted $${expected}, not the list $${state.amountPrice}`);

    // A renewal is deliberately full price: a 'once' coupon is spent
    const renewal = analytics.resolvePaymentEvent('subscription', null, 'invoice.payment_succeeded', unified, order);
    assert.strictEqual(renewal.value, state.amountPrice, 'Renewals still track the full price');
  });

  test('analytics-reports-the-discounted-amount-as-revenue', async () => {
    // The first-charge math the URL quotes is what analytics reports as
    // revenue, both from applyToAmount(): the discounted branch is pinned here,
    // so the confirmation page and the server-side purchase event agree on
    // what the customer paid.
    const unified = {
      product: { id: state.product.id, name: state.product.name },
      status: 'active',
      trial: { claimed: false },
      payment: { frequency: state.frequency, price: state.price, resourceId: 'sub_test_analytics_discount' },
    };
    const order = { discount: discountCodes.validate(PERCENT_CODE) };
    const expected = parseFloat((state.price * 0.85).toFixed(2));

    const resolved = analytics.resolvePaymentEvent('subscription', 'new-subscription', 'customer.subscription.created', unified, order);

    assert.strictEqual(resolved.reason, 'first-purchase', 'A discounted first checkout is still a first purchase');
    assert.strictEqual(resolved.value, expected, `Tracked revenue should be the discounted $${expected}, not the list $${state.price}`);

    // A renewal is deliberately full price: a 'once' coupon is spent
    const renewal = analytics.resolvePaymentEvent('subscription', null, 'invoice.payment_succeeded', unified, order);
    assert.strictEqual(renewal.value, state.price, 'Renewals still track the full price');
  });

  test('validate-returns-the-amount-a-flat-dollar-code-is-worth', async () => {
    // Everything downstream reads a validate() RESULT, never the raw table:
    // a validated amount code that reported no amount would have quietly
    // charged full price everywhere.
    const result = discountCodes.validate(AMOUNT_CODE.toLowerCase());

    assert.strictEqual(result.valid, true, 'The seeded amount code should validate');
    assert.strictEqual(result.code, AMOUNT_CODE, 'It should normalize to the uppercase code');
    assert.strictEqual(result.amount, AMOUNT_OFF, `It should report $${AMOUNT_OFF} off`);
    assert.strictEqual(result.duration, 'once', 'It should apply to the first charge only');
    assert.strictEqual(result.percent, undefined, 'It should carry no percent');

    // A percent code is unchanged: it reports a percent and no amount
    const percent = discountCodes.validate(PERCENT_CODE);
    assert.strictEqual(percent.percent, 15, 'The percent code still reports its percent');
    assert.strictEqual(percent.amount, undefined, 'The percent code carries no amount');
  });

  test('a-code-that-covers-the-whole-price-answers-400-and-never-calls-paypal', async (t) => {
    const { accounts, firestore, omega } = await emulator();
    if (!state.fullCoverFrequency) {
      return t.skip(`No configured price is small enough for the $${AMOUNT_OFF} code to cover whole`);
    }

    // The wire half: `chargeableAmount()` (libraries/payment/discount-codes.js)
    // throws its refusal coded 400, and this route repeats it to the buyer
    // instead of its neutral 500 sentence. The checkout is real; only PayPal's
    // HTTP door is watched, and it must never open.
    const { user } = await purchaser(accounts, firestore, omega, 'zero-total');
    const calls = [];
    const realRequest = PayPal.request;

    PayPal.request = async (endpoint) => {
      calls.push(endpoint);
      throw new Error(`PayPal was called at ${endpoint} for a $0.00 checkout`);
    };

    let sent;

    try {
      sent = await callHandler({
        omega,
        handler,
        functionName: 'payments-intent',
        user,
        data: checkoutSettings({ provider: 'paypal', productId: state.product.id, frequency: state.fullCoverFrequency, discount: AMOUNT_CODE }),
      });
    } finally {
      PayPal.request = realRequest;
    }

    assert.strictEqual(sent.code, 400, `A fully covered price is the buyer's own 400, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.match(String(sent.body), new RegExp(AMOUNT_CODE), 'The answer names the code they entered');
    assert.match(String(sent.body), new RegExp(`\\$${state.fullCoverPrice.toFixed(2)}`), `And the $${state.fullCoverPrice} price it covered`);
    assert.match(String(sent.body), /PayPal/, 'And the payment method that cannot take it');
    assert.ok(!/could not start your checkout/i.test(String(sent.body)), 'Never the neutral sentence a real provider fault gets');
    assert.strictEqual(calls.length, 0, `PayPal was never called, got ${JSON.stringify(calls)}`);
  });

  test('an-amount-discount-comes-off-the-first-charge', async () => {
    // Stripe coupons come in both shapes (percent_off, amount_off), so the math
    // the test provider runs handles both: pinned here on the pure function
    // across the edges the seeded codes do not reach.
    assert.strictEqual(discountCodes.applyToAmount(99.99, { valid: true, code: 'X', amount: 15, duration: 'once' }), 84.99, '$15 off $99.99 should be $84.99');
    assert.strictEqual(discountCodes.applyToAmount(99.99, { valid: true, code: 'X', percent: 15, duration: 'once' }), 84.99, '15% off $99.99 should be $84.99');
    assert.strictEqual(discountCodes.applyToAmount(9.99, { valid: true, code: 'X', amount: 50, duration: 'once' }), 0, 'A discount bigger than the charge should floor at $0, never go negative');
    assert.strictEqual(discountCodes.applyToAmount(9.99, null), 9.99, 'No discount should leave the charge alone');
    assert.strictEqual(discountCodes.applyToAmount(0, { valid: true, code: 'X', percent: 15 }), 0, 'A $0 charge stays $0');
  });
});
