/**
 * Pricing: payment.products is the ONLY pricing source.
 *
 * Unit half: composePricing's view-model contract (plan/one-time split, free
 * detection, the FEATURES CATALOG supplying row order/name/icon/definition
 * while each product names only its value, comparison inheritance, honest
 * savings %, the real price per month).
 *
 * Integration half: the packaged themes render /pricing from config alone, with
 * no invented plan or fake social proof. The home page's cards, the hidden search
 * data and a brand's own text name the same prices.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const cheerio = require('cheerio');
const { describe, test, mkTmp, captureConsole } = require('@omega.js/web/test');
const { composePricing: compose } = require('../../../dist/pricing.js');
const { catalogWarning } = require('../../../dist/commands/build.js');
const { buildSite, buildWith: sharedBuildWith, readBuildJson, miniData, BARE } = require('../../lib/build.js');
const { brandSite } = require('../../lib/brand-site.js');
const { priceCard } = require('../../lib/price-card.js');

const bareData = JSON.parse(fs.readFileSync(path.join(BARE, 'site-data.json'), 'utf8'));

// A config that has been loaded always names its currency: dollars, unless the brand says otherwise
const inDollars = (payment) => payment && { currency: 'USD', ...payment };

const composePricing = (payment, features) => compose(inDollars(payment), features);

// This file's builds, by its own name
const buildWith = (siteData, overrides) => sharedBuildWith({ ...siteData, payment: inDollars(siteData.payment) }, overrides, 'pricing-test');

/** The whole site of a brand that sells this, every page omega gives it and `files` of its own. */
const siteSelling = (catalog, files) => brandSite({
  brand: { id: 'bare', name: 'BareCo', url: 'https://bare.example.com' }, targets: { web: { type: 'web' } }, ...catalog,
}, { files });

/** The offer in the hidden search data of a pricing page. */
function offerOf(html) {
  const $ = cheerio.load(html);
  const blocks = $('script[type="application/ld+json"]').get().map(($block) => JSON.parse($($block).text()));
  return blocks.find((block) => block['@type'] === 'Product').offers;
}

// The top-level `features` catalog: every feature DEFINED once, in the order
// every surface renders it. `requests` is counted (it carries a `usage` block);
// `support` is a perk.
const FEATURES = {
  requests: { name: 'Requests', icon: 'sparkles', definition: 'API requests per month.', usage: {} },
  proofs: { name: 'Proof pulls', icon: 'flask', usage: {} },
  support: { name: 'Priority support', icon: 'headset' },
  sso: { name: 'SSO & provisioning', icon: 'key' },
};

const CATALOG = {
  products: [
    {
      id: 'basic',
      name: 'Basic',
      type: 'subscription',
      tagline: 'best for getting started',
      features: { requests: 100 },
    },
    {
      id: 'premium',
      name: 'Premium',
      type: 'subscription',
      tagline: 'best for teams',
      popular: true,
      trial: { days: 14 },
      unitAmount: { monthly: 999, annually: 9999 },
      features: { requests: -1, support: true },
    },
    {
      id: 'launch-kit',
      name: 'Launch Kit',
      type: 'one-time',
      tagline: 'everything to ship day one',
      unitAmount: { once: 4999 },
    },
  ],
};

// A plan priced on both toggle cadences, beside which a one-cadence plan's card is read.
const DUO = { id: 'duo', name: 'Duo', type: 'subscription', unitAmount: { monthly: 1000, annually: 10000 } };

/** Heading levels inside <main>, in document order. @returns {number[]} */
function headingLevels(html) {
  const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
  return [...main.matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]));
}

// the defaults shipped a "7-day money-back guarantee" line beside a
// "14-day free trial" FAQ answer: contradictory, and both invented for any
// catalog. Trial copy now derives from the catalog (rendered only when it has
// one), and the refund claims are gone — a refund policy is brand copy.
const NO_TRIAL = { products: CATALOG.products.map((product) => ({ ...product, trial: undefined })) };

// The page speaks ONE trial number ("every paid plan starts
// with a N-day free trial"), so that number only exists when the paid plans
// agree. A catalog whose paid plans carry different trials (or one without a
// trial at all) states nothing universal.
const MIXED_TRIALS = {
  products: [
    { id: 'starter', name: 'Starter', type: 'subscription', unitAmount: { monthly: 500 }, trial: { days: 14 } },
    { id: 'pro', name: 'Pro', type: 'subscription', unitAmount: { monthly: 2000 } },
  ],
};
const UNIFORM_TRIALS = {
  products: [
    { id: 'starter', name: 'Starter', type: 'subscription', unitAmount: { monthly: 500 }, trial: { days: 14 } },
    { id: 'pro', name: 'Pro', type: 'subscription', unitAmount: { monthly: 2000 }, trial: { days: 14 } },
  ],
};

// The enterprise band is the SHELL's too, and its title is an h3: an
// enterprise-only catalog renders no plans band, so the enterprise band itself
// has to supply the h2 between the hero h1 and that h3.
const ENTERPRISE_ONLY = {
  products: [
    {
      id: 'enterprise',
      name: 'Bindery',
      type: 'subscription',
      enterprise: true,
      tagline: 'for organizations that need their own terms',
      url: '/contact',
      features: { sso: true },
    },
  ],
};

// the QA tier is a real product: created on every provider and
// purchasable by id, but never a card on the pricing page. `hidden: true` is
// presentation-only, so the composer drops it before any lane reads the
// catalog (including the numbers the page speaks).
const HIDDEN_QA = {
  products: [
    ...CATALOG.products,
    {
      id: 'proof-press',
      name: 'Proof Press',
      type: 'subscription',
      tagline: 'test prints, pulled immediately',
      hidden: true,
      unitAmount: { monthly: 500 },
      features: { proofs: 5 },
    },
  ],
};

describe('pricing', () => {
  test('composePricing: subscription/one-time split, free detection, values from the catalog', () => {
    const pricing = composePricing(CATALOG, FEATURES);

    assert.strictEqual(pricing.plans.length, 2, 'one-time products stay out of the plan grid');
    assert.strictEqual(pricing.oneTime.length, 1);

    const [basic, premium] = pricing.plans;
    assert.strictEqual(basic.free, true, 'no prices → free');
    assert.strictEqual(basic.url, '/signup', 'free plans default to the signup CTA');
    assert.strictEqual(basic.features[0].value, 100, "the product names the counted feature's number");
    assert.strictEqual(basic.features[0].name, 'Requests', 'the name comes from the catalog');
    assert.strictEqual(basic.features[0].icon, 'sparkles', 'so does the icon');
    assert.strictEqual(basic.features[0].definition, 'API requests per month.');

    assert.strictEqual(premium.free, false);
    assert.strictEqual(premium.url, null, 'paid plans without a url get a checkout button');
    assert.strictEqual(premium.popular, true);
    assert.strictEqual(premium.trialDays, 14);
    assert.strictEqual(premium.shown.annually.unitAmount, 834, '9999/12 rounds up to the cent');
    assert.strictEqual(premium.features[0].value, 'Unlimited', '-1 renders as Unlimited');
    assert.strictEqual(premium.features[1].value, true, 'a perk value renders as a check');

    const kit = pricing.oneTime[0];
    assert.strictEqual(kit.unitAmount, 4999);
    assert.strictEqual(kit.tagline, 'everything to ship day one');
  });

  test('composePricing: one definition, every card: the catalog is the only home', () => {
    const pricing = composePricing(CATALOG, FEATURES);
    const [, premium] = pricing.plans;

    // No product carries copy, so every plan card (not just the first)
    // renders the dotted tooltip from the ONE definition the catalog holds
    assert.strictEqual(premium.features[0].definition, 'API requests per month.');
    assert.strictEqual(premium.commonFeatures.find((f) => f.id === 'requests').definition, 'API requests per month.', 'the common/extra split keeps the catalog copy');
  });

  test('composePricing: a value of false is not a promise: the tier omits the row', () => {
    const pricing = composePricing({
      products: [
        { id: 'basic', name: 'Basic', type: 'subscription', features: { requests: 10, support: false } },
        { id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { monthly: 500 }, features: { requests: 20, support: true } },
      ],
    }, FEATURES);

    assert.deepStrictEqual(pricing.plans[0].features.map((f) => f.id), ['requests'], 'false renders nowhere');
    assert.deepStrictEqual(pricing.plans[1].features.map((f) => f.id), ['requests', 'support']);
  });

  test('composePricing: row order is CATALOG order, not the order a product listed them', () => {
    const pricing = composePricing({
      products: [{ id: 'p', name: 'P', type: 'subscription', features: { support: true, requests: 5 } }],
    }, FEATURES);

    assert.deepStrictEqual(pricing.plans[0].features.map((f) => f.id), ['requests', 'support']);
  });

  test('composePricing: products with no catalog behind them render no bullets, never invented copy', () => {
    const pricing = composePricing({ products: [{ id: 'p', name: 'P', type: 'subscription', features: { requests: 5 } }] });

    assert.deepStrictEqual(pricing.plans[0].features, []);
  });

  test('composePricing: common/extra split + comparison inheritance', () => {
    const pricing = composePricing(CATALOG, FEATURES);
    const [basic, premium] = pricing.plans;

    assert.deepStrictEqual(basic.commonFeatures.map((f) => f.id), ['requests'], 'requests is in every plan');
    assert.deepStrictEqual(premium.extraFeatures.map((f) => f.id), ['support'], 'support is premium-only');

    const support = pricing.comparison.features.find((f) => f.id === 'support');
    assert.strictEqual(support.values.basic, null, 'basic genuinely lacks support (no earlier plan to inherit from)');
    assert.strictEqual(support.values.premium, true);

    const requests = pricing.comparison.features.find((f) => f.id === 'requests');
    assert.strictEqual(requests.values.basic, 100);
    assert.strictEqual(requests.values.premium, 'Unlimited');
  });

  test('composePricing: comparison values inherit from earlier tiers', () => {
    const pricing = composePricing({
      products: [
        { id: 'a', name: 'A', type: 'subscription', features: { x: 10 } },
        { id: 'b', name: 'B', type: 'subscription', unitAmount: { monthly: 500 }, features: { y: true } },
      ],
    }, { x: { name: 'X', usage: {} }, y: { name: 'Y' } });
    const x = pricing.comparison.features.find((f) => f.id === 'x');
    assert.strictEqual(x.values.b, 10, 'b inherits x from a (tiers accumulate)');
  });

  test('composePricing: billing availability + honest savings badge', () => {
    const both = composePricing(CATALOG, FEATURES);
    assert.deepStrictEqual(both.billing, { monthly: true, annually: true });
    assert.strictEqual(both.savingsPercent, 17, '9999 vs 999*12 → 17%');

    const monthlyOnly = composePricing({ products: [{ id: 'p', name: 'P', type: 'subscription', unitAmount: { monthly: 500 } }] });
    assert.deepStrictEqual(monthlyOnly.billing, { monthly: true, annually: false }, 'no toggle without both cadences');
    assert.strictEqual(monthlyOnly.savingsPercent, 0);
  });

  test('composePricing: empty/absent catalog → null (honest empty state)', () => {
    assert.strictEqual(composePricing(undefined), null);
    assert.strictEqual(composePricing({}), null);
    assert.strictEqual(composePricing({ products: [] }), null);
  });

  test('composePricing: a plan priced only weekly is paid, never shown as free', () => {
    const [weekly] = composePricing({ products: [{ id: 'weekly', name: 'Weekly', type: 'subscription', unitAmount: { weekly: 300 } }] }).plans;

    assert.strictEqual(weekly.free, false, 'a price on any cadence makes it a paid plan');
    assert.strictEqual(weekly.url, null, 'so its button goes to checkout, not signup');
  });

  test('composePricing: a plan priced { monthly: 0 } is the free plan', () => {
    const [starter] = composePricing({ products: [{ id: 'starter', name: 'Starter', type: 'subscription', unitAmount: { monthly: 0 } }] }).plans;

    assert.strictEqual(starter.free, true, 'a real 0 is free, not a missing price');
    assert.strictEqual(starter.url, '/signup', 'so its button goes to signup');
  });

  // What a paid card shows on each side of the billing toggle: the cadence it bills
  // on, the amount before `/<per>`, that cadence's price, and the line that says so.
  const cardOf = (plan) => ({ per: plan.per, monthly: plan.shown.monthly, annually: plan.shown.annually });

  test('composePricing: a plan priced only weekly shows its weekly price under /week on both toggle sides', () => {
    const [, weekly] = composePricing({ products: [DUO, { id: 'weekly', name: 'Weekly', type: 'subscription', unitAmount: { weekly: 300 } }] }).plans;
    const side = { cadence: 'weekly', unitAmount: 300, billedUnitAmount: 300, billedLine: 'Billed $3 weekly' };

    assert.deepStrictEqual(cardOf(weekly), { per: 'week', monthly: side, annually: side });
  });

  test('composePricing: a plan priced only annually shows its twelfth under /month on both toggle sides', () => {
    const [, yearly] = composePricing({ products: [DUO, { id: 'yearly', name: 'Yearly', type: 'subscription', unitAmount: { annually: 24000 } }] }).plans;
    const side = { cadence: 'annually', unitAmount: 2000, billedUnitAmount: 24000, billedLine: 'Billed $240 annually' };

    assert.deepStrictEqual(cardOf(yearly), { per: 'month', monthly: side, annually: side });
  });

  test('composePricing: a plan priced only monthly shows its monthly price with the annual side checked', () => {
    const [, solo] = composePricing({ products: [DUO, { id: 'solo', name: 'Solo', type: 'subscription', unitAmount: { monthly: 1000 } }] }).plans;

    assert.strictEqual(solo.per, 'month');
    assert.deepStrictEqual(solo.shown.annually, { cadence: 'monthly', unitAmount: 1000, billedUnitAmount: 1000, billedLine: 'Billed $10 monthly' });
  });

  test('composePricing: a plan priced only daily shows its daily price under /day', () => {
    const [daily] = composePricing({ products: [{ id: 'daily', name: 'Daily', type: 'subscription', unitAmount: { daily: 100 } }] }).plans;
    const side = { cadence: 'daily', unitAmount: 100, billedUnitAmount: 100, billedLine: 'Billed $1 daily' };

    assert.deepStrictEqual(cardOf(daily), { per: 'day', monthly: side, annually: side });
  });

  test('classy: every paid card shows an amount, a unit and a billing line on both toggle sides', async () => {
    // Listed cheapest first by monthly equivalent, so no order warning rides along.
    const pages = await buildWith({
      ...miniData,
      payment: {
        products: [
          DUO,
          { id: 'weekly', name: 'Weekly', type: 'subscription', unitAmount: { weekly: 300 } },
          { id: 'yearly', name: 'Yearly', type: 'subscription', unitAmount: { annually: 24000 } },
          { id: 'daily', name: 'Daily', type: 'subscription', unitAmount: { daily: 100 } },
        ],
      },
    }, {}, 'pricing-cadence-cards');
    const html = pages.get('/pricing');
    const text = html.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]*>/g, '');

    assert.ok(html.includes('name="billing"'), 'the page shows the billing toggle');
    assert.ok(!html.includes('data-monthly=""') && !html.includes('data-annually=""'), 'no side of any card is a blank amount');

    // Each side's amount and billing line ride the element's data-monthly and data-annually.
    for (const value of ['3', 'Billed $3 weekly', '20', 'Billed $240 annually', '1', 'Billed $1 daily']) {
      assert.ok(html.includes(`data-monthly="${value}"`) && html.includes(`data-annually="${value}"`), `"${value}" on both sides`);
    }
    assert.ok(text.includes('/week') && text.includes('/day'), 'the weekly and daily cards carry their own unit');
  });

  // What turns the price per unit on: the folder's data, which reaches a page of the brand's own.
  const PER_CREDIT = {
    'src.11tydata.json': JSON.stringify({ pricing: { price_per_unit: { enabled: true, feature_id: 'credits', label: 'credit' } } }),
    'pages/pricing.md': ['---', 'layout: blueprint/pricing', 'permalink: /pricing', '---', ''].join('\n'),
  };
  const CREDITS = { credits: { name: 'Credits', usage: {} } };

  // Each side is divided from the real share of a month, and only a /month card gets the line at all.
  test('price_per_unit: a /month card shows both sides per unit, and a weekly-only card shows none', async () => {
    const pages = await siteSelling({
      features: CREDITS,
      payment: {
        products: [
          { id: 'duo', name: 'Duo', type: 'subscription', unitAmount: { monthly: 1000, annually: 9900 }, features: { credits: 4 } },
          { id: 'weekly', name: 'Weekly', type: 'subscription', unitAmount: { weekly: 300 }, features: { credits: 4 } },
        ],
      },
    }, PER_CREDIT);
    const [duo, weekly] = ['Duo', 'Weekly'].map((name) => priceCard(pages.get('/pricing'), name));

    assert.deepStrictEqual(duo.sides.perUnit, ['$2.50', '$2.06']);
    assert.strictEqual(duo.billing, 'Billed $99 annually · $2.06 per credit', 'the annual side is the one at rest');
    assert.deepStrictEqual(weekly.sides.perUnit, [undefined, undefined]);
  });

  test('a plan of 9 a month and 90 a year shows its real price per month, and what is billed, on each side', async () => {
    const pages = await buildWith({
      ...miniData,
      payment: { products: [{ id: 'pro', name: 'Pro', type: 'subscription', unitAmount: { monthly: 900, annually: 9000 } }] },
    });
    const card = priceCard(pages.get('/pricing'), 'Pro');

    assert.deepStrictEqual([card.amount, card.billing], ['7.50', 'Billed $90 annually'], 'at rest');
    assert.deepStrictEqual(card.sides.amount, ['9', '7.50']);
    assert.deepStrictEqual(card.sides.billing, ['Billed $9 monthly', 'Billed $90 annually']);
    assert.strictEqual(offerOf(pages.get('/pricing')).price, '7.50', 'the hidden search data, a text with both decimals');
  });

  test('79 a year is 6.59 a month on the pricing page, on the home page and in the hidden search data', async () => {
    const pages = await siteSelling({
      payment: { products: [{ id: 'pro', name: 'Pro', type: 'subscription', unitAmount: { annually: 7900 } }] },
    });

    assert.deepStrictEqual(['/pricing', '/'].map((url) => priceCard(pages.get(url), 'Pro').amount), ['6.59', '6.59']);
    assert.strictEqual(offerOf(pages.get('/pricing')).price, '6.59');
  });

  test('a one-time product reads the price it has, with cents or without', async () => {
    const pages = await buildWith({
      ...miniData,
      payment: {
        products: [
          { id: 'kit', name: 'Kit', type: 'one-time', unitAmount: { once: 4999 } },
          { id: 'pack', name: 'Pack', type: 'one-time', unitAmount: { once: 5000 } },
        ],
      },
    });

    assert.deepStrictEqual(['Kit', 'Pack'].map((name) => priceCard(pages.get('/pricing'), name).amount), ['49.99', '50']);
  });

  test('a page\'s own text takes a price, a limit and the trial from the plans in the config', async () => {
    const pages = await siteSelling({
      features: FEATURES,
      payment: {
        products: [
          { id: 'basic', name: 'Basic', type: 'subscription', features: { requests: 100 } },
          { id: 'pro', name: 'Pro', type: 'subscription', unitAmount: { monthly: 900, annually: 9000 }, trial: { days: 14 }, features: { requests: 5000 } },
        ],
      },
    }, {
      'pages/offer.md': [
        '---', 'layout: frontend/core/base', 'permalink: /offer', '---',
        '{% assign pro = resolved.pricing.plans | where: "id", "pro" | first %}',
        '{% assign requests = pro.features | where: "id", "requests" | first %}',
        '{% assign currency = resolved.config.payment.currency %}',
        '<p id="lowest">{{ resolved.pricing.lowestUnitAmount | omega_price: currency }}</p>',
        '<p id="price">{{ pro.shown.annually.unitAmount | omega_price: currency }} or {{ pro.unitAmount.monthly | omega_price: currency }}</p>',
        '<p id="limit">{{ requests.value | omega_commaify }}</p>',
        '<p id="trial">{{ pro.trialDays }} days</p>',
        '',
      ].join('\n'),
    });
    const $ = cheerio.load(pages.get('/offer'));

    assert.deepStrictEqual(['lowest', 'price', 'limit', 'trial'].map((id) => $(`#${id}`).text()), ['7.50', '7.50 or 9', '5,000', '14 days']);
  });

  test('a brand in euros says so on its pricing page, on its home page and on a one-time product', async () => {
    const pages = await siteSelling({
      features: CREDITS,
      payment: {
        currency: 'EUR',
        products: [
          { id: 'pro', name: 'Pro', type: 'subscription', unitAmount: { monthly: 900, annually: 9000 }, features: { credits: 4 } },
          { id: 'kit', name: 'Kit', type: 'one-time', unitAmount: { once: 4999 } },
        ],
      },
    }, PER_CREDIT);
    const pro = priceCard(pages.get('/pricing'), 'Pro');
    const kit = priceCard(pages.get('/pricing'), 'Kit');
    const home = priceCard(pages.get('/'), 'Pro');

    assert.deepStrictEqual([pro.sign, pro.amount, pro.billing], ['€', '7.50', 'Billed €90 annually · €1.88 per credit']);
    assert.deepStrictEqual(pro.sides.perUnit, ['€2.25', '€1.88'], 'the price per unit, on each side of the toggle');
    assert.deepStrictEqual([kit.sign, kit.amount], ['€', '49.99']);
    assert.deepStrictEqual([home.sign, home.amount, home.billing], ['€', '7.50', 'Billed €90 annually']);
  });

  for (const theme of ['classy', 'neobrutalism', 'newsflash']) {
    test(`${theme}: /pricing renders from the catalog alone (plans, one-time, checkout wiring)`, async () => {
      const pages = await buildWith({ ...miniData, payment: CATALOG }, { activeTheme: theme });
      const html = pages.get('/pricing');

      // Plans from config
      assert.ok(html.includes('Basic'), `${theme}: catalog plan name`);
      assert.ok(html.includes('Premium'), `${theme}: catalog plan name`);
      assert.ok(html.includes('best for teams'), `${theme}: product tagline`);
      assert.ok(!html.includes('>Plus<') && !html.includes('>Pro<') && !html.includes('>Max<'), `${theme}: no fictional plans`);

      // Prices + checkout wiring
      assert.ok(html.includes('data-plan-id="premium"'), `${theme}: paid plan checkout button`);
      assert.ok(html.includes('data-plan-type="subscription"'), `${theme}: type attribute for frequency logic`);
      assert.ok(html.includes('data-monthly="9.99"'), `${theme}: monthly price data attribute`);
      assert.ok(html.includes('Get free trial'), `${theme}: trial CTA from product.trial.days`);
      assert.ok(html.includes('href="/signup"'), `${theme}: free plan anchors to signup`);

      // One-time products get their own presentation
      assert.ok(html.includes('Launch Kit'), `${theme}: one-time product rendered`);
      assert.ok(html.includes('data-plan-type="one-time"'), `${theme}: one-time checkout type`);
      assert.ok(html.includes('49.99'), `${theme}: one-time price`);

      // Savings badge computes from real prices; marketing chrome ships ON by
      // default (banner/social proof/FAQ defaults are product behavior; only
      // PLAN fiction is dead)
      assert.ok(html.includes('17%'), `${theme}: computed savings badge`);
      assert.ok(html.includes('WELCOME15'), `${theme}: promo banner on by default`);
      assert.ok(html.includes('id="pricing-promo-banner"'), `${theme}: banner markup present`);
    });

    test(`${theme}: bare catalog → honest empty state`, async () => {
      const pages = await buildWith({ ...miniData, payment: undefined }, { activeTheme: theme });
      const html = pages.get('/pricing');

      assert.ok(!html.includes('data-plan-id='), `${theme}: no plan buttons`);
      assert.ok(!html.includes('>Basic<') && !html.includes('>Plus<'), `${theme}: no plans at all`);
      assert.ok(html.includes('id="pricing-empty"'), `${theme}: explicit empty state`);
      assert.ok(!html.includes('name="billing"'), `${theme}: no billing toggle`);
    });
  }

  test('a free plan listed after a paid one warns, naming both', (t) => {
    const warnings = captureConsole(t, ['warn']);

    composePricing({
      products: [
        { id: 'pro', name: 'Pro', type: 'subscription', unitAmount: { monthly: 2000 } },
        { id: 'basic', name: 'Basic', type: 'subscription' },
      ],
    });

    assert.strictEqual(warnings.length, 1, 'the free tier belongs first');
    assert.ok(warnings[0].includes('"basic"') && warnings[0].includes('"pro"'), warnings[0]);
  });

  test('an out-of-order catalog warns (comparison inherits by catalog order)', (t) => {
    // The composer warns through the devkit logger, so the tag arrives as its own
    // argument ahead of the message: each line joins what one call printed.
    const warnings = captureConsole(t, ['warn']);

    composePricing({
      products: [
        { id: 'pro', name: 'Pro', type: 'subscription', unitAmount: { monthly: 2000 } },
        { id: 'basic', name: 'Basic', type: 'subscription', unitAmount: { monthly: 500 } },
      ],
    });
    assert.strictEqual(warnings.length, 1, 'non-monotonic prices warn');
    assert.ok(warnings[0].includes('"basic"') && warnings[0].includes('"pro"'), 'names both plans');

    warnings.length = 0;
    composePricing({
      products: [
        { id: 'basic', name: 'Basic', type: 'subscription', unitAmount: { monthly: 500 } },
        { id: 'pro', name: 'Pro', type: 'subscription', unitAmount: { monthly: 2000 } },
      ],
    });
    assert.strictEqual(warnings.length, 0, 'ascending catalog stays silent');
  });

  test('the order warning ranks a weekly-only plan by its monthly equivalent', (t) => {
    const warnings = captureConsole(t, ['warn']);
    const catalog = (weekly) => ({
      products: [
        { id: 'weekly', name: 'Weekly', type: 'subscription', unitAmount: { weekly } },
        { id: 'monthly', name: 'Monthly', type: 'subscription', unitAmount: { monthly: 2000 } },
      ],
    });

    composePricing(catalog(3000));
    assert.strictEqual(warnings.length, 1, '$30 a week outranks $20 a month');
    assert.ok(warnings[0].includes('"weekly"') && warnings[0].includes('"monthly"'), warnings[0]);

    warnings.length = 0;
    composePricing(catalog(300));
    assert.strictEqual(warnings.length, 0, '$3 a week sits below $20 a month');
  });

  test('the Product Offer is the lowest MONTHLY price: $3 a week is $12 a month, so $8 a month wins', async () => {
    const pages = await buildWith({
      ...miniData,
      payment: {
        products: [
          { id: 'monthly', name: 'Monthly', type: 'subscription', unitAmount: { monthly: 800 } },
          { id: 'weekly', name: 'Weekly', type: 'subscription', unitAmount: { weekly: 300 } },
        ],
      },
    }, { activeTheme: 'classy' });
    const block = pages.get('/pricing').match(/<script id="omega-schema-product"[^>]*>([\s\S]*?)<\/script>/);

    assert.ok(block, 'the pricing page emits the Product block');
    assert.strictEqual(Number(JSON.parse(block[1]).offers.price), 8);
  });

  test('a year that costs twelve months promises no saving', async () => {
    const pages = await buildWith({
      ...miniData,
      payment: { products: [{ id: 'pro', name: 'Pro', type: 'subscription', unitAmount: { monthly: 1000, annually: 12000 } }] },
    });
    const $ = cheerio.load(pages.get('/pricing'));
    $('script, style').remove();

    assert.strictEqual($('.omega-billing-toggle').text().replace(/\s+/g, ' ').trim(), 'Monthly Annually');
    assert.doesNotMatch($('main').text(), /\bSave\b/);
  });

  test('classy: monthly-only catalog hides the billing toggle', async () => {
    const pages = await buildWith({
      ...miniData,
      payment: { products: [{ id: 'solo', name: 'Solo', type: 'subscription', unitAmount: { monthly: 500 } }] },
    });
    const html = pages.get('/pricing');
    assert.ok(!html.includes('name="billing"'), 'no toggle without both cadences');
    assert.ok(html.includes('data-plan-id="solo"'), 'plan still renders');
  });

  test('classy: marketing chrome defaults ship ON (social proof, testimonials, FAQs)', async () => {
    const pages = await buildWith({ ...miniData, payment: CATALOG });
    const html = pages.get('/pricing');
    assert.ok(html.includes('5M'), 'default social proof');
    assert.ok(html.includes('Sarah Johnson'), 'default testimonials');
    assert.ok(html.includes('Can I cancel at any time?'), 'default FAQs');
    // The guarantee line is brand copy: it renders only for a brand that states
    // one, and never invents a refund window.
    assert.ok(!html.includes('omega-guarantee-icon'), 'no guarantee line without brand copy');
  });

  // The brand-copy lane for the guarantee: the site-wide directory-data layer,
  // which deep-merges over the engine-composed resolved.pricing.
  test('a brand that states a guarantee gets the line back', async () => {
    const tmp = mkTmp('omega-guarantee-');
    const consumerDir = path.join(tmp, 'src');
    fs.mkdirSync(path.join(consumerDir, 'pages'), { recursive: true });
    fs.writeFileSync(
      path.join(consumerDir, 'src.11tydata.json'),
      JSON.stringify({ pricing: { guarantee: 'Backed by our 30-day promise' } }),
    );
    fs.writeFileSync(
      path.join(consumerDir, 'pages', 'pricing.md'),
      ['---', 'layout: blueprint/pricing', 'permalink: /pricing', '---', ''].join('\n'),
    );

    const pages = await buildSite(consumerDir, { ...bareData, payment: inDollars(CATALOG) }, {}, 'pricing-guarantee');
    const html = pages.get('/pricing');
    assert.ok(html.includes('Backed by our 30-day promise'), 'the brand-stated guarantee renders');
    assert.ok(html.includes('omega-guarantee-icon'), 'with its shield');
    // Same gate for the FAQ aside's decoration of that promise.
    assert.ok(/money-back guarantee/i.test(html), 'the FAQ aside chip comes back with it');
    assert.ok(/refunded/i.test(html), 'and so does the refund fragment');
  });

  test('composePricing: the enterprise product leaves the grid', () => {
    const pricing = composePricing({
      products: [
        ...CATALOG.products,
        { id: 'enterprise', name: 'Bindery', type: 'subscription', enterprise: true, tagline: 'for organizations', features: { sso: true } },
      ],
    }, FEATURES);

    assert.strictEqual(pricing.plans.length, 2, 'the enterprise tier is not a plan card');
    assert.ok(!pricing.comparison.features.some((f) => f.id === 'sso'), 'nor a comparison column');
    assert.strictEqual(pricing.enterprise.name, 'Bindery');
    assert.strictEqual(pricing.enterprise.tagline, 'for organizations');
    assert.strictEqual(pricing.enterprise.url, '/contact', 'contact CTA by default');
    assert.deepStrictEqual(pricing.enterprise.features.map((f) => f.name), ['SSO & provisioning']);

    assert.strictEqual(composePricing(CATALOG, FEATURES).enterprise, null, 'no enterprise product → nothing to render');
  });

  test('composePricing: the enterprise flag wins over the type: one product, one lane', () => {
    const pricing = composePricing({
      products: [
        ...CATALOG.products,
        { id: 'partnership', name: 'Partnership', type: 'one-time', enterprise: true, unitAmount: { once: 500000 } },
      ],
    });

    assert.deepStrictEqual(pricing.oneTime.map((p) => p.id), ['launch-kit'], 'an enterprise-flagged one-time product leaves the one-time grid too');
    assert.strictEqual(pricing.enterprise.id, 'partnership', 'it renders as the enterprise row, once');
  });

  test('classy: the enterprise row renders only when the catalog declares it', async () => {
    const withEnterprise = await buildWith({
      ...miniData,
      features: FEATURES,
      payment: {
        products: [
          ...CATALOG.products,
          {
            id: 'enterprise',
            name: 'Bindery',
            type: 'subscription',
            enterprise: true,
            tagline: 'for organizations that need their own terms',
            url: '/contact',
            features: { sso: true },
          },
        ],
      },
    });
    const html = withEnterprise.get('/pricing');

    assert.ok(html.includes('omega-band--enterprise'), 'its own full-width row, not a card');
    assert.ok(html.includes('Bindery'), 'plan name from the catalog');
    assert.ok(html.includes('for organizations that need their own terms'), 'the one-line pitch');
    assert.ok(html.includes('SSO & provisioning'), 'the feature list');
    assert.ok(html.includes('data-plan-enterprise="enterprise"'), 'contact CTA (a link, not a checkout button)');
    assert.ok(!html.includes('data-plan-id="enterprise"'), 'never a card in the grid');

    const without = await buildWith({ ...miniData, features: FEATURES, payment: CATALOG });
    assert.ok(!without.get('/pricing').includes('omega-band--enterprise'), 'no enterprise in the data → no row');
  });

  for (const theme of ['neobrutalism', 'newsflash']) {
    test(`${theme}: /pricing falls through to the base page; enterprise rides the omega-band idiom`, async () => {
      const withEnterprise = await buildWith({
        ...miniData,
        features: FEATURES,
        payment: {
          products: [
            ...CATALOG.products,
            {
              id: 'enterprise',
              name: 'Bindery',
              type: 'subscription',
              enterprise: true,
              tagline: 'for organizations that need their own terms',
              url: '/contact',
              features: { sso: true },
            },
          ],
        },
      }, { activeTheme: theme });
      const html = withEnterprise.get('/pricing');

      assert.ok(html.includes('omega-band--enterprise'), `${theme}: the base full-width row serves`);
      assert.ok(html.includes('Bindery'), `${theme}: plan name from the catalog`);
      assert.ok(html.includes('for organizations that need their own terms'), `${theme}: the one-line pitch`);
      assert.ok(html.includes('SSO & provisioning'), `${theme}: the feature list`);
      assert.ok(html.includes('data-plan-enterprise="enterprise"'), `${theme}: contact CTA (a link, not a checkout button)`);
      assert.ok(html.includes('href="/contact"'), `${theme}: the CTA points at the product url`);
      assert.ok(!html.includes('data-plan-id="enterprise"'), `${theme}: never a card in the grid`);
      assert.ok(html.includes('omega-compare'), `${theme}: the feature-comparison table returns with the base page`);

      // And no copy the brand never wrote
      assert.ok(!html.includes('Custom solutions for large organizations'), `${theme}: no fictional enterprise blurb`);
      assert.ok(!html.includes('Bulk memberships for companies'), `${theme}: no fictional group-access blurb`);

      const without = await buildWith({ ...miniData, features: FEATURES, payment: CATALOG }, { activeTheme: theme });
      assert.ok(!without.get('/pricing').includes('data-plan-enterprise'), `${theme}: no enterprise in the data → no strip`);
      assert.ok(!without.get('/pricing').includes('>Enterprise<'), `${theme}: nor its heading`);
    });
  }

  test('classy: consumer frontmatter still overrides presentation (consumer surface)', async () => {
    // The mini fixture has no consumer pricing page: resolved.pricing comes
    // from the site seed; hero copy proves the template-default path.
    const pages = await buildWith({ ...miniData, payment: CATALOG });
    const html = pages.get('/pricing');
    assert.ok(html.includes('The right plans,'), 'template hero default');
    assert.ok(html.includes('for the right price'), 'template hero accent default');
  });

  // /pricing renders its FAQ head INLINE (the aside embeds the bespoke guarantee
  // object), so the inline call must forward headline_accent: else the faqs copy
  // that renders whole through marketing/faq on /contact loses its tail here,
  // and one brand needs two spellings of one thing.
  test('the pricing FAQ head forwards headline_accent, same data shape as /contact', async () => {
    const tmp = mkTmp('omega-faq-accent-');
    const consumerDir = path.join(tmp, 'src');
    fs.mkdirSync(path.join(consumerDir, 'pages'), { recursive: true });
    fs.writeFileSync(
      path.join(consumerDir, 'src.11tydata.json'),
      JSON.stringify({ faqs: { headline: 'Billing,', headline_accent: 'in plain words' } }),
    );
    fs.writeFileSync(
      path.join(consumerDir, 'pages', 'pricing.md'),
      ['---', 'layout: blueprint/pricing', 'permalink: /pricing', '---', ''].join('\n'),
    );

    const pages = await buildSite(consumerDir, { ...bareData, payment: inDollars(CATALOG) }, {}, 'pricing-faq-accent');
    const html = pages.get('/pricing');
    assert.ok(html.includes('Billing,'), 'the brand headline reaches the inline head');
    assert.ok(html.includes('<em>in plain words</em>'), 'and so does its accent, on the shared <em> mechanism');
  });

  // The cards band is the SHELL's, not the consumer page's, so a skip there
  // ships on every brand on the blueprint: an h1 followed straight by the h3
  // card names with no h2 between them.
  test('the pricing shell never skips a heading level (h1 → h3)', async () => {
    const pages = await buildWith({ ...miniData, payment: CATALOG });
    const levels = headingLevels(pages.get('/pricing'));

    assert.strictEqual(levels[0], 1, 'the page opens on its single h1');
    assert.strictEqual(levels[1], 2, 'the cards band carries an h2 under it');
    levels.forEach((level, i) => {
      if (i === 0) return;
      assert.ok(level <= levels[i - 1] + 1, `heading ${i} (h${level}) does not skip past h${levels[i - 1]}`);
    });

    const html = pages.get('/pricing');
    assert.ok(/<h2 class="visually-hidden">/.test(html), 'the band heading is visually hidden: the design is unchanged');
  });

  test('the trial FAQ derives from the catalog: a 14-day trial states 14 days', async () => {
    const pages = await buildWith({ ...miniData, payment: CATALOG });
    const html = pages.get('/pricing');

    assert.ok(html.includes('Is there a free trial?'), 'the trial FAQ renders for a catalog that has one');
    assert.ok(/14-day free trial/.test(html), 'and states the catalog\'s real number');
    assert.ok(!/\d+-day money-back guarantee/.test(html), 'no invented money-back guarantee anywhere');
    assert.ok(!html.includes('What is your refund policy?'), 'no invented refund policy in the framework defaults');

    // The FAQ aside's decorative twins are the same claim in chrome: a refund
    // promise the framework cannot make for a brand.
    assert.ok(!/money-back guarantee/i.test(html), 'no money-back chip in the FAQ aside');
    assert.ok(!/refunded/i.test(html), 'no refund fragment in the FAQ aside');
    // What the framework DOES know still ships: the plan-switch route prorates.
    assert.ok(html.includes('prorated'), 'the proration behavior is real product copy and stays');
  });

  test('a catalog with no trial renders no trial copy at all', async () => {
    const pages = await buildWith({ ...miniData, payment: NO_TRIAL });
    const html = pages.get('/pricing');

    assert.ok(!html.includes('Is there a free trial?'), 'no trial in the catalog → no trial FAQ');
    assert.ok(!/free trial/i.test(html), 'and no trial claim anywhere on the page');
    assert.ok(html.includes('Can I cancel at any time?'), 'the honest defaults still ship');

    const schema = JSON.parse(html.match(/<script id="omega-schema-faq-page"[^>]*>([\s\S]*?)<\/script>/)[1]);
    assert.ok(schema.mainEntity.every((entry) => entry.acceptedAnswer.text.trim() !== ''), 'the FAQPage schema carries no empty answers');
  });

  test('composePricing: the universal trial number needs unanimity among paid plans', () => {
    assert.strictEqual(composePricing(MIXED_TRIALS).trialDays, 0, 'paid plans disagreeing → no number the page can speak');
    assert.strictEqual(composePricing(UNIFORM_TRIALS).trialDays, 14, 'every paid plan on 14 days → 14');
    assert.strictEqual(composePricing(CATALOG, FEATURES).trialDays, 14, 'a free plan carries no trial to disagree with: the paid plans decide');
    assert.strictEqual(composePricing(NO_TRIAL).trialDays, 0, 'no trial anywhere → 0');
  });

  test('a mixed-trial catalog claims no universal trial', async () => {
    const pages = await buildWith({ ...miniData, payment: MIXED_TRIALS });
    const html = pages.get('/pricing');

    assert.ok(!html.includes('Is there a free trial?'), 'paid plans disagree → no trial FAQ');
    assert.ok(!/\d+-day free trial/.test(html), 'and no universal trial claim anywhere');
    // The per-plan truth is untouched: the plan that HAS a trial still says so.
    assert.ok(html.includes('Get free trial'), 'the trialing plan keeps its own CTA');

    const uniform = await buildWith({ ...miniData, payment: UNIFORM_TRIALS }, {}, 'pricing-uniform-trial');
    const uniformHtml = uniform.get('/pricing');
    assert.ok(uniformHtml.includes('Is there a free trial?'), 'a catalog that agrees keeps the FAQ');
    assert.ok(/14-day free trial/.test(uniformHtml), 'and states the shared number');
  });

  test('an enterprise-only catalog never skips a heading level', async () => {
    const pages = await buildWith({ ...miniData, payment: ENTERPRISE_ONLY }, {}, 'pricing-enterprise-only');
    const html = pages.get('/pricing');
    const levels = headingLevels(html);

    assert.ok(html.includes('omega-band--enterprise'), 'the enterprise row is the only band on the page');
    assert.strictEqual(levels[0], 1, 'the page opens on its single h1');
    assert.strictEqual(levels[1], 2, 'the enterprise band carries an h2 under it');
    levels.forEach((level, i) => {
      if (i === 0) return;
      assert.ok(level <= levels[i - 1] + 1, `heading ${i} (h${level}) does not skip past h${levels[i - 1]}`);
    });
  });

  test('composePricing: a hidden product leaves every rendered lane', () => {
    const pricing = composePricing(HIDDEN_QA);

    assert.deepStrictEqual(pricing.plans.map((plan) => plan.id), ['basic', 'premium'], 'not a plan card');
    assert.ok(!pricing.comparison.features.some((feature) => feature.id === 'proofs'), 'nor a comparison row');
    assert.strictEqual(pricing.trialDays, 14, 'nor a vote on the universal trial number (a trial-free QA tier would zero it)');

    const hiddenOneTime = composePricing({
      products: [...CATALOG.products, { id: 'qa-pack', name: 'QA Pack', type: 'one-time', hidden: true, unitAmount: { once: 500 } }],
    });
    assert.deepStrictEqual(hiddenOneTime.oneTime.map((product) => product.id), ['launch-kit'], 'nor a one-time card');

    const hiddenEnterprise = composePricing({
      products: [...CATALOG.products, { id: 'qa-terms', name: 'QA Terms', type: 'subscription', enterprise: true, hidden: true }],
    });
    assert.strictEqual(hiddenEnterprise.enterprise, null, 'nor the enterprise row');

    assert.strictEqual(composePricing({ products: [{ id: 'proof-press', name: 'Proof Press', type: 'subscription', hidden: true, unitAmount: { monthly: 500 } }] }), null, 'a catalog of nothing but hidden products renders the honest empty state');
  });

  test("`omega build`'s empty-catalog warning counts the VISIBLE catalog", () => {
    assert.strictEqual(catalogWarning(CATALOG), null, 'a catalog with cards warns about nothing');
    assert.strictEqual(catalogWarning(HIDDEN_QA), null, 'nor does one that merely CONTAINS a hidden product');

    // The page renders #pricing-empty here, so the build must say so, and say
    // WHICH config state it is, or the reader hunts a catalog that is not bare.
    const allHidden = catalogWarning({
      products: [
        { id: 'proof-press', name: 'Proof Press', type: 'subscription', hidden: true, unitAmount: { monthly: 500 } },
        { id: 'qa-pack', name: 'QA Pack', type: 'one-time', hidden: true, unitAmount: { once: 500 } },
      ],
    });
    assert.match(allHidden, /lists 2 products, every one marked hidden/, 'an all-hidden catalog warns, named for what it is');
    assert.match(allHidden, /empty state/, 'and says what the page renders');
    assert.match(catalogWarning({ products: [{ id: 'proof-press', name: 'Proof Press', type: 'subscription', hidden: true }] }), /lists 1 product, every one marked hidden/, 'one hidden product is a product, not products');

    assert.match(catalogWarning({ products: [] }), /payment\.products is empty/, 'a bare catalog keeps its own wording');
    assert.match(catalogWarning(undefined), /payment\.products is empty/, 'and so does a missing payment section');
  });

  test('classy: a hidden product never reaches the pricing page', async () => {
    const pages = await buildWith({ ...miniData, payment: HIDDEN_QA });
    const html = pages.get('/pricing');
    // The claim is about what the page RENDERS: the config the browser reads is
    // the run's ONE `build.js` snapshot, never an inline blob on the page,
    // so the markup is read with its scripts stripped and the catalog is read out
    // of the snapshot the chrome loads.
    const markup = html.replace(/<script[\s\S]*?<\/script>/g, '');
    const products = readBuildJson(pages).config.payment.products;

    assert.ok(!markup.includes('Proof Press'), 'the hidden product name is nowhere on the page');
    assert.ok(!markup.includes('test prints, pulled immediately'), 'nor its tagline');
    assert.ok(!markup.includes('data-plan-id="proof-press"'), 'and it has no checkout button');
    assert.ok(markup.includes('data-plan-id="premium"'), 'the visible catalog still renders');
    // The snapshot keeps the WHOLE catalog, hidden products included: checkout
    // resolves one by id, so the client needs it even though no card renders it.
    assert.ok(products.some((product) => product.id === 'proof-press'), 'while the client still resolves it by id');
    assert.ok(!html.includes('"id":"proof-press"'), 'and the page bakes no second copy of the catalog');
  });
});
