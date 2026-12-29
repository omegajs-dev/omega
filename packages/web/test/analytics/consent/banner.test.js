/**
 * The consent banner (`core/js/core/consent.js`): what pressing each control
 * actually WRITES. One big Accept grants both categories; a small Customize
 * opens a panel whose switches save the moment they flip, with an Accept all /
 * Accept none pair. Nothing auto-accepts, and an opt-out region is never
 * interrupted. Every press here is the browser's own click.
 */
const assert = require('node:assert/strict');
const { describe, test, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const path = require('node:path');
const { brandPage } = require('../../lib/brand-page.js');
const { CORE_DIR } = require('../../lib/web-target.js');

const PAGE_LIB = path.join(__dirname, '..', '..', 'lib', 'page');
const MODULES = {
  consent: path.join(CORE_DIR, 'js', 'core', 'consent.js'),
  pixels: path.join(PAGE_LIB, 'pixels.js'),
  screen: path.join(PAGE_LIB, 'banner.js'),
};

// The shape @omega.js/client normalizes `client.consent` into.
const CONFIG = {
  position: 'bottom-left',
  content: {
    message: 'We use cookies. See our { terms }.',
    panelIntro: 'We and our partners use cookies and similar technologies. See our { cookies } and { terms }.',
    accept: 'Accept',
    customize: 'Customize',
    acceptAll: 'Accept all',
    acceptNone: 'Accept none',
  },
};

const OPT_OUT = { timeZone: 'America/New_York' };

/** Boot the real banner in one browser: one region, over what the visitor already stored. */
async function boot({ timeZone = 'Europe/Berlin', storage = {}, html } = {}) {
  const { call, load, page } = await brandPage({ timeZone, html, modules: MODULES });

  /** Start the page over what the browser holds by then. */
  const start = () => call(async ({ consent, omega, pixels }, config) => {
    await omega.initialize(config);
    // The providers ARE loaded here, so the banner's own events are visible. In an
    // opt-in region none of them would exist yet, and a banner_show is safe there
    // because the transport's guards read an absent global as a no-op.
    pixels.install();
    consent.default({ omega });
    // The mount runs behind the same promise, asked for first.
    await omega.dom.ready();
  }, { ...PAGE_CONFIG, consent: { config: CONFIG } });

  await call(({ omega }, stored) => { omega.storage.set('', stored); }, storage);
  await start();

  return {
    call,
    look: () => call(({ screen }) => screen.look()),
    /** Leave for the site's next page, in the same browser. */
    async nextPage() {
      await page.reload();
      await load(MODULES);
      await start();
    },
    /** Press one control by the last part of its class, or one switch by its category. */
    press: (name, options) => page.click(`.omega-consent__${name}`, options),
    flip: (category) => page.click(`#omega-consent-${category}`),
  };
}

/** What is on screen once the dismissed banner has gone and the reopen tab has been built. */
const settled = (t, visit) => t.waitFor(async () => {
  const seen = await visit.look();
  assert.deepStrictEqual({ banner: seen.banner, tab: seen.tab }, { banner: false, tab: true }, 'the panel leaves and the small policy tab takes its place');
  return seen;
}, { timeout: SPAWN_TIMEOUT });

describe('consent-banner', () => {
  test('the banner mounts with one big Accept and one small Customize, and nothing else', async () => {
    const visit = await boot();
    const banner = await visit.call(() => {
      const $banner = document.querySelector('body > .omega-consent');
      return {
        role: $banner.getAttribute('role'),
        label: $banner.getAttribute('aria-label'),
        placed: $banner.classList.contains('omega-consent--bottom-left'),
        buttons: [...document.querySelectorAll('button')].map(({ textContent, type }) => ({ textContent, type })),
      };
    });

    assert.strictEqual(banner.role, 'dialog');
    assert.strictEqual(banner.label, 'Cookie consent');
    assert.strictEqual(banner.placed, true, 'placement comes off the config');

    // Real <button type="button">s, never a div with a click handler.
    assert.deepStrictEqual(banner.buttons, ['Accept all', 'Accept none', 'Accept', 'Customize'].map((textContent) => ({ textContent, type: 'button' })), 'the two controls, plus the pair that lives inside the hidden options panel, and no Save');

    const { panel, events } = await visit.look();
    assert.strictEqual(panel, false, 'the per-category switches start closed');
    assert.deepStrictEqual(events, [], 'nothing is counted in an opt-in region before the answer, not even the banner itself (the gate is asked for every fire, and the providers are not loaded there anyway)');
  });

  test('the cookie icon lives on the tab, not the open banner', async () => {
    const visit = await boot(OPT_OUT);
    const tab = await visit.call(() => {
      const $icon = document.querySelector('.omega-consent__icon');
      return {
        tag: $icon.tagName,
        classes: [...$icon.classList],
        hidden: $icon.getAttribute('aria-hidden'),
        inTab: $icon.parentElement.classList.contains('omega-consent__tab'),
        text: $icon.parentElement.textContent,
      };
    });

    assert.strictEqual(tab.inTab, true, 'it sits inside the tab button');
    assert.strictEqual(tab.tag, 'I', 'a real <i> the shared renderer swaps for an inline SVG');
    // fa-cookie-bite is a FREE glyph: framework markup may never name a Pro-only
    // icon, because a consumer without Pro cannot fix it (docs/shared/icons.md).
    assert.ok(tab.classes.includes('fa-solid'), 'the free solid family');
    assert.ok(tab.classes.includes('fa-cookie-bite'));
    assert.strictEqual(tab.hidden, 'true', 'decorative: the button text is the name');
    assert.strictEqual(tab.text, 'Cookies Settings', 'the tab says settings, because that is what it opens');

    await visit.press('tab');
    const open = await visit.call(() => ({
      banner: document.querySelectorAll('.omega-consent').length,
      icons: document.querySelectorAll('.omega-consent__icon').length,
    }));
    assert.deepStrictEqual(open, { banner: 1, icons: 0 }, 'the open banner carries no icon: it only shoves the message over');
  });

  test('an opt-out region is never interrupted: the tab, and no banner at all', async () => {
    // Everything is granted there by default, so there is no gate to hold and
    // nothing worth interrupting a first visit for: no informational banner
    // mounts, and nothing counts one.
    const { banner, tab, events, stored } = await (await boot(OPT_OUT)).look();

    assert.strictEqual(banner, false, 'no banner on a first visit');
    assert.strictEqual(tab, true, 'the small policy tab is the whole surface');
    assert.deepStrictEqual(events, [], 'and cookie_banner_show is not fired for a banner nobody saw');
    assert.strictEqual(stored, null, 'nothing is stored either: the region default is not a decision');
  });

  test('the opt-out tab still reopens the full banner', async () => {
    const visit = await boot(OPT_OUT);

    await visit.press('tab');
    const { banner, tab, events } = await visit.look();

    assert.strictEqual(banner, true, 'the way to turn things off is still one click away');
    assert.strictEqual(tab, false, 'and the tab steps aside');
    assert.ok(events.includes('cookie_policy_reopen'));
  });

  test('nothing is accepted on scroll', async () => {
    // A scroll, or a click outside the banner, is no consent under any regime.
    const visit = await boot({ html: '<main style="height: 5000px"></main>' });

    const scrolled = await visit.call(async () => {
      const moved = new Promise((resolve) => { addEventListener('scroll', resolve, { once: true }); });
      scrollTo(0, 2000);
      await moved;
      document.querySelector('main').click();
      return scrollY;
    });
    const { banner, stored, events } = await visit.look();

    assert.ok(scrolled > 0, 'precondition: the page really scrolled');
    assert.strictEqual(banner, true, 'the banner still asks');
    assert.strictEqual(stored, null, 'and nothing is stored until a control is pressed');
    assert.deepStrictEqual(events, []);
  });

  test('Accept grants both categories', async (t) => {
    const visit = await boot();

    await visit.press('accept');
    const { stored, events } = await visit.look();

    assert.strictEqual(stored.analytics, true);
    assert.strictEqual(stored.marketing, true);
    assert.strictEqual(stored.region, 'opt-in');
    assert.strictEqual(stored.version, 1);
    assert.ok(events.includes('cookie_consent_accept'));

    await settled(t, visit);
  });

  test('a double-click on Accept answers once', async (t) => {
    const visit = await boot();

    // The hide animation keeps the button on screen for a beat: the latch is
    // what makes the second click a no-op instead of a double-count.
    const pressed = visit.call(() => new Promise((resolve) => {
      let clicks = 0;
      document.querySelector('.omega-consent__accept').addEventListener('click', () => { clicks += 1; if (clicks === 2) resolve(clicks); });
    }));
    await visit.press('accept', { count: 2 });
    assert.strictEqual(await pressed, 2, 'precondition: both clicks reached the button');

    const { events } = await settled(t, visit);
    assert.deepStrictEqual(events.filter((name) => name === 'cookie_consent_accept'), ['cookie_consent_accept'], 'one answer, one event, and the one dismissal still lands the tab');
  });

  test('Customize opens the panel and takes the whole Accept row with it', async () => {
    const visit = await boot();

    await visit.press('customize');
    const { panel, switches } = await visit.look();
    const open = await visit.call(() => {
      const $actions = document.querySelector('.omega-consent__actions');
      return {
        rowHidden: $actions.hidden,
        row: [...$actions.children].map((button) => button.textContent),
        focused: document.activeElement.id,
        switches: [...document.querySelectorAll('.omega-consent input')].map((input) => ({
          id: input.id,
          type: input.type,
          locked: input.disabled,
          styled: input.classList.contains('omega-consent__switch'),
          labels: input.labels.length,
        })),
      };
    });

    assert.strictEqual(panel, true, 'the panel opens in place');
    // Accept all inside the panel IS the big Accept, at the same one click, so
    // the row that carried it steps aside rather than offering it twice.
    assert.strictEqual(open.rowHidden, true, 'the original Accept row hides');
    assert.deepStrictEqual(open.row, ['Accept', 'Customize'], 'with the big Accept and the control that opened the panel in it');

    assert.deepStrictEqual(switches, { necessary: true, analytics: false, marketing: false }, 'Necessary is shown on, and an opt-in region starts with nothing granted');
    assert.strictEqual(open.focused, 'omega-consent-analytics', 'the keyboard follows the panel that just appeared');

    // Every switch is a REAL checkbox with a label bound to it: an unnamed
    // checkbox is unusable by voice or screen reader, and a div wearing a pill
    // has no keyboard at all.
    assert.deepStrictEqual(open.switches, [
      { id: 'omega-consent-necessary', type: 'checkbox', locked: true, styled: true, labels: 1 },
      { id: 'omega-consent-analytics', type: 'checkbox', locked: false, styled: true, labels: 1 },
      { id: 'omega-consent-marketing', type: 'checkbox', locked: false, styled: true, labels: 1 },
    ]);
  });

  test('the panel intro carries the legal copy and links both policies', async () => {
    const visit = await boot();

    await visit.press('customize');
    const links = await visit.call(() => [...document.querySelectorAll('.omega-consent__intro a')].map((link) => link.getAttribute('href')));

    assert.deepStrictEqual(links, ['/cookies', '/terms'], 'the {cookies} and {terms} placeholders become real links');
  });

  test('flipping a switch saves on the spot, and the panel stays open', async () => {
    const visit = await boot();

    await visit.press('customize');
    await visit.flip('analytics');
    const granted = await visit.look();

    // No Save to press: the flip IS the answer.
    assert.strictEqual(granted.stored.analytics, true, 'exactly the switch that was flipped');
    assert.strictEqual(granted.stored.marketing, false, 'and exactly the one that was not');
    assert.ok(granted.events.includes('cookie_consent_accept'), 'a save that grants something is an accept');

    assert.strictEqual(granted.banner, true, 'the banner stays open so the next flip is one click away');
    assert.strictEqual(granted.panel, true, 'and so does the panel');
    assert.strictEqual(granted.tab, false, 'nothing collapsed');

    // Flipping it back is the same instant write, in the other direction.
    await visit.flip('analytics');
    const withdrawn = await visit.look();

    assert.strictEqual(withdrawn.stored.analytics, false, 'the withdrawal is stored as immediately as the grant');
    assert.strictEqual(withdrawn.banner, true, 'and the panel is still there');
  });

  test('a panel flipped to nothing is the denial', async () => {
    // An opt-out visitor arrives with both granted, so turning them off one at a
    // time is what walks an accept into a denial.
    const visit = await boot(OPT_OUT);

    await visit.press('tab');
    await visit.press('customize');
    await visit.flip('analytics');
    const half = await visit.look();

    assert.strictEqual(half.stored.analytics, false, 'the flip is stored on the spot');
    assert.strictEqual(half.stored.marketing, true, 'the switch beside it is untouched');
    assert.strictEqual(half.metaEvents.at(-1), 'CookieConsentAccept', 'a partial grant is still an accept');

    await visit.flip('marketing');
    const none = await visit.look();

    assert.strictEqual(none.stored.marketing, false, 'the last switch off is the refusal');
    // The denial is recorded in STORAGE and counted nowhere: the fire is made
    // after the record is written, so the gate the visitor just closed is the one
    // it is asked about. Honoring the answer beats counting it.
    assert.ok(!none.events.includes('cookie_consent_deny'), 'a denied visitor is counted by nobody, the denial included');
    assert.deepStrictEqual(none.metaEvents, half.metaEvents, 'and neither it nor a second accept was counted on the way out');
  });

  test('the locked Necessary switch cannot be pressed into an answer', async () => {
    const visit = await boot();

    await visit.press('customize');
    await visit.flip('necessary');
    const { switches, stored } = await visit.look();

    assert.strictEqual(switches.necessary, true, 'it stays on');
    assert.strictEqual(stored, null, 'and pressing it never wrote an answer');
  });

  test('Accept all flips every switch, saves, and collapses to the tab', async (t) => {
    const visit = await boot();

    await visit.press('customize');
    // The switches are read in the click itself: the panel leaves a moment later.
    const pressed = visit.call(({ screen }) => new Promise((resolve) => {
      document.querySelector('.omega-consent__accept-all').addEventListener('click', () => resolve(screen.look()));
    }));
    await visit.press('accept-all');
    const { switches, stored, events } = await pressed;

    assert.deepStrictEqual(switches, { necessary: true, analytics: true, marketing: true }, 'the switches match what was pressed');
    assert.strictEqual(stored.analytics, true);
    assert.strictEqual(stored.marketing, true);
    assert.strictEqual(events.at(-1), 'cookie_consent_accept');

    await settled(t, visit);
  });

  test('Accept none is the same one click, in the other direction', async (t) => {
    // The refusal is never a longer path than the grant: the EU equal-ease rule,
    // and the reason the pair sits side by side.
    const visit = await boot(OPT_OUT);

    await visit.press('tab');
    await visit.press('customize');
    assert.deepStrictEqual((await visit.look()).switches, { necessary: true, analytics: true, marketing: true }, 'an opt-out region opens already granted');

    const pressed = visit.call(({ screen }) => new Promise((resolve) => {
      document.querySelector('.omega-consent__accept-none').addEventListener('click', () => resolve(screen.look()));
    }));
    await visit.press('accept-none');
    const { switches, stored, events, metaEvents } = await pressed;

    assert.deepStrictEqual(switches, { necessary: true, analytics: false, marketing: false }, 'every switch flips to match');
    assert.strictEqual(stored.analytics, false);
    assert.strictEqual(stored.marketing, false);
    // A refusal is a deny whatever button carried it, and a deny reaches nobody,
    // because it is fired after the record that blocks it.
    assert.ok(!events.includes('cookie_consent_accept'), 'Accept none never counts as an accept');
    assert.deepStrictEqual(metaEvents, ['CookiePolicyReopen'], 'the reopen that started this is the only thing counted');

    // A refusal settles the banner exactly like a grant does.
    await settled(t, visit);
  });

  test('a settled visitor gets the tab, and reopening it shows their answer, which stands', async () => {
    const answer = { analytics: true, marketing: false, region: 'opt-out', timestamp: '2026-08-19T00:00:00.000Z', version: 1 };
    const visit = await boot({ ...OPT_OUT, storage: { trackingConsent: answer } });

    const before = await visit.look();
    assert.strictEqual(before.banner, false, 'an answered visitor is not asked again');
    assert.strictEqual(before.tab, true, 'the policy tab is the way back in');
    assert.strictEqual(await visit.call(() => document.querySelector('.omega-consent__tab').getAttribute('aria-label')), 'Cookies Settings');

    await visit.press('tab');
    const after = await visit.look();

    assert.strictEqual(after.banner, true, 'the panel comes back');
    assert.strictEqual(after.tab, false, 'and the tab steps aside');
    assert.deepStrictEqual(after.switches, { necessary: true, analytics: true, marketing: false }, 'with each switch as they left it');
    assert.deepStrictEqual(after.stored, answer, 'a look at the settings is no answer');
    assert.ok(after.events.includes('cookie_policy_reopen'));
    assert.ok(!after.events.includes('cookie_banner_show'), 'a reopen is counted as a reopen, never as a second impression');
  });

  for (const [timeZone, region, granted] of [['America/New_York', 'opt-out', false], ['Europe/Berlin', 'opt-in', true]]) {
    test(`a visitor in ${timeZone} who opens the settings and leaves without a press keeps their ${granted ? 'yes' : 'no'}, and the next page has the tab`, async () => {
      const answer = { analytics: granted, marketing: granted, region, timestamp: '2026-08-19T00:00:00.000Z', version: 1 };
      const visit = await boot({ timeZone, storage: { trackingConsent: answer } });

      await visit.press('tab');
      await visit.nextPage();
      const { banner, tab, stored } = await visit.look();

      assert.deepStrictEqual({ banner, tab, stored }, { banner: false, tab: true, stored: answer });
    });
  }

  test('an opt-in visitor who has answered is not asked again either', async () => {
    const { banner, tab } = await (await boot({
      storage: {
        trackingConsent: { analytics: false, marketing: false, region: 'opt-in', timestamp: '2026-08-19T00:00:00.000Z', version: 1 },
      },
    })).look();

    assert.strictEqual(banner, false, 'the stored decision wins over the region');
    assert.strictEqual(tab, true, 'and the tab is the way back in');
  });

  test('the message links the terms page instead of naming it', async () => {
    const visit = await boot();
    const href = await visit.call(() => document.querySelector('.omega-consent__message a').getAttribute('href'));

    assert.strictEqual(href, '/terms', 'the {terms} placeholder becomes a real link');
  });
});
