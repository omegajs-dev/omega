/**
 * The change-plan MODAL (`core/js/pages/dashboard/account/sections/
 * billing.js`): what the switcher renders and what it refuses to offer. ONE
 * cadence toggle at the top, ONE card per plan, the price following the toggle.
 * The same product at ANOTHER cadence stays selectable, because a cadence
 * switch is a real switch.
 *
 * The styles are read off the real compiled sheets. The rest runs the REAL section
 * in a page over the real modal, under the theme's real Bootstrap and the real
 * motion engine, clicked as a visitor clicks it.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, happensWithin, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const sass = require('sass');
const { CORE_DIR, THEMES_DIR } = require('../../../lib/web-target.js');
const { billingPage, paidAccount, refusal, MONTH_FROM_NOW } = require('../../../lib/billing-page.js');

const wait = { timeout: SPAWN_TIMEOUT };
const PLAN = 'POST /omega/payments/plan';

const ACCOUNT_STYLES = path.join(CORE_DIR, 'css', 'pages', 'dashboard', 'account', 'index.scss');
const SWITCHER_PAGE = path.join(__dirname, '..', '..', '..', 'lib', 'page', 'plan-switcher.js');

// The FEATURES CATALOG: every feature DEFINED once (name, icon, definition,
// and a `usage` block on the counted ones) in the order every surface renders it.
const FEATURE_CATALOG = {
  requests: { name: 'API requests', definition: 'Calls you can make to the API each month.', usage: {} },
  seats: { name: 'Team seats', usage: { pace: false } },
  support: { name: 'Priority support' },
  history: { name: 'History', usage: { pace: false } },
  exports: { name: 'Scheduled exports' },
  sso: { name: 'Single sign-on' },
  domain: { name: 'Custom domain' },
};

// A catalog shaped exactly like `payment.products`: each product names ONLY its
// value: a number on a counted feature (-1 unlimited), true/a string on a perk.
// Premium names FIVE features on purpose: the switcher shows four.
const PAYMENT_CONFIG = {
  currency: 'USD',
  products: [
    { id: 'basic', name: 'Basic', type: 'subscription' },
    {
      id: 'premium',
      name: 'Premium',
      type: 'subscription',
      unitAmount: { monthly: 1000, annually: 10000 },
      features: { requests: 1000, seats: 3, support: true, history: -1, exports: true },
    },
    {
      id: 'pro',
      name: 'Pro',
      type: 'subscription',
      unitAmount: { monthly: 2500, annually: 25000 },
      features: { requests: -1 },
    },
    { id: 'credits', name: 'Credits', type: 'one-time', unitAmount: { once: 500 } },
  ],
};

// The catalog of a brand that sells exactly one plan at exactly one cadence.
const SINGLE_PLAN_CONFIG = {
  currency: 'USD',
  products: [
    { id: 'basic', name: 'Basic', type: 'subscription' },
    { id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { monthly: 1000 } },
  ],
};

// What the pricing page's "Switch to this plan" button opens the billing tab with.
const FROM_PRICING = '?product=pro&frequency=annually';

/** The billing tab on `account`, with the handles that read the modal, flip its toggle and click a card. */
async function switcherPage(account, payment = PAYMENT_CONFIG, options = {}) {
  const { call, page, requests } = await billingPage(account, {
    payment,
    config: { features: FEATURE_CATALOG },
    modules: { switcher: SWITCHER_PAGE },
    ...options,
  });

  return {
    page,
    requests,
    read: () => call(({ switcher }) => switcher.read()),
    send: () => call(({ switcher }) => { switcher.send(); }),
    form: () => call(({ switcher }) => switcher.form()),
    /** Flip the cadence; `stale` is how many of the tooltips it replaced are still alive. */
    flip: (cadence) => call(({ switcher }, frequency) => {
      const stale = switcher.flip(frequency);
      return { ...switcher.read(), stale };
    }, cadence),
    clickCard: (productId, area) => call(async ({ switcher }, id, part) => {
      await switcher.clickCard(id, part);
      return switcher.read();
    }, productId, area),
    open: () => call(async ({ switcher }) => {
      await switcher.open();
      return switcher.read();
    }),
    // The account page hands the billing tab its onShow the moment the section
    // stops being hidden, the only moment a modal can open at all.
    show: () => call(async ({ billing, switcher }) => {
      await billing.show();
      return switcher.read();
    }),
  };
}

/** The modal, opened off the card's own button; `routes` are the backend's answers, a change of plan taken unless they say otherwise. */
async function openSwitcher(account, payment, routes = { [PLAN]: { json: {} } }) {
  const page = await switcherPage(account, payment, { routes });

  return { ...page, view: await page.open() };
}

const find = (view, productId) => view.cards.find((card) => card.productId === productId);

/** Every compiled rule whose selector mentions `needle`, as { selector, body }. */
function rulesFor(css, needle) {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map((match) => ({ selector: match[1].trim(), body: match[2] }))
    .filter((rule) => rule.selector.includes(needle));
}

// The packaged themes, all three, as the vocabulary guard names them.
const THEMES = ['classy', 'newsflash', 'neobrutalism'];

// One declaration only that theme's own toggle dressing carries: the classy
// FLOOR ships in every main bundle, so "a rule exists" proves nothing.
const TOGGLE_SKIN = {
  classy: /background:\s*var\(--omega-surface\)/,
  newsflash: /border:\s*var\(--nf-border\)/,
  neobrutalism: /background:\s*var\(--nb-surface\)/,
};

// Bootstrap's own segment neutraliser: it resets a `.btn-check`-paired label to
// its RESTING colours on hover, and a page's sheet that loads a whole theme repeats
// it after the main bundle. Any hover a theme paints on the toggle has to out-specify it.
const BOOTSTRAP_HOVER = '.btn-check + .btn:hover';

/**
 * The class-column of a selector's specificity: classes, attributes and
 * pseudo-classes. Enough for this comparison: every selector involved is plain
 * (no ids, no `:not()`, no elements).
 *
 * @param {string} selector - a compiled selector
 * @returns {number} how many class-column tokens it carries
 */
function classWeight(selector) {
  return (selector.match(/\.[\w-]+|\[[^\]]+\]|(?<!:):[\w-]+/g) || []).length;
}

describe('billing-plan-switcher', () => {
  test('plan switcher: the current card reads DISABLED: a muted well, never the accent highlight', () => {
    // The accent says SELECTED, which is the one thing the plan in force is not:
    // it is the single card a click cannot reach. So it paints the neutral
    // tokens and fades its own content, and the accent stays with the cards that
    // still answer.
    const css = sass.compile(ACCOUNT_STYLES, { logger: { warn: () => {}, debug: () => {} } }).css;
    const rules = rulesFor(css, '.omega-plan-card--current');
    const card = rules.find((rule) => rule.selector.endsWith('.omega-plan-card--current'));

    assert.ok(card, 'the current card still has styles of its own');
    assert.match(card.body, /background:\s*var\(--omega-surface-2\)/, 'it sits in the muted well');
    assert.match(card.body, /border-color:\s*var\(--omega-line-strong\)/, 'edged by the neutral line, not the accent');
    assert.ok(rules.every((rule) => !rule.body.includes('--omega-accent')), 'nothing accent-coloured survives on the card that cannot be picked');

    // The fade is the second half of the disabled reading, and it stops short
    // of the badge, the one thing on the card that must stay crisp.
    const faded = rules.filter((rule) => /opacity:\s*0\./.test(rule.body));
    assert.ok(faded.length > 0, 'the current card dims its content');
    assert.ok(faded.every((rule) => !rule.selector.includes('__badge') && !rule.selector.includes('__head')), 'the "Current plan" badge is excluded from the fade');

    // The other cards are untouched: picked still rides ink, focus still rings
    // the accent.
    const checked = rulesFor(css, '.btn-check:checked + .omega-plan-card')[0];
    const focused = rulesFor(css, '.btn-check:focus-visible + .omega-plan-card')[0];

    assert.match(checked.body, /border-color:\s*var\(--omega-ink\)/, 'the card you picked still reads as picked');
    assert.match(focused.body, /outline:\s*2px solid var\(--omega-accent\)/, 'and the focus ring is still the accent');
  });

  test('plan switcher: the whole card is the pointer, except the one that cannot be picked', () => {
    // The click handler makes the WHOLE card selectable, so the pointer covers
    // the card itself, features and padding too, not just the head (a <label>).
    // The current plan, the one card a click cannot reach, keeps the default
    // arrow.
    const css = sass.compile(ACCOUNT_STYLES, { logger: { warn: () => {}, debug: () => {} } }).css;

    const card = rulesFor(css, '.omega-plan-card').find((rule) => rule.selector.endsWith('.omega-plan-card'));
    assert.match(card.body, /cursor:\s*pointer/, 'the whole selectable card affords the click');

    const current = rulesFor(css, '.omega-plan-card--current').find((rule) => rule.selector.endsWith('.omega-plan-card--current'));
    assert.match(current.body, /cursor:\s*default/, 'the locked current plan is not a click target, and does not pretend to be');

    // A feature's hover explanation owns its own click, and its own cursor: the
    // bullets wear `cursor-help` (the pricing page's utility, universal to every
    // theme), which the card's pointer cannot take from them.
    const utilities = sass.compile(
      path.join(THEMES_DIR, 'bootstrap', 'overrides', '_cursor-utilities.scss'),
      { logger: { warn: () => {}, debug: () => {} } },
    ).css;
    assert.match(rulesFor(utilities, '.cursor-help')[0].body, /cursor:\s*help\s*!important/, 'the tooltip trigger keeps the help cursor');

    // `cursor` INHERITS, so the pointer covers the card's whole surface unless a
    // rule takes it back from a child. Nothing in this sheet may: the one
    // legitimate exception (the tooltip trigger) lives in the shared utility
    // above, not here.
    const takesTheCursorBack = rulesFor(css, 'cursor')
      .concat(rulesFor(css, '.omega-plan-card'))
      .filter((rule) => /cursor\s*:/.test(rule.body))
      .filter((rule) => !/\.omega-plan-card(--current)?$/.test(rule.selector));

    assert.deepStrictEqual(takesTheCursorBack.map((rule) => rule.selector), [], 'no child of the plan card sets a cursor of its own: the card and its --current modifier are the only two rules');
  });

  test('plan switcher: nothing floats over the card and eats the affordance', () => {
    // Bootstrap appends a shown tooltip to `document.body`, above the hovered
    // bullet, where it inherits none of the card's cursor and swallows the click.
    // A hover/focus tooltip is decoration and holds nothing interactive, so it is
    // inert framework-wide: one home, every surface.
    const css = sass.compile(
      path.join(CORE_DIR, 'css', 'core', '_utilities.scss'),
      { logger: { warn: () => {}, debug: () => {} } },
    ).css;

    const tooltip = rulesFor(css, '.tooltip').find((rule) => rule.selector === '.tooltip');

    assert.ok(tooltip, 'the framework says something about tooltips at all');
    assert.match(tooltip.body, /pointer-events:\s*none/, 'a tooltip is never a surface: it takes no pointer, so the card keeps its own');

    // Popovers CAN hold interactive content: the rule must not have reached them.
    assert.deepStrictEqual(rulesFor(css, '.popover').map((rule) => rule.selector), [], 'popovers keep their events');
  });

  test('plan switcher: the cadence toggle is skinned in the MAIN bundle: the modal wears what the pricing page wears', () => {
    // The modal builds the pricing page's own `omega-billing-toggle` markup, so
    // the two are the same control, and the account page never loads a theme's
    // pricing page sheet. The skin belongs to the component, so it belongs to the
    // main bundle: every surface that renders the toggle loads that.
    for (const theme of THEMES) {
      const themeRoot = path.join(THEMES_DIR, theme);
      const compile = (entry) => sass.compile(entry, {
        loadPaths: [themeRoot],
        quietDeps: true,
        silenceDeprecations: ['import', 'global-builtin', 'color-functions', 'legacy-js-api'],
        logger: { warn: () => {}, debug: () => {} },
      }).css;

      const mainCss = compile(path.join(themeRoot, '_theme.scss'));
      const main = rulesFor(mainCss, '.omega-billing-toggle');
      const base = main.find((rule) => rule.selector.endsWith('.omega-billing-toggle'));

      assert.ok(base, `${theme}: the main bundle carries the toggle`);
      assert.match(main.filter((rule) => rule.selector.endsWith('.omega-billing-toggle')).at(-1).body, TOGGLE_SKIN[theme], `${theme}: the theme's OWN dressing lands in the main bundle, last, after the classy floor`);

      // A page's sheet that loads a whole theme repeats Bootstrap AFTER the main bundle,
      // so a toggle hover that only TIES the neutraliser loses there and the segments go
      // dead under the pointer. Out-specifying it is what makes every surface behave the
      // same.
      assert.ok(rulesFor(mainCss, BOOTSTRAP_HOVER).some((rule) => rule.selector === BOOTSTRAP_HOVER), `${theme}: Bootstrap's segment neutraliser is in the bundle: it is the rule to beat`);

      for (const rule of main.filter((candidate) => candidate.selector.endsWith(':hover'))) {
        assert.ok(classWeight(rule.selector) > classWeight(BOOTSTRAP_HOVER), `${theme}: "${rule.selector}" must out-specify "${BOOTSTRAP_HOVER}", which a page's sheet that loads a whole theme repeats after it`);
      }

      // And nothing of it is left behind on the pricing page, where only that
      // page would have got it.
      const pageSheet = path.join(themeRoot, 'css', 'pages', 'pricing', 'index.scss');
      if (fs.existsSync(pageSheet)) {
        assert.deepStrictEqual(rulesFor(compile(pageSheet), '.omega-billing-toggle').map((rule) => rule.selector), [], `${theme}: no toggle rule may be page-scoped: the account page never loads that sheet`);
      }
    }
  });

  test('plan switcher: one card per plan, priced at the cadence the toggle is on', async () => {
    const { view, flip } = await openSwitcher(paidAccount());

    assert.deepStrictEqual(view.cards.map((card) => card.productId), ['premium', 'pro'], 'One card per subscription plan: the one-time product and basic are not switch targets');
    assert.strictEqual(find(view, 'premium').price, '$10.00 / month', 'The card is priced at the toggled cadence');
    assert.strictEqual(find(view, 'pro').price, '$25.00 / month');

    // Flipping the toggle re-prices every card in place: one card per plan,
    // never a row per plan and cadence.
    const annual = await flip('annually');

    assert.deepStrictEqual(annual.cards.map((card) => card.productId), ['premium', 'pro'], 'Still one card per plan');
    assert.strictEqual(find(annual, 'premium').price, '$100.00 / year', 'Premium re-prices to its annual price');
    assert.strictEqual(find(annual, 'pro').price, '$250.00 / year', 'Pro re-prices to its annual price');
    assert.strictEqual(find(annual, 'premium').frequency, 'annually', 'The card submits the toggled cadence');
  });

  test('plan switcher: the toggle opens on the account\'s own cadence and tags the real annual saving', async () => {
    const { cadence: monthly } = (await openSwitcher(paidAccount())).view;

    assert.strictEqual(monthly.hidden, false, 'A brand selling both cadences gets the toggle');
    assert.deepStrictEqual(monthly.segments.map((segment) => segment.frequency), ['monthly', 'annually'], 'Monthly then Annually, the cadences the catalog actually sells');
    assert.deepStrictEqual(monthly.segments.map((segment) => segment.checked), [true, false], 'A monthly subscriber opens on Monthly');

    // $100/yr against 12 x $10 is a real 17%: computed from the catalog, never
    // a decorative number.
    assert.strictEqual(monthly.segments[1].label, 'Annually Save 17%', 'The annual segment carries the saving it really offers');

    // Annual pricing that does not beat twelve months of monthly earns no tag.
    const { cadence: annual } = (await openSwitcher(paidAccount({ payment: { frequency: 'annually', unitAmount: 10000, currency: 'USD', provider: 'stripe', resourceId: 'sub_live_premium' } }), {
      currency: 'USD',
      products: [{ id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { monthly: 1000, annually: 12000 } }],
    })).view;
    assert.deepStrictEqual(annual.segments.map((segment) => segment.checked), [false, true], 'An annual subscriber opens on Annually');
    assert.strictEqual(annual.segments[1].label, 'Annually', 'No real saving, no Save tag');
  });

  test('plan switcher: the current plan is greyed out and locked at its own cadence, selectable at the other', async () => {
    const { view, flip } = await openSwitcher(paidAccount());

    const current = find(view, 'premium');
    assert.strictEqual(current.disabled, true, 'The plan the account is on must not be selectable');
    assert.strictEqual(current.badge, 'Current plan', 'The current plan is marked with TEXT, never colour alone');
    assert.strictEqual(current.greyed, true, 'and carries the modifier that greys it out, not just another row');
    assert.strictEqual(find(view, 'pro').disabled, false, 'Another product stays selectable');

    // Cadence switching is a supported move: the guard keys on product AND
    // frequency, exactly like the backend's.
    const annual = await flip('annually');
    assert.strictEqual(find(annual, 'premium').disabled, false, 'The same product at another cadence stays selectable');
    assert.strictEqual(find(annual, 'premium').badge, null, 'and is not the plan in force');
  });

  test('plan switcher: an unrecorded frequency locks the current product at BOTH cadences', async () => {
    // A subscription whose `payment.frequency` was never recorded must not slip
    // past an exact-pair filter into a Studio to Studio offer: with nothing to
    // match on, the product id alone decides.
    const { view, flip } = await openSwitcher(paidAccount({ payment: { unitAmount: 1000, currency: 'USD', provider: 'test', resourceId: 'sub_test_premium' } }));

    assert.strictEqual(view.cadence.segments[0].checked, true, 'With no cadence on record the toggle opens on Monthly');
    assert.strictEqual(find(view, 'premium').disabled, true, 'No recorded frequency: the monthly card is conservative');
    assert.strictEqual(find(view, 'premium').badge, 'Current plan', 'and reads as the current plan');
    assert.strictEqual(find(view, 'pro').disabled, false, 'Another product is unaffected');

    const annual = await flip('annually');
    assert.strictEqual(find(annual, 'premium').disabled, true, 'No recorded frequency: the annual card is conservative too');
    assert.strictEqual(find(annual, 'premium').badge, 'Current plan', 'Both cadences of the current product read as the current plan');
    assert.strictEqual(find(annual, 'pro').disabled, false, 'Another product is unaffected at either cadence');
  });

  test('plan switcher: features render the pricing page\'s way: green check, catalog value, hover explanation', async () => {
    const { view } = await openSwitcher(paidAccount());
    const premium = find(view, 'premium');

    // The catalog is the only home of this copy: values resolve from the feature
    // itself or the product's limits, -1 renders as unlimited, and the list stops
    // at four bullets even though Premium declares five.
    assert.deepStrictEqual(premium.features, ['1,000 API requests', '3 Team seats', 'Priority support', 'Unlimited History'], 'Premium shows its first four features, values resolved');
    assert.strictEqual(premium.checks, premium.features.length, 'Every bullet carries the pricing card\'s green check');

    // The pricing page's mechanism, not a second one: the feature NAME is the
    // dotted-underlined hover target and the definition is its tooltip title.
    const hover = { name: 'API requests', title: 'Calls you can make to the API each month.', classes: 'text-decoration-underline text-decoration-dotted cursor-help' };
    assert.deepStrictEqual(premium.hovers, [hover], 'The feature with a definition is hoverable; the ones without stay plain text');

    // Hover text is hover text: a screen reader gets it in words too.
    assert.strictEqual(premium.spoken.length, 1, 'one explanation is programmatically associated, not hover-only');
    assert.match(premium.spoken[0], /Calls you can make to the API each month\.$/);

    // A definition authored on ONE product's copy of a feature explains every
    // other copy, exactly as the pricing composer backfills them.
    const pro = find(view, 'pro');
    assert.deepStrictEqual(pro.features, ['Unlimited API requests'], 'Pro reads its unlimited request limit off the catalog');
    assert.deepStrictEqual(pro.hovers, [hover],'Pro\'s copy of the feature inherits the definition authored on Premium');
  });

  test('plan switcher: the whole card picks it, minus the parts that own their own clicks', async () => {
    // The card head is a thin strip; the feature list and the padding around it
    // are most of the card, and must pick it too (worst on touch, where the head
    // is the hardest part to hit).
    const { clickCard, flip } = await openSwitcher(paidAccount());

    // A feature's hover explanation belongs to the tooltip: a click there is
    // someone reading, not choosing.
    const read = await clickCard('pro', 'tooltip');
    assert.strictEqual(read.selection, null, 'Clicking a feature explanation must not pick the card');

    // The label is the browser's own job; picking it up again would fire a
    // second change event for one click.
    const labelled = await clickCard('pro', 'head');
    assert.deepStrictEqual(labelled.selection, { productId: 'pro', frequency: 'monthly' }, 'The label click picks the card');
    assert.strictEqual(labelled.changes, 1, 'and stays the browser\'s: one click, one change');

    const annual = await flip('annually');
    assert.strictEqual(annual.selection, null, 'a re-priced list has no pick');

    const picked = await clickCard('pro', 'features');
    assert.deepStrictEqual(picked.selection, { productId: 'pro', frequency: 'annually' }, 'Clicking the feature list picks the card');
    assert.strictEqual(picked.changes, 2, 'announced once, exactly as the radio would');

    const padded = await clickCard('premium', 'padding');
    assert.deepStrictEqual(padded.selection, { productId: 'premium', frequency: 'annually' }, 'and so does the padding around it');
  });

  test('plan switcher: the locked current plan cannot steal the pick', async () => {
    const { clickCard } = await openSwitcher(paidAccount());

    await clickCard('pro', 'features');

    assert.deepStrictEqual((await clickCard('premium', 'features')).selection, { productId: 'pro', frequency: 'monthly' }, 'the plan in force is locked: its card is not a target either');
  });

  test('plan switcher: a feature value only prints when it says something', async () => {
    // `true` means "included", which the check already says, and `''` says
    // nothing either, so neither prints itself ("false Priority support").
    // `false` is not a promise at all: the tier omits the row.
    const { view } = await openSwitcher(paidAccount(), {
      currency: 'USD',
      products: [
        { id: 'basic', name: 'Basic', type: 'subscription' },
        {
          id: 'premium',
          name: 'Premium',
          type: 'subscription',
          unitAmount: { monthly: 1000, annually: 10000 },
          features: { seats: 0, support: true, sso: false, domain: '' },
        },
      ],
    });

    assert.deepStrictEqual(find(view, 'premium').features, ['0 Team seats', 'Priority support', 'Custom domain'], 'a number prints (zero included), true/empty print nothing of themselves, false omits the row entirely');
  });

  test('plan switcher: re-pricing retires the tooltips it replaces', async () => {
    // Bootstrap keeps one instance per element and never learns the element is
    // gone: without a dispose pass, every cadence flip leaves a full set of
    // tooltips bound to nodes already gone from the page.
    const { view, flip } = await openSwitcher(paidAccount());
    assert.ok(view.tooltips > 0, 'the bullets really do carry tooltips');

    for (const cadence of ['annually', 'monthly']) {
      const { tooltips, stale } = await flip(cadence);

      assert.strictEqual(tooltips, view.tooltips, `${cadence}: the fresh bullets carry theirs`);
      assert.strictEqual(stale, 0, `${cadence}: and none of the replaced ones is left alive`);
    }
  });

  test('plan switcher: a one-plan brand says why nothing is pickable, and has no cadence to toggle', async () => {
    // A brand selling a single plan at a single cadence renders one locked card.
    // Alone, that is a mystery: the sentence is the explanation, and a toggle
    // with one side is not a toggle.
    const { view } = await openSwitcher(paidAccount(), SINGLE_PLAN_CONFIG);

    assert.strictEqual(view.cards.length, 1, 'The one plan the brand sells still renders');
    assert.strictEqual(view.cards[0].disabled, true, 'It is the current plan, so it is not selectable');
    assert.match(view.text, /no other plans to switch to/i, 'The list carries the sentence that explains the dead end');
    assert.deepStrictEqual(view.cadence, { hidden: true, label: null, thumbs: 0, segments: [] }, 'One cadence on sale: no toggle, and the empty container is hidden, so it holds no gap either');
  });

  test('plan switcher: every card is named and described, the locked one included, and the toggle names itself', async () => {
    // Accessibility floor: the radio's name comes from its own label (the current
    // plan's included), and the feature bullets, outside the label because a list
    // is not phrasing content, are wired with aria-describedby.
    const { view } = await openSwitcher(paidAccount());

    assert.deepStrictEqual(view.cards.map(({ productId, disabled }) => ({ productId, disabled })), [{ productId: 'premium', disabled: true }, { productId: 'pro', disabled: false }]);
    for (const card of view.cards) {
      assert.strictEqual(card.named, true, `${card.productId}: the label must name its own radio`);
      assert.strictEqual(card.described, true, `${card.productId}: the radio must point at its feature list`);
      assert.ok(card.features.length > 0, `${card.productId}: the description has content`);
    }

    // The toggle is a labelled group of real radios, each named by its own label.
    assert.strictEqual(view.cadence.label, 'Billing cadence', 'The cadence control names itself');
    assert.deepStrictEqual(view.cadence.segments.map(({ label }) => label.split(' ')[0]), ['Monthly', 'Annually'], 'each segment\'s label names its own radio');

    // The gliding thumb is the pricing page's own control: the motion engine adopts
    // the toggle the modal has just rendered, and gives it exactly one.
    assert.strictEqual(view.cadence.thumbs, 1, 'the toggle glides like the pricing page\'s');
  });

  test('plan switcher: with no plan picked, "Pick a plan" stands under the choices and nothing is asked of the backend', async (t) => {
    const { send, form, requests } = await openSwitcher(paidAccount());

    await send();

    await t.waitFor(async () => assert.strictEqual((await form()).error, 'Pick a plan'), wait);
    assert.deepStrictEqual(requests(PLAN), []);
  });

  test('plan switcher: the picked plan is asked for once, at the cadence the toggle is on, and the dialog closes', async (t) => {
    const { flip, clickCard, send, read, requests } = await openSwitcher(paidAccount());
    await flip('annually');
    await clickCard('pro', 'head');

    await send();

    await t.waitFor(async () => assert.strictEqual((await read()).open, false), wait);
    assert.deepStrictEqual(requests(PLAN).map(({ body: { productId, frequency } }) => ({ productId, frequency })), [{ productId: 'pro', frequency: 'annually' }]);
  });

  // A change is charged at once, and Enter on a radio sends the form it is in
  test('plan switcher: Enter on a picked plan sends nothing, and the button sends once', async (t) => {
    const { page, clickCard, send, read, requests } = await openSwitcher(paidAccount());
    await clickCard('pro', 'head');

    await page.focus('#change-plan-options input[value="pro"]');
    await page.keyboard.press('Enter');
    assert.strictEqual(await happensWithin(t, () => assert.strictEqual(requests(PLAN).length, 1), { timeout: 750, interval: 50 }), false);

    await send();
    await t.waitFor(async () => assert.strictEqual((await read()).open, false), wait);
    assert.strictEqual(requests(PLAN).length, 1);
  });

  test('plan switcher: a change the backend refuses leaves the dialog open on the same pick, the plan the person is on still not to be picked', async (t) => {
    const { clickCard, send, form, read, requests } = await openSwitcher(paidAccount(), PAYMENT_CONFIG, { [PLAN]: refusal('card-declined', 'Your card was declined') });
    await clickCard('pro', 'head');

    await send();

    await t.waitFor(async () => {
      assert.strictEqual(requests(PLAN).length, 1);
      assert.strictEqual((await form()).state, 'ready');
    }, wait);
    const view = await read();
    assert.strictEqual(view.open, true);
    assert.deepStrictEqual(view.selection, { productId: 'pro', frequency: 'monthly' });
    assert.deepStrictEqual(view.cards.map(({ productId, disabled }) => ({ productId, disabled })), [{ productId: 'premium', disabled: true }, { productId: 'pro', disabled: false }]);
  });

  test('plan switcher: a pricing-page link opens the modal on the plan it named, ready to send', async () => {
    // The pricing page's "Switch to this plan" button lands a subscriber here,
    // never in CHECKOUT (a second purchase for a move that is a proration): this
    // modal, on that plan, at that cadence, one Confirm away.
    const page = await switcherPage(paidAccount(), PAYMENT_CONFIG, { search: FROM_PRICING });
    const view = await page.show();

    assert.strictEqual(view.open, true, 'the modal opens on arrival: no hunting for the Change button');
    assert.deepStrictEqual(view.cadence.segments.filter(({ checked }) => checked).map(({ frequency }) => frequency), ['annually'], 'the toggle is set to the cadence the link asked for, not the account\'s own');
    assert.strictEqual(find(view, 'pro').price, '$250.00 / year', 'so every card is priced at that cadence');
    assert.deepStrictEqual(view.selection, { productId: 'pro', frequency: 'annually' }, 'and the plan the link named is picked, by the same mechanism a card click uses');
  });

  test('plan switcher: the plan-switch params are consumed once, and a plain visit opens no modal', async () => {
    const plain = await (await switcherPage(paidAccount())).show();

    assert.strictEqual(plain.open, false, 'a plain visit to the billing tab opens no modal');
    assert.deepStrictEqual(plain.cards, [], 'and renders no picker behind it');
    assert.strictEqual(plain.url, '/dashboard/account#billing', 'the URL is left alone');

    // Params that survive the visit reopen the modal on every refresh and on every
    // back, over a plan the user may have just declined. Anything else in the query
    // belongs to somebody else and stays put.
    const shared = await (await switcherPage(paidAccount(), PAYMENT_CONFIG, { search: `${FROM_PRICING}&ref=email` })).show();

    assert.strictEqual(shared.open, true);
    assert.strictEqual(shared.url, '/dashboard/account?ref=email#billing', 'only the two params it consumed are struck from the URL');
    assert.strictEqual(shared.entries, plain.entries, 'in place: no second entry to go back through');
  });

  test('plan switcher: a cancelling account lands on the billing tab plainly', async () => {
    // Change is hidden while a cancellation is scheduled (the backend refuses the
    // switch outright, `cancellation-pending`), so a link that opened the modal
    // anyway would offer a move that cannot happen. Undo cancellation is the
    // button that state owns.
    const cancelling = paidAccount({ cancellation: { pending: true, date: { timestampUNIX: MONTH_FROM_NOW } } });
    const view = await (await switcherPage(cancelling, PAYMENT_CONFIG, { search: FROM_PRICING })).show();

    assert.strictEqual(view.open, false, 'the modal stays shut in the one state that cannot switch');
    assert.strictEqual(view.url, '/dashboard/account#billing', 'and the request is still consumed, so a refresh changes nothing');
  });
});
