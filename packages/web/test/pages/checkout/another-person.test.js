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
   * @param {object} [options] - `routes` over the suite's, and `account`, the record each person has.
   * @returns {Promise<object>} The site, with `asked`, each question the browser put to her, `costs(amount)`, which
   *   waits until that is due today, `loads()`, how often the page was asked for, and `bobSignsIn()`, over her.
   */
  async function adasCheckout(t, { routes = {}, account } = {}) {
    const site = await signedIn(t, {
      brand: { payment: { providers: { stripe: { publishableKey: 'pk_test_123' } }, products: [SUBSCRIPTION] } },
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
      bobSignsIn: () => tab.page.evaluate((email) => { window.__omega.auth.signInWithEmailAndPassword(email, 'a-password'); }, BOB),
    };
  }

  test('the page loads once more at the same address when somebody else signs in, asks no question, and prices the order for them', async (t) => {
    const { tab, asked, costs, loads, bobSignsIn } = await adasCheckout(t);
    await tab.page.type('#discount-code', 'save20');
    await tab.press('#apply-discount');
    await costs('$8.00');

    await bobSignsIn();

    await costs('$0.00');
    await tab.lands(CHECKOUT);
    assert.strictEqual(loads(), 2);
    assert.strictEqual(await tab.who(), BOB);
    assert.strictEqual(await tab.page.$eval('#discount-code', ($code) => $code.value), '');
    assert.deepStrictEqual(asked, []);
  });

  test('somebody whose account the browser has saved signs in over her: the page loads again once his record has been read, and not before', async (t) => {
    const { promise, resolve: arrive } = Promise.withResolvers();
    t.after(arrive);
    const { tab, costs, loads, bobSignsIn } = await adasCheckout(t, {
      routes: { 'GET /case/account': async ({ query }) => { if (query.uid === BOB) await promise; return { json: {} }; } },
    });
    // Another tab of this browser had him signed in
    await tab.page.evaluate((saved) => { window.__omega.storage.set('auth', saved); }, savedAccount(new User(settledDoc(), { uid: BOB, email: BOB })));

    await bobSignsIn();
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
    const { tab, requests, costs, loads, bobSignsIn } = await adasCheckout(t, {
      routes: {
        [INTENT]: async () => { await arrived; return { json: { url: PROVIDER_CHECKOUT } }; },
        [`GET ${PROVIDER_CHECKOUT}`]: { abort: true },
      },
    });
    // The page holds the buttons twice, one stack for a phone
    await tab.page.evaluate((buttons) => { [...document.querySelectorAll(buttons)].find(($button) => $button.checkVisibility()).click(); }, PAY);
    await t.waitFor(() => assert.strictEqual(requests(INTENT).length, 1), wait);

    await bobSignsIn();
    await costs('$0.00');
    arrive();

    assert.strictEqual(await happensWithin(t, () => assert.notStrictEqual(requests(`GET ${PROVIDER_CHECKOUT}`).length, 0), briefly), false);
    assert.strictEqual(loads(), 2);
    await tab.lands(CHECKOUT);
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
