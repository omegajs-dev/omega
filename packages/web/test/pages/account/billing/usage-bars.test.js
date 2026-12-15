/**
 * The account page's usage cards (`core/js/pages/dashboard/account/sections/billing.js`):
 * what a customer is told about what they have left.
 *  - one card per counted feature the plan prices; a perk draws none;
 *  - the month figure is the headline, warned at half and in danger past 80%;
 *  - a paced feature adds a day row; `pace: false` shows none;
 *  - each counter says when it resets, in local time;
 *  - override credits are in the limit and named in a chip;
 *  - unlimited says "Unlimited"; theme tokens only.
 * The accounts are the usage persona's five states (`USAGE_SPREAD_STATES`, backend `persona-usage.js`).
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { describe, test } = require('@omega.js/web/test');
const { dayShare } = require('../../../../dist/vendor/account/index.js');
const { ACCOUNT_LAYOUT } = require('../../../lib/account-markup.js');
const { billingPage } = require('../../../lib/billing-page.js');

// The FEATURES CATALOG: `saves` is counted and paced (the default), `exports`
// is counted but opted out of pacing, `support` is a perk.
// A catalog `icon` carries the FULL Font Awesome class string, so a
// brand can name any family its set carries: `saves` proves a brand mark.
const FEATURE_CATALOG = {
  saves: { name: 'Saves', icon: 'fa-brands fa-figma', definition: 'Notes you can save each month.', usage: {} },
  exports: { name: 'Exports', icon: 'fa-solid fa-file-export', usage: { pace: false } },
  support: { name: 'Priority support', icon: 'fa-solid fa-headset' },
};

const PAYMENT_CONFIG = {
  currency: 'USD',
  products: [
    { id: 'basic', name: 'Basic', type: 'subscription', prices: {}, features: { saves: 100 } },
    {
      id: 'premium',
      name: 'Premium',
      type: 'subscription',
      prices: { monthly: 10 },
      features: { saves: 3100, exports: 50, support: true },
    },
  ],
};

/** A premium subscriber's stored document with this much used. */
function paidAccount(usage) {
  return {
    subscription: {
      product: { id: 'premium' },
      status: 'active',
      expires: { timestampUNIX: Math.floor(Date.now() / 1000) + 86400 },
    },
    usage: usage,
  };
}

/**
 * The usage cards each account is shown, in order, on one page: each card as its
 * feature's name, its classes, its icon, the words it reads as, and the width its
 * bar is filled to in percent (null with no bar).
 */
async function usageCards(accounts, payment = PAYMENT_CONFIG) {
  const { call } = await billingPage(accounts[0], { payment, config: { features: FEATURE_CATALOG } });

  return call(async ({ billing }, documents, resolved) => {
    const words = ($el) => $el.textContent.replace(/\s+/g, ' ').trim();
    const shown = [];

    for (const stored of documents) {
      await billing.loadAccount(stored, resolved);
      const $container = document.getElementById('usage-metrics-container');

      shown.push({
        text: words($container),
        html: $container.innerHTML,
        // The inline styles, each with the classes it sits on
        styled: [...$container.querySelectorAll('[style]')].map(($el) => ({ classes: [...$el.classList], style: $el.getAttribute('style') })),
        classes: [...$container.querySelectorAll('*')].flatMap(($el) => [...$el.classList]),
        cards: [...$container.querySelectorAll('.omega-usage-card')].map(($card) => {
          const $fill = $card.querySelector('.omega-usage-card__fill');

          return {
            name: words($card.querySelector('.omega-usage-card__name')),
            classes: [...$card.classList],
            icon: $card.querySelector('.omega-usage-card__icon').className,
            text: [...$card.querySelectorAll('span, .omega-usage-card__figure')].map(words).join(' | '),
            fill: $fill ? parseFloat($fill.style.width) : null,
          };
        }),
      });
    }

    return shown;
  }, accounts, payment);
}

/** The one card naming a feature; fails loudly when there is none or several. */
function cardFor({ cards }, name) {
  const found = cards.filter((card) => card.name.startsWith(name));
  assert.strictEqual(found.length, 1, `one usage card for ${name}, among ${cards.map((card) => card.name).join(', ')}`);
  return found[0];
}

// The cron's UTC boundaries, formatted the way the viewer's browser shows them
const nextUtcDay = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
};
const nextUtcMonth = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
};
const dayResetText = () => `Day resets ${nextUtcDay().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`.replace(/\s+/g, ' ');
const monthResetText = () => `Month resets ${nextUtcMonth().toLocaleDateString([], { month: 'short', day: 'numeric' })}`.replace(/\s+/g, ' ');

// The usage persona's five states on `saves` (3,100 a month); `exports` stays
// untouched beside it
const SAVES_LIMIT = 3100;
const PERSONA_STATES = {
  'untouched': { saves: { monthly: 0, daily: 0 } },
  'half spent': { saves: { monthly: 1550, daily: 0 } },
  'day cap hit': { saves: { monthly: 775, daily: dayShare(SAVES_LIMIT) } },
  'month cap hit': { saves: { monthly: 3100, daily: 0 } },
  'override credits': { saves: { monthly: 3100, daily: 0 }, overrides: { saves: 6200 } },
};

describe('billing-usage-bars', () => {
  test('the layout\'s own usage container is the grid the cards lay out in', () => {
    const [container] = fs.readFileSync(ACCOUNT_LAYOUT, 'utf8').match(/<[a-z][a-z0-9]*\b[^>]*\bid="usage-metrics-container"[^>]*>/);

    assert.match(container, /class="[^"]*\bomega-usage-grid\b/);
  });

  test('usage cards: a card per counted feature, named and iconed from the catalog', async () => {
    const [shown] = await usageCards([paidAccount(PERSONA_STATES['untouched'])]);

    assert.strictEqual(shown.cards.length, 2, `saves and exports, never the perk: ${shown.text}`);
    assert.match(cardFor(shown, 'Saves').icon, /^fa-brands fa-figma /, 'the catalog icon, emitted exactly as authored and never re-wrapped by the card');
    assert.match(cardFor(shown, 'Exports').icon, /^fa-solid fa-file-export /);
    assert.ok(!shown.text.includes('Priority support'), 'a perk draws no card');
  });

  test('the month headline, its fill and its tone follow the share used', async () => {
    const [half, spent] = await usageCards([paidAccount(PERSONA_STATES['half spent']), paidAccount(PERSONA_STATES['month cap hit'])]);

    const warned = cardFor(half, 'Saves');
    assert.ok(warned.text.includes('1,550 of 3,100'), `half spent: the month figure is the headline: ${warned.text}`);
    assert.strictEqual(warned.fill, 50, 'the fill is the share used');
    assert.ok(warned.classes.includes('omega-usage-card--warn'), `half spent warns: ${warned.classes}`);
    assert.ok(!warned.classes.includes('omega-usage-card--danger'), 'and is not yet danger');
    assert.ok(warned.text.includes('left today'), 'a paced feature carries a day row');
    assert.ok(warned.text.includes(dayResetText()), `with the day's reset: ${warned.text}`);

    const full = cardFor(spent, 'Saves');
    assert.ok(full.text.includes('3,100 of 3,100'), `month cap hit, the headline: ${full.text}`);
    assert.strictEqual(full.fill, 100, 'the fill is full');
    assert.ok(full.classes.includes('omega-usage-card--danger'), `a spent month is danger: ${full.classes}`);
    assert.ok(full.text.includes(monthResetText()), `expected "${monthResetText()}": ${full.text}`);
  });

  test('a feature that opted out of pacing has no day row and no day reset', async () => {
    const [shown] = await usageCards([paidAccount({ exports: { monthly: 10, daily: 10 } })]);
    const { text } = cardFor(shown, 'Exports');

    assert.ok(text.includes('10 of 50'), `the month headline: ${text}`);
    assert.ok(!text.includes('left today'), 'no day cap exists, so no day row');
    assert.ok(!text.includes('Day resets'), 'and no day reset');
  });

  test("day cap hit: nothing left today, and when the day resets in the viewer's time", async () => {
    const [shown] = await usageCards([paidAccount(PERSONA_STATES['day cap hit'])]);
    const { text } = cardFor(shown, 'Saves');

    // 3,100 a month over a 28-31 day month is 100..111 a day
    const day = text.match(/(\d[\d,]*) of (\d[\d,]*) left today/);
    assert.strictEqual(day && day[1], '0', `the day row: ${text}`);
    assert.ok(Number(day[2]) >= 100 && Number(day[2]) <= 111, `today's share: ${day[2]}`);
    assert.ok(text.includes(dayResetText()), `expected "${dayResetText()}": ${text}`);
    assert.ok(text.includes('775 of 3,100'), 'the month still has room');
  });

  test('override credits are IN the headline limit and named, one AT or BELOW the plan claims none', async () => {
    // An override is not always a grant: support can also DIAL A PLAN DOWN for
    // one account, and a negative difference must never read as a gift.
    const [credited, lower, equal] = (await usageCards([
      paidAccount(PERSONA_STATES['override credits']),
      paidAccount({ saves: { monthly: 100, daily: 0 }, overrides: { saves: 500 } }),
      paidAccount({ saves: { monthly: 100, daily: 0 }, overrides: { saves: 3100 } }),
    ])).map((shown) => cardFor(shown, 'Saves').text);

    assert.ok(credited.includes('3,100 of 6,200'), `the override is the limit that counts: ${credited}`);
    assert.ok(credited.includes('+3,100 credits'), 'and the extra credits are named, not silently folded in');

    assert.ok(lower.includes('100 of 500'), `a lower override is still the limit that counts: ${lower}`);
    assert.ok(!lower.includes('credits'), 'but nothing was granted, so no chip claims it was');
    assert.ok(!equal.includes('credits'), 'an override equal to the plan grants nothing either');
  });

  test('unlimited says so, with no fill and no reset rows', async () => {
    const [shown] = await usageCards([paidAccount({ saves: { monthly: 90000, daily: 10 } })], {
      currency: 'USD',
      products: [{ id: 'premium', name: 'Premium', type: 'subscription', prices: { monthly: 10 }, features: { saves: -1 } }],
    });
    const { text, fill } = cardFor(shown, 'Saves');

    assert.ok(text.includes('Unlimited'), `unlimited is stated: ${text}`);
    assert.strictEqual(fill, null, 'no percentage of nothing');
    assert.ok(!text.includes('Day resets') && !text.includes('Month resets'), 'nothing to reset');
    assert.ok(!text.includes('left today'), 'and no day share to be refused by');
    assert.ok(!/NaN|Infinity/.test(shown.html), 'and no arithmetic leaks');
  });

  test('a plan that meters nothing says so', async () => {
    const [shown] = await usageCards(
      [{ subscription: { product: { id: 'basic' }, status: 'active' }, usage: {} }],
      { currency: 'USD', products: [{ id: 'basic', name: 'Basic', type: 'subscription', prices: {}, features: { support: true } }] },
    );

    assert.strictEqual(shown.text, 'Usage tracking not available for this plan.');
  });

  test('every persona state renders from theme tokens: no Bootstrap progress, no color class, no inline color', async () => {
    const FORBIDDEN = ['bg-success', 'bg-warning', 'bg-danger', 'progress', 'progress-bar'];
    const states = await usageCards(Object.values(PERSONA_STATES).map(paidAccount));

    Object.keys(PERSONA_STATES).forEach((state, index) => {
      const { cards, classes, styled } = states[index];

      assert.strictEqual(cards.length, 2, `${state}: the cards rendered`);
      assert.deepStrictEqual(classes.filter((name) => FORBIDDEN.includes(name)), [], `${state}: a forbidden class`);

      for (const { classes: on, style } of styled) {
        assert.match(style, /^\s*width:\s*[\d.]+%;?\s*$/, `${state}: the fill's width is the one inline value`);
        assert.ok(on.includes('omega-usage-card__fill'), `${state}: only the fill carries a style`);
      }
    });
  });

  test('the cards read the plan off the User: a cancelled paid plan draws the basic limits', async () => {
    const [shown] = await usageCards([{
      subscription: { product: { id: 'premium' }, status: 'cancelled' },
      usage: { saves: { monthly: 40, daily: 5 } },
    }]);

    assert.deepStrictEqual(shown.cards.map(({ name }) => name.split(' ')[0]), ['Saves'], 'none of the premium-only meters');
    assert.ok(cardFor(shown, 'Saves').text.includes('40 of 100'), `the basic plan's number, not premium's: ${shown.text}`);
  });
});
