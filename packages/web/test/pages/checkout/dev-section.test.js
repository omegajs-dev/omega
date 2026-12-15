/**
 * The checkout's dev palette section (`core/js/pages/payment/checkout/modules/
 * dev-section.js`): a page-scoped section the palette renders under its own
 * "Checkout" heading in the panel's extras, never a built-in.
 *
 * Its controls are the params the page reads at init: `product`, `frequency` and
 * `_dev_trialEligible` (index.js), `_dev_recaptcha` (libs/recaptcha.js),
 * `_dev_cardProvider` (modules/state.js) and `_dev_decline`. All six come from
 * window.location.search, so "apply" navigates with them set, driven for real here:
 * each case builds the REAL section in a page of its own and clicks it.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { brandPage } = require('../../lib/brand-page.js');
const { CORE_DIR } = require('../../lib/web-target.js');

const SECTION_ENTRY = path.join(CORE_DIR, 'js', 'pages', 'payment', 'checkout', 'modules', 'dev-section.js');
const CHECKOUT = '/payment/checkout';

const PRODUCTS = [
  { id: 'premium', name: 'Premium', type: 'subscription' },
  { id: 'lifetime', name: 'Lifetime', type: 'one-time' },
];

const DECLINE = '#omega-devbar-decline';
const control = (param) => `[data-dev-param="${param}"]`;

/**
 * Put the REAL section on the checkout page at this address.
 * @param {object} t - the case
 * @param {string} [search] - the query the page was opened with
 * @returns {Promise<object>} what `casePage` hands back, with `value(param)` (what a control holds) and
 *   `apply()` (press the button: the params the page was sent to)
 */
async function build(t, search = '?product=premium') {
  // The page itself, then nowhere: where it is sent next is only recorded
  const answers = [{ body: '<!doctype html>' }];
  const section = await brandPage({
    url: `https://brand.test${CHECKOUT}${search}`,
    routes: { [`GET ${CHECKOUT}`]: () => answers.shift() ?? { abort: true } },
    modules: { dev: SECTION_ENTRY },
    config: { ...PAGE_CONFIG, payment: { products: PRODUCTS } },
  });
  const { call, page, requests } = section;
  await call(({ dev }) => { document.body.append(dev.checkoutDevSection.buildNode(document)); });

  return {
    ...section,
    value: (param) => call((loaded, selector) => document.querySelector(selector).value, control(param)),
    apply: async () => {
      await page.click('button');
      await t.waitFor(() => assert.strictEqual(requests(`GET ${CHECKOUT}`).length, 2, 'applying navigates once'), { timeout: SPAWN_TIMEOUT });
      return requests(`GET ${CHECKOUT}`)[1].query;
    },
  };
}

describe('checkout-dev-section', () => {
  test('the checkout section is scoped to the checkout page', async (t) => {
    const { call } = await build(t);

    const seen = await call(({ dev: { checkoutDevSection } }) => {
      const here = checkoutDevSection.appliesTo();
      history.pushState({}, '', '/pricing');
      return { title: checkoutDevSection.title, here, elsewhere: checkoutDevSection.appliesTo() };
    });

    assert.strictEqual(seen.title, 'Checkout', 'it supplies the heading the palette renders it under');
    assert.strictEqual(seen.here, true, 'on the checkout page it applies');
    assert.strictEqual(seen.elsewhere, false, 'anywhere else it does not');
  });

  test('the section carries every control the gear dropdown offered', async (t) => {
    const { call } = await build(t);
    const offered = await call(() => Object.fromEntries([...document.querySelectorAll('[data-dev-param]')]
      .map(($select) => [$select.dataset.devParam, [...$select.options].map(($option) => $option.value)])));

    for (const param of ['product', 'frequency', '_dev_trialEligible', '_dev_cardProvider', '_dev_recaptcha']) {
      assert.ok(offered[param], `the ported control for "${param}" is present`);
    }

    // The product list is the brand's own, not a hardcoded one.
    assert.deepStrictEqual(offered.product, ['premium', 'lifetime'], 'products come from the payment config');

    // The provider override is the reason this section exists as more than the
    // decline toggle: state.js resolves a card payment through exactly this.
    assert.deepStrictEqual(offered._dev_cardProvider, ['', 'test', 'stripe', 'chargebee'], 'auto plus every provider state.js can force');
  });

  test('the provider override applies by navigating with the param set', async (t) => {
    const { page, apply } = await build(t);

    await page.select(control('_dev_cardProvider'), 'chargebee');
    const applied = await apply();

    assert.strictEqual(applied._dev_cardProvider, 'chargebee', 'the override rides the URL: that is the only place modules/state.js reads it');
    assert.strictEqual(applied.product, 'premium', 'and the product the page is on is carried over');
  });

  test('the controls open showing what the page actually used', async (t) => {
    const { value } = await build(t, '?product=lifetime&frequency=monthly&_dev_cardProvider=stripe');

    assert.strictEqual(await value('product'), 'lifetime', 'the product from the URL');
    assert.strictEqual(await value('frequency'), 'monthly', 'the frequency from the URL');
    assert.strictEqual(await value('_dev_cardProvider'), 'stripe', 'the forced provider from the URL');
    assert.strictEqual(await value('_dev_trialEligible'), '', 'an unset param shows its default option');
  });

  test('the decline toggle rides with the section, and applies as `_dev_decline`', async (t) => {
    const { page, apply } = await build(t);
    assert.strictEqual(await page.$eval(DECLINE, ($toggle) => $toggle.checked), false, 'nothing is armed until you ask for it');

    await page.click(DECLINE);
    const applied = await apply();

    assert.strictEqual(applied._dev_decline, 'true', 'the arm rides the URL, like every other checkout control');
    assert.strictEqual(applied.product, 'premium', 'and the rest of the panel applies alongside it');
  });

  test('the toggle opens showing the arm the page is actually running with', async (t) => {
    const { page } = await build(t, '?product=premium&_dev_decline=true');

    assert.strictEqual(await page.$eval(DECLINE, ($toggle) => $toggle.checked), true, 'the param the intent POST reads shows as armed');
  });

  test('an unarmed toggle applies no param at all', async (t) => {
    // The arm persists until it is applied away, so an unchecked box has to
    // REMOVE the param, never write `_dev_decline=false`, which the intent POST
    // would read as an arm anyway.
    const { page, apply } = await build(t, '?product=premium&_dev_decline=true');

    await page.click(DECLINE);

    assert.strictEqual(Object.hasOwn(await apply(), '_dev_decline'), false, 'unchecking disarms by dropping the param');
  });

  test('an unset control is left out of the applied URL entirely', async (t) => {
    const { apply } = await build(t);
    const applied = await apply();

    assert.strictEqual(Object.hasOwn(applied, '_dev_cardProvider'), false, 'auto means no param, not an empty one');
    assert.strictEqual(Object.hasOwn(applied, '_dev_trialEligible'), false, 'and the API answer is left alone');
    assert.strictEqual(applied.frequency, 'annually', 'the frequency select has no empty option: it always applies');
  });
});
