/**
 * /payment/checkout: the crypto button shows only where crypto can be paid.
 *
 * Two conditions: the provider is on (`payment.providers.coinbase.enabled`),
 * and the product is one-time. A Coinbase Commerce hosted charge is a single
 * payment, so the backend's intent provider refuses a subscription outright.
 *
 * Each case runs the REAL state module, or the whole page, in a page of its own.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { clientConfig } = require('../../../dist/vendor/config/index.js');
const { bootCheckout, checkoutModules } = require('../../lib/checkout-boot.js');

// The playground's real pair: the one-time buy crypto can pay for, and the plan
// it can never carry.
const ONE_TIME = { id: 'launch-kit', name: 'Starter Library', type: 'one-time', unitAmount: { once: 4999 } };
const SUBSCRIPTION = { id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { monthly: 1000, annually: 10000 } };

// The capability table exactly as the build bakes it beside the providers
const CAPABILITIES = clientConfig({ payment: {} }).payment.capabilities;

/** The checkout state of one product against one `payment.providers` block. */
function selling(product, providers, capabilities = CAPABILITIES) {
  return { product, providers, capabilities, frequency: product.type === 'subscription' ? 'annually' : 'once' };
}

describe('checkout-crypto', () => {
  test('the crypto button shows when the coinbase provider is switched on', async () => {
    const { bindings } = await checkoutModules();
    const bound = await bindings(selling(ONE_TIME, { coinbase: { enabled: true } }));

    assert.strictEqual(bound.checkout.paymentMethods.crypto, true, 'an enabled provider offers the button');
  });

  test('an unconfigured brand never sees a crypto button', async () => {
    const { bindings } = await checkoutModules();

    // Three shapes of "not configured", because the config default materializes
    // the block into EVERY brand (`{ enabled: false }`): a block that exists is
    // not an ON, and only the literal `true` is.
    for (const providers of [{}, { coinbase: {} }, { coinbase: { enabled: false } }]) {
      const bound = await bindings(selling(ONE_TIME, providers));

      assert.strictEqual(bound.checkout.paymentMethods.crypto, false, `no button without an explicit enable: ${JSON.stringify(providers)}`);
    }
  });

  test('a subscription never offers crypto, however the provider is configured', async () => {
    // Coinbase Commerce has no recurring anything: the backend's intent provider
    // refuses a subscription, so the button must not be reachable there at all.
    const { bindings } = await checkoutModules();
    const bound = await bindings(selling(SUBSCRIPTION, { coinbase: { enabled: true } }));

    assert.strictEqual(bound.checkout.paymentMethods.crypto, false, 'a plan cannot be bought in crypto');
    assert.strictEqual(bound.checkout.product.isSubscription, true, 'and it really is the subscription branch');
  });

  test('the crypto button starts a coinbase intent', async () => {
    const { call } = await checkoutModules();
    const resolved = await call(({ state }) => ['crypto', 'paypal'].map(state.resolveProvider));

    // The sibling is untouched by the crypto entry
    assert.deepStrictEqual(resolved, ['coinbase', 'paypal'], 'the method maps to the provider the backend loads');
  });

  test('switching the provider on adds nothing to the other methods', async () => {
    const { bindings } = await checkoutModules();
    const { crypto, ...others } = (await bindings(selling(ONE_TIME, { coinbase: { enabled: true } }))).checkout.paymentMethods;

    assert.strictEqual(crypto, true);
    assert.deepStrictEqual(others, { card: false, paypal: false, applePay: false, googlePay: false }, 'a crypto-only brand offers crypto and nothing else');
  });

  test('which product types crypto sells is its capability row, never its name', async () => {
    const { bindings } = await checkoutModules();

    const sellsPlans = { ...CAPABILITIES, coinbase: { ...CAPABILITIES.coinbase, subscriptions: true } };
    const bound = await bindings(selling(SUBSCRIPTION, { coinbase: { enabled: true } }, sellsPlans));

    assert.strictEqual(bound.checkout.paymentMethods.crypto, true, 'a row that sells subscriptions offers the button on a plan');

    const noOneTime = { ...CAPABILITIES, coinbase: { ...CAPABILITIES.coinbase, oneTime: false } };
    const hidden = await bindings(selling(ONE_TIME, { coinbase: { enabled: true } }, noOneTime));

    assert.strictEqual(hidden.checkout.paymentMethods.crypto, false, 'and a row that sells no one-time purchase hides it');
  });

  test('a crypto-only brand can sell a plan only where the table says crypto sells plans', async (t) => {
    // The page's "no payment methods" check reads the same rows as the buttons
    const refused = await (await bootCheckout(t, { providers: { coinbase: { enabled: true } } })).look();

    assert.strictEqual(refused.paints.at(-1).checkout.error.show, true, 'no method can pay for a plan');
    assert.match(refused.error, /No payment methods/, 'and the buyer reads why');

    const sellsPlans = { ...CAPABILITIES, coinbase: { ...CAPABILITIES.coinbase, subscriptions: true } };
    const offered = await (await bootCheckout(t, { providers: { coinbase: { enabled: true } }, capabilities: sellsPlans })).look();

    assert.strictEqual(offered.error, null, 'a row that sells plans paints the checkout');
    assert.strictEqual(offered.paints[0].checkout.paymentMethods.crypto, true, 'with the crypto button on it');
  });
});
