/**
 * /payment/confirmation: a one-time purchase is a PURCHASE, not a subscription.
 *
 * A one-time buy arrives from checkout as `frequency=once`, which is no cadence,
 * so a truthy `frequency` renders the SUBSCRIPTION sentence with its cycle slots
 * empty. The checkout state module's `FREQUENCIES` decides what may say
 * "subscription".
 *
 * The REAL state module reads no page, and of the client `omega.payment` alone,
 * so it runs here over a real one; the layout assertions run against the real
 * build. What a receipt costs is read off the whole page, at the end.
 */
const assert = require('node:assert/strict');
const { describe, test, loadModule, casePage, PAGE_CONFIG } = require('@omega.js/web/test');
const path = require('node:path');
const { default: Payment } = require('@omega.js/client/modules/payment.js');
const { clientConfig } = require('../../../../dist/vendor/config/index.js');
const { builtBody } = require('../../../lib/built-body.js');
const { CONFETTI_ROUTE } = require('../../../lib/checkout-boot.js');
const { CORE_DIR } = require('../../../lib/web-target.js');

const STATE_ENTRY = path.join(CORE_DIR, 'js', 'pages', 'payment', 'confirmation', 'modules', 'state.js');
const PAGE_LIB = path.join(__dirname, '..', '..', '..', 'lib', 'page');

/** The bindings state for one redirect, as the page would build it. */
async function bindingsFor({ frequency, hasFreeTrial = false, status = 'confirmed' }) {
  const payment = new Payment({ config: { payment: { currency: 'USD' } } });
  const modules = await loadModule(STATE_ENTRY, { omega: { payment } });

  Object.assign(modules.state, {
    orderId: 'ORD-282',
    productId: 'launch-kit',
    productName: 'Launch Kit',
    unitAmount: 4900,
    currency: 'USD',
    frequency,
    paymentMethod: 'stripe',
    hasFreeTrial,
    status,
    loaded: true,
  });

  return modules.buildBindingsState().confirmation;
}

let builtPage = null;

function confirmationPage() {
  builtPage ||= (async () => {
    const { buildWith, miniData } = require('../../../lib/build.js');
    const pages = await buildWith(miniData, {}, 'confirmation-purchase-copy-test');
    return pages.get('/payment/confirmation');
  })();

  return builtPage;
}

/**
 * The real page after a purchase at a brand that sells in euros, once it has run to its end.
 * @param {string} currency - what the redirect says it was paid in
 * @returns {Promise<{total: string, counted: string[]}>} the price on the receipt, and the currency each network was told
 */
async function receiptFor(currency) {
  const { load, call } = await casePage({
    url: `https://brand.test/payment/confirmation?orderId=ORD-1&productId=launch-kit&productName=Launch%20Kit&unitAmount=4999&currency=${currency}&type=one-time&frequency=once&paymentMethod=stripe&track=true`,
    html: builtBody(await confirmationPage()),
    routes: CONFETTI_ROUTE,
  });
  await load({ confirmation: path.join(PAGE_LIB, 'confirmation.js'), pixels: path.join(PAGE_LIB, 'pixels.js') });

  return call(async ({ omega, confirmation, pixels }, config) => {
    omega.storage.set('trackingConsent', { analytics: true, marketing: true, region: 'opt-out', version: 1 });
    pixels.install();
    await confirmation.boot(config, {});
    await confirmation.start();

    return { total: document.querySelector('.omega-receipt__total').textContent, counted: pixels.told.map(([, , , params]) => params.currency) };
  }, { ...PAGE_CONFIG, ...clientConfig({ payment: { currency: 'EUR' } }) });
}

describe('confirmation-purchase-copy', () => {
  test('a one-time purchase is never told it has a subscription', async () => {
    const bound = await bindingsFor({ frequency: 'once' });

    assert.strictEqual(bound.subscription.show, false, 'no subscription note on a one-time buy');
    assert.strictEqual(bound.subscription.infoText, '', 'and the subscription sentence is never even built');
    assert.strictEqual(bound.purchase.show, true, 'the purchase note is what a one-time buy gets');
    assert.match(bound.purchase.infoText, /one-time/i, 'the note names what was actually bought');
    assert.doesNotMatch(bound.purchase.infoText, /subscription|you'?ll be charged/i, 'and claims no recurring billing');

    // The receipt's own label: a one-time buy bought an item, not a plan.
    assert.strictEqual(bound.order.itemLabel, 'Item', 'the receipt names what was bought, not a plan');
  });

  test('a subscription shows its own copy, and no purchase note', async () => {
    const annual = await bindingsFor({ frequency: 'annually' });

    assert.strictEqual(annual.subscription.show, true, 'a real cadence still shows the subscription note');
    assert.strictEqual(annual.subscription.billingCycle, 'annually', 'with its cycle');
    assert.strictEqual(annual.subscription.infoText, "Your annual subscription is now active. You'll be charged automatically each year.", 'the subscription sentence reads as grammar, not a raw cadence key');
    assert.strictEqual(annual.purchase.show, false, 'and no purchase note beside it');
    assert.strictEqual(annual.order.itemLabel, 'Plan', 'a subscription bought a plan');

    const trial = await bindingsFor({ frequency: 'monthly', hasFreeTrial: true });

    assert.strictEqual(trial.subscription.infoText, "Free Trial Active! Your trial period has begun. You'll be charged monthly after the trial ends.", 'the trial sentence is unchanged too');
  });

  test('no receipt note ever renders with an empty slot', async () => {
    // A slot the state cannot fill reaches the customer as a gap. Whatever branch a
    // frequency lands in, the sentence it produces has to read as a sentence.
    for (const frequency of ['once', 'daily', 'weekly', 'monthly', 'annually']) {
      const bound = await bindingsFor({ frequency });
      const note = bound.subscription.infoText || bound.purchase.infoText;

      assert.ok(note, `${frequency}: the receipt says something about the billing`);
      assert.doesNotMatch(note, / {2}| \.|undefined/, `${frequency}: no empty slot survives into the copy`);
    }

    // A redirect with no frequency at all claims nothing either way.
    const unknown = await bindingsFor({ frequency: '' });
    assert.strictEqual(unknown.subscription.show, false, 'an unknown frequency is not a subscription');
    assert.strictEqual(unknown.purchase.show, false, 'and is not claimed as a one-time buy either');
  });

  test('the built page renders the purchase note and the bound item label', async () => {
    // The state module can only refuse to build subscription copy: the PAGE is
    // what renders the branch, so both bindings have to survive into the markup.
    const page = await confirmationPage();
    assert.ok(page, 'confirmation page built');

    assert.ok(page.includes('data-omega-bind="@show confirmation.purchase.show"'), 'the purchase note has its own gate');
    assert.ok(page.includes('data-omega-bind="@text confirmation.purchase.infoText"'), 'and renders the purchase sentence');
    assert.ok(page.includes('data-omega-bind="@text confirmation.order.itemLabel"'), 'the receipt label is bound, not hard-coded to "Plan"');
  });

  // The page cases, last: once no Chrome is found, every case after them skips too.
  test('a purchase paid in euros shows its price in euros, and is counted in euros by every network', async () => {
    assert.deepStrictEqual(await receiptFor('EUR'), { total: '€49.99', counted: ['EUR', 'EUR', 'EUR'] });
  });

  test('an address whose currency is none shows the price in the brand\'s own', async () => {
    assert.strictEqual((await receiptFor('abcd')).total, '€49.99');
  });
});
