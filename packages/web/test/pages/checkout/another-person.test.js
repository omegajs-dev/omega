/**
 * An open checkout whose person changes. Its price, its trial and its cart are one person's, so it
 * loads again at another one, before anything is paid. A change of the same person's account, or
 * their sign-out, loads nothing again.
 *
 * A case walks the built page as a person does, over the real client and the real Firebase SDK
 * (test/lib/auth-site.js), whose pages run their own scripts at each load. The payment routes are the case's.
 */
const assert = require('node:assert/strict');
const { describe, test, happensWithin, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { User, savedAccount } = require('../../../dist/vendor/account/index.js');
const { settledDoc } = require('../../../dist/vendor/devkit/test/settled-doc.js');
const { signedIn } = require('../../lib/auth-site.js');
const { claimsOf } = require('../../lib/google-auth.js');
const {
  SUBSCRIPTION, ELIGIBILITY, INTENT, DISCOUNT, PROVIDER_CHECKOUT, CART_ROUTES, WALLET_ROUTES,
} = require('../../lib/checkout-boot.js');

const wait = { timeout: SPAWN_TIMEOUT };
// A short look for something that must not come
const briefly = { timeout: 750, interval: 1 };

const BOB = 'bob@brand.test';

// $10 a month, a trial on offer.
const CHECKOUT = '/payment/checkout?product=premium&frequency=monthly';
const PAY = '#checkout-form button[data-payment-method="card"]';

describe('checkout-another-person', () => {
  /**
   * Ada's checkout, priced and ready. The trial is open to Bob alone.
   * @param {object} t - The case.
   * @param {object} [options] - `routes` over the suite's, `account`, the record each person has, and `brand`, more of the brand's config.
   * @returns {Promise<object>} The site, with `asked`, each question the browser put to her, `costs(amount)`, which
   *   waits until that is due today, `loads()`, how often the page was asked for, and `pays()`, her press on "Pay".
   */
  async function adasCheckout(t, { routes = {}, account, brand } = {}) {
    const site = await signedIn(t, {
      brand: { payment: { providers: { stripe: { publishableKey: 'pk_test_123' } }, products: [SUBSCRIPTION] }, ...brand },
      account,
      routes: {
        ...CART_ROUTES,
        ...WALLET_ROUTES,
        [ELIGIBILITY]: ({ headers }) => ({ json: { eligible: claimsOf(headers.authorization).email === BOB } }),
        [DISCOUNT]: { json: { valid: true, code: 'SAVE20', percent: 20 } },
        ...routes,
      },
    });
    const { tab, requests } = site;
    const asked = [];
    tab.page.on('dialog', (dialog) => {
      asked.push(dialog.type());
      dialog.accept();
    });
    // Wide enough for the discount field to stand open
    await tab.page.setViewport({ width: 1280, height: 900 });
    await tab.open(CHECKOUT);

    const total = () => tab.page.$eval('.omega-receipt__total', ($total) => $total.textContent);
    const costs = (amount) => t.waitFor(async () => assert.strictEqual(await total(), amount), wait);
    await costs('$10.00');
    await tab.page.waitForSelector('#checkout-form[data-form-state="ready"]', wait);

    return {
      ...site,
      asked,
      costs,
      loads: () => requests('GET /payment/checkout').length,
      // The page holds the buttons twice, one stack for a phone
      pays: () => tab.page.evaluate((buttons) => { [...document.querySelectorAll(buttons)].find(($button) => $button.checkVisibility()).click(); }, PAY),
    };
  }

  test('the page loads once more at the same address when somebody else signs in, asks no question, and prices the order for them', async (t) => {
    const { tab, asked, costs, loads } = await adasCheckout(t);
    await tab.page.type('#discount-code', 'save20');
    await tab.press('#apply-discount');
    await costs('$8.00');

    await tab.signInOver(BOB);

    await costs('$0.00');
    await tab.lands(CHECKOUT);
    assert.strictEqual(loads(), 2);
    assert.strictEqual(await tab.who(), BOB);
    assert.strictEqual(await tab.page.$eval('#discount-code', ($code) => $code.value), '');
    assert.deepStrictEqual(asked, []);
  });

  test('somebody whose account the browser has saved signs in over her: the page loads again once his record has been read, and not before', async (t) => {
    const { tab, costs, loads } = await adasCheckout(t);
    // Another tab of this browser had him signed in
    await tab.page.evaluate((saved) => { window.__omega.storage.set('auth', saved); }, savedAccount(new User(settledDoc(), { uid: BOB, email: BOB })));

    const arrive = await tab.signInOver(BOB, { isHeld: true });
    // The premise: whoever draws has his saved account
    await tab.page.waitForFunction((email) => {
      const { user, saved } = window.__omega.bindings.getContext().auth;
      return saved === true && user.email === email;
    }, wait, BOB);
    assert.strictEqual(await happensWithin(t, () => assert.ok(loads() > 1), briefly), false);

    arrive();
    await costs('$0.00');
    assert.strictEqual(loads(), 2);
    assert.strictEqual(await tab.who(), BOB);
  });

  test('the page loads again while a payment is on its way, and its answer sends nobody to the provider', async (t) => {
    const { promise: arrived, resolve: arrive } = Promise.withResolvers();
    t.after(arrive);
    const { tab, requests, costs, loads, pays } = await adasCheckout(t, {
      routes: {
        [INTENT]: async () => { await arrived; return { json: { url: PROVIDER_CHECKOUT } }; },
        [`GET ${PROVIDER_CHECKOUT}`]: { abort: true },
      },
    });
    await pays();
    await t.waitFor(() => assert.strictEqual(requests(INTENT).length, 1), wait);

    await tab.signInOver(BOB);
    await costs('$0.00');
    arrive();

    assert.strictEqual(await happensWithin(t, () => assert.notStrictEqual(requests(`GET ${PROVIDER_CHECKOUT}`).length, 0), briefly), false);
    assert.strictEqual(loads(), 2);
    await tab.lands(CHECKOUT);
  });

  // Google's reCAPTCHA is a cloud: its script is the case's, and its token comes at `window.passes()`
  test('somebody else who is there before Google has answered for her press pays nothing: no payment is asked for as him, and the form says why', async (t) => {
    const { tab, requests, pays } = await adasCheckout(t, {
      brand: { captcha: { providers: { recaptcha: { siteKey: 'site-key' } } } },
      routes: {
        'GET https://www.google.com/recaptcha/api.js': {
          body: 'window.grecaptcha = { ready: (run) => run(), execute: () => new Promise((resolve) => { window.passes = () => resolve("a-token"); }) };',
        },
        [INTENT]: { json: { url: PROVIDER_CHECKOUT } },
        [`GET ${PROVIDER_CHECKOUT}`]: { abort: true },
      },
    });
    await pays();
    await tab.page.waitForFunction(() => window.passes, wait);
    // The page loads again for him, which would hide what the press does: the case holds it where it is
    await tab.page.evaluate(() => { navigation.addEventListener('navigate', (event) => event.preventDefault()); });
    await tab.signInOver(BOB);

    await tab.page.evaluate(() => { window.passes(); });

    await t.waitFor(async () => {
      assert.deepStrictEqual(requests(INTENT).map(({ headers }) => claimsOf(headers.authorization).email), []);
      assert.ok((await tab.messages()).some((message) => message.includes('nothing was sent')), 'the press is answered');
    }, wait);
  });

  test('a new plan of the same person loads nothing again', async (t) => {
    let plan = 'basic';
    const { tab, loads } = await adasCheckout(t, { account: () => ({ subscription: { product: { id: plan }, status: 'active' } }) });

    plan = 'premium';
    assert.strictEqual(await tab.accountChanged(), 'premium');

    assert.strictEqual(await happensWithin(t, () => assert.ok(loads() > 1), briefly), false);
    await tab.lands(CHECKOUT);
  });

  test('a person who signs out is led to sign in, and the page loads no second time', async (t) => {
    const { tab, loads } = await adasCheckout(t);

    await tab.page.evaluate(() => { window.__omega.auth.signOut(); });

    await t.waitFor(() => assert.strictEqual(new URL(tab.page.url()).pathname, '/signup'), wait);
    assert.strictEqual(loads(), 1);
  });
});
