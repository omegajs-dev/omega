/**
 * The PRICING page's plan buttons for a signed-in subscriber
 * (`core/js/pages/pricing/index.js`): where a click actually goes.
 *
 * A switch is a proration on a card already on file, never a second checkout, so
 * the button carries the account page's billing URL with the plan and cadence. The
 * billing section opens its change-plan modal on arrival, pinned in
 * pages/account/billing/plan-switcher.test.js.
 *
 * The REAL module runs over the built pricing page, its visitor signed in through
 * the real SDK, and followed on the open page. Every landing is a dead address, so it stays.
 */
const assert = require('node:assert/strict');
const { describe, test, before, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const path = require('node:path');
const cheerio = require('cheerio');
const { brandPage }= require('../../lib/brand-page.js');
const { User, savedAccount } = require('../../../dist/vendor/account/index.js');
const { buildWith, miniData } = require('../../lib/build.js');
const { builtBody } = require('../../lib/built-body.js');
const { CORE_DIR } = require('../../lib/web-target.js');
const { googleAuth, CLOUD } = require('../../lib/google-auth.js');
const { keptSession } = require('../../lib/kept-session.js');

const PAGE_LIB = path.join(__dirname, '..', '..', 'lib', 'page');
const MODULES = {
  pricing: path.join(CORE_DIR, 'js', 'pages', 'pricing', 'index.js'),
  visit: path.join(PAGE_LIB, 'auth.js'),
  pixels: path.join(PAGE_LIB, 'pixels.js'),
};

const WAKEUP = 'GET /omega/health';
const LANDINGS = ['/dashboard/account', '/payment/checkout'];

const HOUR_FROM_NOW = Math.floor(Date.now() / 1000) + 3600;

const PRODUCTS = [
  { id: 'basic', name: 'Basic', type: 'subscription' },
  { id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { monthly: 19900, annually: 199000 } },
  { id: 'weekly', name: 'Weekly', type: 'subscription', unitAmount: { weekly: 300 } },
  { id: 'pro', name: 'Pro', type: 'subscription', unitAmount: { monthly: 2550, annually: 25500 } },
  { id: 'credits', name: 'Credits', type: 'one-time', unitAmount: { once: 500 } },
];

/** An account on the premium plan, live. */
const SUBSCRIBER = {
  subscription: {
    product: { id: 'premium', name: 'Premium' },
    status: 'active',
    payment: { frequency: 'monthly', unitAmount: 19900, currency: 'USD', provider: 'stripe' },
    expires: { timestampUNIX: HOUR_FROM_NOW },
  },
};

/** An account on the pro plan, live. */
const ON_PRO = { subscription: { ...SUBSCRIBER.subscription, product: { id: 'pro', name: 'Pro' } } };

/** An account that never subscribed. */
const VISITOR = { subscription: { product: { id: 'basic', name: 'Basic' }, status: 'active' } };

/** A live subscription with a cancellation already scheduled. */
const CANCELLING = {
  subscription: {
    ...SUBSCRIBER.subscription,
    cancellation: { pending: true, date: { timestampUNIX: HOUR_FROM_NOW } },
  },
};

// Built once, for every case's page.
let pricingBody;

/**
 * The REAL pricing page over one signed-in account, showing monthly prices.
 *
 * @param {object} t - the case's context
 * @param {object|null} account - the account's stored document, null for nobody signed in
 * @param {object} [options] - `isSaved`: the browser knows the person and has saved this account, and the answer
 *   about their record never comes; `currency`: what the brand sells in; `html`: the page, where the case has one of its own
 * @returns {Promise<object>} `button(id)`, `buttons()`, `navigate(id)` and `cadence(frequency)` over it, and what
 *   happens to its person while it is open: `signsIn(account, email)`, `changes(account)` and `signsOut()`
 */
async function loadPricingPage(t, account, { isSaved = false, currency = 'USD', html = pricingBody } = {}) {
  const person = { uid: 'u1', email: 'a@brand.test' };
  const browser = keptSession(person);
  const { call, requests } = await brandPage({
    modules: MODULES,
    url: 'https://brand.test/pricing',
    html,
    routes: {
      ...googleAuth(),
      ...(isSaved ? browser.routes : {}),
      [WAKEUP]: { body: '' },
      ...Object.fromEntries(LANDINGS.map((landing) => [landing, { abort: true }])),
      // The avatar a signed-in visitor wears in the nav
      'https://ui-avatars.com/api/': { abort: true },
    },
  });
  if (isSaved) {
    await browser.keep(call);
    browser.settle();
    await call(({ omega }, saved) => { omega.storage.set('auth', saved); }, savedAccount(new User(account, person)));
  }
  await call(async ({ visit, pricing, pixels, omega }, config, visitor) => {
    await visit.boot(config, visitor);
    omega.storage.set('trackingConsent', { analytics: true, marketing: true, region: 'opt-out', version: 1 });
    await pricing.default();
    document.getElementById('monthly').click();
    // Last, so they count the case's own clicks alone
    pixels.install();
  }, { ...PAGE_CONFIG, environment: 'production', cloud: CLOUD, payment: { currency, products: PRODUCTS } }, isSaved ? { unread: true } : { account });

  return {
    requests,
    /** One plan's button, as it reads. */
    button: (planId) => call((modules, id) => {
      const $button = document.querySelector(`button[data-plan-id="${id}"]`);
      return { label: $button.textContent.trim(), disabled: $button.disabled, action: $button.dataset.planAction ?? null };
    }, planId),
    /** Every plan's button, its words and its look, by plan. */
    buttons: () => call(() => Object.fromEntries([...document.querySelectorAll('button[data-plan-id]')].map(($button) => [
      $button.dataset.planId,
      { label: $button.textContent.trim(), disabled: $button.disabled, action: $button.dataset.planAction ?? null, look: [...$button.classList].sort().join(' ') },
    ]))),
    signsIn: (document, email = null) => call(({ visit }, on, stored) => visit.signIn(on, stored), email, document),
    changes: (document) => call(({ visit }, stored) => visit.change(stored), document),
    signsOut: () => call(({ visit }) => visit.signOut()),
    /** Move the page's billing toggle, exactly as a click on it does. */
    cadence: (frequency) => call(({ pixels }, id) => {
      document.getElementById(id).click();
      pixels.told.length = 0;
    }, frequency),
    /** Click one plan's button, once a page; hands back where the browser was sent and what each network counted. */
    async navigate(planId) {
      const counted = await call(({ pixels }, id) => {
        document.querySelector(`button[data-plan-id="${id}"]`).click();
        return pixels.told;
      }, planId);

      const sent = () => LANDINGS.flatMap((landing) => requests(landing));
      await t.waitFor(() => assert.strictEqual(sent().length, 1, 'the click set off once'), { timeout: SPAWN_TIMEOUT });
      return { url: sent()[0].url, counted };
    },
  };
}

describe('pricing-switch-cta', () => {
  before(async () => {
    const pages = await buildWith({ ...miniData, payment: { currency: 'USD', products: PRODUCTS } }, { activeTheme: 'classy' }, 'pricing-switch-cta');
    pricingBody = builtBody(pages.get('/pricing'));
  });

  test('pricing CTA: a subscriber\'s switch button goes to the billing tab, naming the plan and cadence', async (t) => {
    const page = await loadPricingPage(t, SUBSCRIBER);

    assert.strictEqual((await page.button('pro')).label, 'Switch to This Plan', 'the other plan reads as a switch');

    // A switch that fell through to the add-to-cart pair on its way out would
    // give each network a cart event for a move that never reaches a checkout:
    // a conversion that cannot convert.
    const monthly = await page.navigate('pro');
    assert.strictEqual(monthly.url, 'https://brand.test/dashboard/account?product=pro&frequency=monthly#billing', 'the click lands on the billing tab with the plan it meant, not in checkout, which would sell a second subscription');
    assert.deepStrictEqual(monthly.counted, [], 'and emits no cart event at all');

    // The plan in force is still the locked "Current Plan".
    assert.deepStrictEqual(await page.button('premium'), { label: 'Current Plan', disabled: true, action: null }, 'the plan you are on names itself, and is not a button at all');
  });

  test('pricing CTA: the toggle\'s cadence rides along with a switch', async (t) => {
    const page = await loadPricingPage(t, SUBSCRIBER);

    await page.cadence('annually');

    assert.strictEqual((await page.navigate('pro')).url, 'https://brand.test/dashboard/account?product=pro&frequency=annually#billing', 'whatever the pricing toggle is showing is the cadence the modal opens on');
  });

  test('pricing CTA: a one-time product still checks out, added to the cart everywhere as `once`', async (t) => {
    const page = await loadPricingPage(t, SUBSCRIBER);

    assert.deepStrictEqual(await page.button('credits'), { label: 'Buy now', disabled: false, action: null }, 'a one-time product is a purchase, not a switch');

    const { url, counted } = await page.navigate('credits');
    assert.strictEqual(url, 'https://brand.test/payment/checkout?product=credits', 'so it goes to checkout, with no cadence to carry');
    assert.deepStrictEqual(counted.map(([provider, , event]) => `${provider}:${event}`), ['gtag:add_to_cart', 'fbq:AddToCart', 'ttq:AddToCart'], 'a genuine checkout reports itself to all three');

    // An `item_variant` taken from the billing toggle for EVERY product would
    // call a one-time buy monthly in the funnel's first event while
    // begin_checkout, add_payment_info and purchase all say `once`: the same
    // product counted two different ways across one funnel.
    const [item] = counted[0][3].items;
    assert.strictEqual(item.item_category, 'one-time', 'categorized by what it is');
    assert.strictEqual(item.item_variant, 'once', 'and it names no cadence it will never be billed on');
  });

  test('pricing CTA: a brand in euros has a product added to the cart in euros', async (t) => {
    const page = await loadPricingPage(t, VISITOR, { currency: 'EUR' });
    const { counted } = await page.navigate('credits');

    assert.deepStrictEqual(counted.map(([, , , params]) => params.currency), ['EUR', 'EUR', 'EUR']);
  });

  /** The page of a brand that wrote one plan's card its own way: `change` is handed the card and its button. */
  function withOwnCard(planId, change) {
    const $ = cheerio.load(pricingBody, null, false);
    const $button = $(`button[data-plan-id="${planId}"]`);
    change($button.closest('.card'), $button);
    return $.html();
  }

  const aWordForItsAmount = ($card) => $card.find('.amount').attr({ 'data-monthly': 'Custom', 'data-annually': 'Custom' }).text('Custom');

  // The button, the toggle's side, what the config prices it at there, and where the press leads
  for (const [what, planId, side, price, query, pageOf] of [
    ['a one-time product', 'credits', 'monthly', 5, 'product=credits'],
    ['a plan on its yearly side', 'premium', 'annually', 1990, 'product=premium&frequency=annually'],
    ['a plan whose card says a word for its amount', 'pro', 'monthly', 25.5, 'product=pro&frequency=monthly', () => withOwnCard('pro', aWordForItsAmount)],
  ]) {
    test(`pricing CTA: ${what} is added to the cart at the price the config names, and the visitor reaches the checkout`, async (t) => {
      const page = await loadPricingPage(t, VISITOR, { html: pageOf?.() });
      await page.cadence(side);
      const { url, counted } = await page.navigate(planId);

      assert.strictEqual(url, `https://brand.test/payment/checkout?${query}`);
      assert.deepStrictEqual([counted[0][3].value, counted[0][3].items[0].price], [price, price]);
    });
  }

  test('pricing CTA: a card whose product the config does not sell still leads to the checkout, added to the cart at 0', async (t) => {
    const page = await loadPricingPage(t, VISITOR, { html: withOwnCard('credits', ($card, $button) => $button.attr('data-plan-id', 'retired')) });
    const { url, counted } = await page.navigate('retired');

    assert.deepStrictEqual([url, counted[0][3].value], ['https://brand.test/payment/checkout?product=retired', 0]);
  });

  test('pricing CTA: a visitor with no subscription checks out, and the page warmed the backend for it', async (t) => {
    const page = await loadPricingPage(t, VISITOR);

    // Every plan button on this page leads to checkout, whose first call is a
    // backend POST, so the wakeup goes out on load rather than at the click.
    await t.waitFor(() => assert.deepStrictEqual(page.requests(WAKEUP).map(({ query }) => query), [{ wakeup: 'true' }], 'one wakeup, at the one route every wakeup names'), { timeout: SPAWN_TIMEOUT });

    assert.strictEqual((await page.button('pro')).label, 'Get started', 'nobody without a live subscription is switching anything');

    const { url, counted } = await page.navigate('pro');
    assert.strictEqual(url, 'https://brand.test/payment/checkout?product=pro&frequency=monthly', 'the checkout path carries the cadence');
    assert.strictEqual(counted[0][3].items[0].item_variant, 'monthly', 'and so does the cart event');
  });

  test('pricing CTA: a weekly-only plan checks out weekly on either side of the toggle', async (t) => {
    for (const side of ['monthly', 'annually']) {
      const page = await loadPricingPage(t, VISITOR);
      await page.cadence(side);

      assert.strictEqual((await page.navigate('weekly')).url, 'https://brand.test/payment/checkout?product=weekly&frequency=weekly', `${side} side: the cadence the card shows, never one the plan does not sell`);
    }
  });

  test('pricing CTA: a cancelling subscriber is offered no switch it cannot make', async (t) => {
    // While a cancellation is scheduled the backend refuses a plan change and
    // the billing page hides its Change button, so "Switch to This Plan" would be
    // a promise ending in a modal that (correctly) refuses to open. The buttons
    // keep the CTA they were authored with.
    const page = await loadPricingPage(t, CANCELLING);

    assert.deepStrictEqual(await page.button('pro'), { label: 'Get started', disabled: false, action: null }, 'no switch is advertised in the one state that cannot switch, and nothing re-routes the click to a modal that will not open');
    assert.deepStrictEqual(await page.button('premium'), { label: 'Current Plan', disabled: true, action: null }, 'the plan they are on still names itself, and is still not a button');
  });

  // ---- A page that stays open ------------------------------------------------

  const CURRENT = { label: 'Current Plan', disabled: true, action: null };
  const SWITCHES = { label: 'Switch to This Plan', disabled: false, action: 'switch' };

  test('pricing CTA: a subscriber the browser knows sees the plan they are on before the server has answered', async (t) => {
    const page = await loadPricingPage(t, SUBSCRIBER, { isSaved: true });

    await t.waitFor(async () => assert.deepStrictEqual(await page.button('premium'), CURRENT), { timeout: SPAWN_TIMEOUT });
  });

  test('pricing CTA: a visitor who signs in on the open page sees the plan they are on, and a switch on the other', async (t) => {
    const page = await loadPricingPage(t, null);

    await page.signsIn(SUBSCRIBER);

    assert.deepStrictEqual([await page.button('premium'), await page.button('pro')], [CURRENT, SWITCHES]);
  });

  test('pricing CTA: a new plan moves the marks with it', async (t) => {
    const page = await loadPricingPage(t, SUBSCRIBER);

    await page.changes(ON_PRO);

    assert.deepStrictEqual([await page.button('pro'), await page.button('premium')], [CURRENT, SWITCHES]);
    assert.strictEqual((await page.navigate('premium')).url, 'https://brand.test/dashboard/account?product=premium&frequency=monthly#billing');
  });

  for (const [who, leaves] of [
    ['a subscriber who signs out', (page) => page.signsOut()],
    ['somebody with no plan who signs in over a subscriber', (page) => page.signsIn(VISITOR, 'bob@brand.test')],
  ]) {
    test(`pricing CTA: ${who} leaves every button as a visitor finds it, and a press leads to checkout`, async (t) => {
      const built = await (await loadPricingPage(t, null)).buttons();
      const page = await loadPricingPage(t, SUBSCRIBER);
      assert.notDeepStrictEqual(await page.buttons(), built, 'the premise: the marks were there');

      await leaves(page);

      assert.deepStrictEqual(await page.buttons(), built);
      assert.strictEqual((await page.navigate('pro')).url, 'https://brand.test/payment/checkout?product=pro&frequency=monthly');
    });
  }
});
