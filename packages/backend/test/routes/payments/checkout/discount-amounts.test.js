/**
 * Test: the test intent provider applies a validated discount to the amounts:
 * Stripe does the math on its own checkout page, the test provider has none, so
 * the confirmation URL is where a discounted checkout must quote its price.
 *
 * Each case calls the handler DIRECTLY through the shared route harness as its
 * OWN seeded persona (`intent-discount-<case>`): every case buys a subscription,
 * so one account per case keeps the checkout guard from refusing the next.
 * Everything downstream is the real pipeline. The products are the brand's first
 * paid ones, at the prices written here.
 */
const { buildUser, callHandler } = require('../../../lib/_route-harness.js');
const discountCodes = require('../../../../dist/omega/libraries/payment/discount-codes.js');
const analytics = require('../../../../dist/omega/events/firestore/payments-webhooks/analytics.js');

const { withPayPalRequest, requestReturning } = require('../../../lib/_webhook-harness.js');

const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../../../dist/omega/routes/payments/intent/post.js'));
const { buildConfirmationUrl } = require('../../../../dist/omega/routes/payments/intent/confirmation-url.js');
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');

// What each code is worth, pinned against the discount-codes SSOT below so a
// repriced code fails here instead of silently changing what the test asserts.
// Stripe coupons come in two shapes and the seeded set now carries both: a
// percent_off code and an amount_off one.
const PERCENT_CODE = 'WELCOME15';
const ONE_TIME_CODE = 'FLASH20';
const AMOUNT_CODE = 'WELCOME10OFF';

// $9.99 a month, which the $10 code covers whole, and $99.99 a year, which shows
// what it takes off
const PLAN_PRICES = { monthly: 999, annually: 9999 };
const ONE_TIME_PRICES = { once: 1999 };

/**
 * This suite's purchaser for one case, from the seed roster.
 * Every case here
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

/** The run's instance, with `payment` laid on its payment config */
function withPayment(omega, payment) {
  return Object.create(omega, { config: { value: { ...omega.config, payment: { ...omega.config.payment, ...payment } } } });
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

function unitAmountFromUrl(url) {
  return new URL(url).searchParams.get('unitAmount');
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
    const { config, omega } = await emulator();
    const products = config.payment?.products || [];
    const paidProduct = products.find((p) => p.id !== 'basic' && p.type === 'subscription' && p.unitAmount);
    const oneTimeProduct = products.find((p) => p.type === 'one-time' && p.unitAmount?.once);

    if (!paidProduct) {
      return t.skip('No paid subscription product configured in this brand');
    }

    state.product = { ...paidProduct, unitAmount: PLAN_PRICES };
    state.oneTimeProduct = oneTimeProduct && { ...oneTimeProduct, unitAmount: ONE_TIME_PRICES };
    state.omega = withPayment(omega, {
      products: products.map((p) => [state.product, state.oneTimeProduct].find((priced) => priced?.id === p.id) || p),
    });

    // The codes this suite spends, straight from the SSOT
    assert.strictEqual(discountCodes.DISCOUNT_CODES[PERCENT_CODE].percent, 15, `${PERCENT_CODE} should be 15% off`);
    assert.strictEqual(discountCodes.DISCOUNT_CODES[ONE_TIME_CODE].percent, 20, `${ONE_TIME_CODE} should be 20% off`);
    assert.strictEqual(discountCodes.DISCOUNT_CODES[AMOUNT_CODE].unitAmount, 1000, `${AMOUNT_CODE} should be $10 off`);
    assert.strictEqual(discountCodes.DISCOUNT_CODES[AMOUNT_CODE].percent, undefined, `${AMOUNT_CODE} should be amount-based, not percent-based`);
  });

  test('a-percent-discount-lands-in-the-confirmation-url', async () => {
    const { accounts, firestore, omega } = await emulator();
    const { user } = await purchaser(accounts, firestore, omega, 'percent-url');

    const sent = await callHandler({
      omega: state.omega,
      handler,
      functionName: 'payments-intent',
      user,
      data: checkoutSettings({ productId: state.product.id, frequency: 'monthly', discount: PERCENT_CODE }),
    });

    assert.strictEqual(sent.code, 200, `Checkout should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(unitAmountFromUrl(sent.body.url), '849', 'The confirmation URL should quote the discounted first charge, not the full 999');
  });

  test('the-route-discounts-the-url-for-every-provider', async () => {
    // A real provider applies its coupon on its own page and never revisits
    // this URL, whose amount the client's tracking reads into GA4/pixel revenue:
    // the route's own builder with provider=stripe proves the discount is the
    // ROUTE's promise, not the test provider's.
    const product = { id: 'premium', name: 'Premium', type: 'subscription', trial: { days: 14 }, unitAmount: { monthly: 1999 } };
    const args = {
      product,
      productId: product.id,
      productType: 'subscription',
      frequency: 'monthly',
      provider: 'stripe',
      trial: false,
      orderId: '0000-0000-0000',
      currency: 'USD',
    };

    const half = buildConfirmationUrl('https://example.com', { ...args, discount: { valid: true, code: 'HALF', percent: 50, duration: 'once' } });
    assert.strictEqual(unitAmountFromUrl(half), '1000', 'Half of 19.99 is 10.00: half a cent goes up');

    const undiscounted = buildConfirmationUrl('https://example.com', { ...args, discount: null });
    assert.strictEqual(unitAmountFromUrl(undiscounted), '1999', 'An undiscounted checkout should be left at the list price');

    const trialing = buildConfirmationUrl('https://example.com', { ...args, trial: true, discount: discountCodes.validate(PERCENT_CODE) });
    assert.strictEqual(unitAmountFromUrl(trialing), '0', 'A trial charges nothing today, coupon or not');
  });

  test('a-percent-discount-lands-on-the-webhook-subscription', async (t) => {
    const { accounts, firestore, omega } = await emulator();
    const { user } = await purchaser(accounts, firestore, omega, 'percent-payload');

    const sent = await callHandler({
      omega: state.omega,
      handler,
      functionName: 'payments-intent',
      user,
      data: checkoutSettings({ productId: state.product.id, frequency: 'monthly', discount: PERCENT_CODE }),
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

    const sent = await callHandler({
      omega: state.omega,
      handler,
      functionName: 'payments-intent',
      user,
      data: checkoutSettings({ productId: state.product.id, frequency: 'monthly', discount: PERCENT_CODE, simulate: 'decline' }),
    });

    assert.strictEqual(sent.code, 200, `A declined checkout still starts, got ${sent.code}: ${JSON.stringify(sent.body)}`);

    const invoiceDoc = await waitForWebhook(t, firestore, `${eventIdFor(sent.body.id)}-invoice`);

    assert.strictEqual(invoiceDoc.raw?.data?.object?.amount_due, 849, 'The failed first invoice should bill the discounted 849, not the full 999');
  });

  test('a-one-time-purchase-is-discounted-in-the-url-and-the-session', async (t) => {
    const { accounts, firestore, omega } = await emulator();
    if (!state.oneTimeProduct) {
      return t.skip('No one-time product configured in this brand');
    }

    const { user } = await purchaser(accounts, firestore, omega, 'one-time');

    const sent = await callHandler({
      omega: state.omega,
      handler,
      functionName: 'payments-intent',
      user,
      // A cadence the caller had no business sending on a one-time product,
      // the shape a live checkout sends: the route decides a one-time buy
      // bills on `once`.
      data: checkoutSettings({ productId: state.oneTimeProduct.id, frequency: 'annually', discount: ONE_TIME_CODE }),
    });

    assert.strictEqual(sent.code, 200, `Checkout should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(unitAmountFromUrl(sent.body.url), '1599', 'The confirmation URL should quote 1599, not the full 1999');

    // What the caller asked for never reaches the record: the intent doc is
    // what the webhook and every reader after it read back
    const intentDoc = await firestore.get(`payments-intents/${sent.body.orderId}`);

    assert.strictEqual(intentDoc.frequency, 'once', `A one-time intent should record 'once', got '${intentDoc.frequency}'`);
    assert.strictEqual(new URL(sent.body.url).searchParams.get('frequency'), 'once', 'And the confirmation URL should say the same');
    assert.strictEqual(new URL(sent.body.url).searchParams.get('type'), 'one-time', 'The confirmation URL should name the product type outright');

    const webhookDoc = await waitForWebhook(t, firestore, eventIdFor(sent.body.id));
    const session = webhookDoc.raw?.data?.object;

    assert.strictEqual(session?.amount_total, 1599, 'The session should charge the same');
    assert.strictEqual(session?.total_details?.amount_discount, 400, 'The session should report what the coupon took off');
  });

  test('a-purchase-is-sent-back-in-the-currency-the-brand-sells-in', async (t) => {
    const { accounts, firestore, omega } = await emulator();
    if (!state.oneTimeProduct) {
      return t.skip('No one-time product configured in this brand');
    }

    // The same purchaser again: a one-time buy stands in no other one's way
    const { user } = await purchaser(accounts, firestore, omega, 'one-time');

    const sent = await callHandler({
      omega: withPayment(state.omega, { currency: 'EUR' }),
      handler,
      functionName: 'payments-intent',
      user,
      data: checkoutSettings({ productId: state.oneTimeProduct.id }),
    });

    assert.strictEqual(sent.code, 200, `Checkout should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(new URL(sent.body.url).searchParams.get('currency'), 'EUR');
  });

  test('no-discount-leaves-the-amounts-alone', async (t) => {
    const { accounts, firestore, omega } = await emulator();
    const { user } = await purchaser(accounts, firestore, omega, 'none');

    const sent = await callHandler({
      omega: state.omega,
      handler,
      functionName: 'payments-intent',
      user,
      data: checkoutSettings({ productId: state.product.id, frequency: 'monthly' }),
    });

    assert.strictEqual(sent.code, 200, `Checkout should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(unitAmountFromUrl(sent.body.url), '999', 'An undiscounted checkout should still quote the full price');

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
      omega: state.omega,
      handler,
      functionName: 'payments-intent',
      user,
      data: checkoutSettings({ productId: state.product.id, frequency: 'monthly', trial: true, discount: PERCENT_CODE }),
    });

    assert.strictEqual(sent.code, 200, `Checkout should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(unitAmountFromUrl(sent.body.url), '0', 'A trial charges nothing today: a coupon takes its cut off nothing');
  });

  test('an-amount-discount-lands-in-the-confirmation-url', async () => {
    const { accounts, firestore, omega } = await emulator();
    const { user } = await purchaser(accounts, firestore, omega, 'amount-url');

    const sent = await callHandler({
      omega: state.omega,
      handler,
      functionName: 'payments-intent',
      user,
      data: checkoutSettings({ productId: state.product.id, frequency: 'annually', discount: AMOUNT_CODE }),
    });

    assert.strictEqual(sent.code, 200, `Checkout should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(unitAmountFromUrl(sent.body.url), '8999', 'The confirmation URL should quote the discounted first charge, not the full 9999');
  });

  test('an-amount-discount-lands-on-the-webhook-subscription', async (t) => {
    const { accounts, firestore, omega } = await emulator();
    const { user } = await purchaser(accounts, firestore, omega, 'amount-payload');

    const sent = await callHandler({
      omega: state.omega,
      handler,
      functionName: 'payments-intent',
      user,
      data: checkoutSettings({ productId: state.product.id, frequency: 'annually', discount: AMOUNT_CODE }),
    });

    assert.strictEqual(sent.code, 200, `Checkout should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);

    const webhookDoc = await waitForWebhook(t, firestore, eventIdFor(sent.body.id));
    const coupon = webhookDoc.raw?.data?.object?.discount?.coupon;

    assert.ok(coupon, `The fired subscription should carry the discount, got ${JSON.stringify(webhookDoc.raw?.data?.object?.discount)}`);
    assert.strictEqual(coupon.amount_off, 1000, 'Stripe counts in the smallest unit too, so the number goes over as it is');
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
      omega: state.omega,
      handler,
      functionName: 'payments-intent',
      user,
      data: checkoutSettings({ productId: state.product.id, frequency: 'annually', trial: true, discount: AMOUNT_CODE }),
    });

    assert.strictEqual(sent.code, 200, `Checkout should succeed, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(unitAmountFromUrl(sent.body.url), '0', 'A trial charges nothing today: a flat coupon comes off nothing');
  });

  test('analytics-reports-the-amount-discount-and-a-full-price-renewal', async () => {
    // Revenue is reported off the same first-charge math the URL quotes. The
    // gate in front of it read `discount.percent > 0`, so an amount-based
    // code would have tracked the LIST price as revenue while the customer
    // paid less.
    const unified = {
      product: { id: 'premium', name: 'Premium' },
      status: 'active',
      trial: { claimed: false },
      payment: { frequency: 'annually', unitAmount: 9999, currency: 'USD', resourceId: 'sub_test_analytics_amount' },
    };
    const order = { discount: discountCodes.validate(AMOUNT_CODE) };

    const resolved = analytics.resolvePaymentEvent('subscription', 'new-subscription', 'customer.subscription.created', unified, order);
    assert.strictEqual(resolved.value, 89.99, 'Tracked revenue should be the discounted $89.99, not the list $99.99');

    // A renewal is deliberately full price: a 'once' coupon is spent
    const renewal = analytics.resolvePaymentEvent('subscription', null, 'invoice.payment_succeeded', unified, order);
    assert.strictEqual(renewal.value, 99.99, 'Renewals still track the full price');
  });

  test('analytics-reports-the-discounted-amount-as-revenue', async () => {
    // The first-charge math the URL quotes is what analytics reports as
    // revenue: the discounted branch is pinned here, so the confirmation page
    // and the server-side purchase event agree on what the customer paid.
    const unified = {
      product: { id: 'premium', name: 'Premium' },
      status: 'active',
      trial: { claimed: false },
      payment: { frequency: 'monthly', unitAmount: 999, currency: 'USD', resourceId: 'sub_test_analytics_discount' },
    };
    const order = { discount: discountCodes.validate(PERCENT_CODE) };

    const resolved = analytics.resolvePaymentEvent('subscription', 'new-subscription', 'customer.subscription.created', unified, order);

    assert.strictEqual(resolved.reason, 'first-purchase', 'A discounted first checkout is still a first purchase');
    assert.strictEqual(resolved.value, 8.49, 'Tracked revenue should be the discounted $8.49, not the list $9.99');

    // A renewal is deliberately full price: a 'once' coupon is spent
    const renewal = analytics.resolvePaymentEvent('subscription', null, 'invoice.payment_succeeded', unified, order);
    assert.strictEqual(renewal.value, 9.99, 'Renewals still track the full price');
  });

  test('validate-returns-the-amount-a-flat-code-is-worth', async () => {
    // Everything downstream reads a validate() RESULT, never the raw table:
    // a validated amount code that reported no amount would have quietly
    // charged full price everywhere.
    const result = discountCodes.validate(AMOUNT_CODE.toLowerCase());

    assert.strictEqual(result.valid, true, 'The seeded amount code should validate');
    assert.strictEqual(result.code, AMOUNT_CODE, 'It should normalize to the uppercase code');
    assert.strictEqual(result.unitAmount, 1000, 'It should report $10 off');
    assert.strictEqual(result.duration, 'once', 'It should apply to the first charge only');
    assert.strictEqual(result.percent, undefined, 'It should carry no percent');

    // A percent code is unchanged: it reports a percent and no amount
    const percent = discountCodes.validate(PERCENT_CODE);
    assert.strictEqual(percent.percent, 15, 'The percent code still reports its percent');
    assert.strictEqual(percent.unitAmount, undefined, 'The percent code carries no amount');
  });

  test('a-code-that-covers-the-whole-price-answers-400-and-never-calls-paypal', async () => {
    const { accounts, firestore, omega } = await emulator();

    // The wire half: `chargeableAmount()` (libraries/payment/discount-codes.js)
    // throws its refusal coded 400, and this route repeats it to the buyer
    // instead of its neutral 500 sentence. The checkout is real; only PayPal's
    // HTTP door is watched, and it must never open.
    const { user } = await purchaser(accounts, firestore, omega, 'zero-total');
    const calls = [];

    const sent = await withPayPalRequest(requestReturning({}, calls), () => callHandler({
      omega: state.omega,
      handler,
      functionName: 'payments-intent',
      user,
      data: checkoutSettings({ provider: 'paypal', productId: state.product.id, frequency: 'monthly', discount: AMOUNT_CODE }),
    }));

    assert.strictEqual(sent.code, 400, `A fully covered price is the buyer's own 400, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.match(String(sent.body), new RegExp(AMOUNT_CODE), 'The answer names the code they entered');
    assert.match(String(sent.body), /\$9\.99/, 'And the $9.99 price it covered');
    assert.match(String(sent.body), /PayPal/, 'And the payment method that cannot take it');
    assert.ok(!/could not start your checkout/i.test(String(sent.body)), 'Never the neutral sentence a real provider fault gets');
    assert.strictEqual(calls.length, 0, `PayPal was never called, got ${JSON.stringify(calls)}`);
  });
});
