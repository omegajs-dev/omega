/**
 * The dev palette (`core/js/core/dev-palette.js`), the DEV pull-tab's panel, and
 * the section seam (`core/js/core/dev-sections.js`) a page hands its own controls
 * through. What a page owns lives with the page: the checkout's decline toggle is
 * pages/checkout/dev-section.test.js.
 *
 * Every press is the browser's own, and every sign-in the real SDK's, the dev
 * stack's answers on the routes.
 */
const assert = require('node:assert/strict');
const { describe, test, loadModule, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const path = require('node:path');
const { resolvedBrandHost } = require('../../dist/vendor/config/index.js');
const { settledDoc } = require('../../dist/vendor/devkit/test/settled-doc.js');
const { CORE_DIR } = require('../lib/web-target.js');
const { EMULATED_AUTH } = require('../lib/google-auth.js');
const { devPage, ROSTER, RESET } = require('../lib/dev-palette.js');

const PALETTE_DIR = path.join(CORE_DIR, 'js', 'core');

// What the emulator answers the roster route with, as a fixture: the palette
// holds no list of its own, so what these tests pin is that it renders whatever
// the backend hands over. The real roster is pinned where it is owned
// (packages/backend test/routes/test/roster.test.js).
const PERSONAS = [
  { localpart: '_test.premium-active', label: 'Premium' },
  { localpart: '_test.premium-trialing', label: 'Trialing' },
  { localpart: '_test.premium-expired', label: 'Expired' },
  { localpart: '_test.referrer', label: 'Referrer' },
  { localpart: '_test.referred', label: 'Referred' },
  { localpart: '_test.journey-flows-upgrade', label: 'Journey: Upgrade' },
  { localpart: '_test.journey-flows-cancel', label: 'Journey: Cancel' },
  { localpart: '_test.journey-flows-failure', label: 'Journey: Failure' },
  { localpart: '_test.journey-flows-trial', label: 'Journey: Trial' },
];
const SEEDED = { json: { personas: PERSONAS } };
const UNREACHABLE = { abort: true };
// What the who line says beside the identity then: omega's own words, then the palette's.
const UNREACHED = '✕ We could not reach the server. Check your connection and try again. Is the backend emulator running? (npm start at the brand root)';

// The playground's, so every case that does not care about the brand host reads
// the same addresses.
const CONFIG = { brand: { id: 'playground', url: 'https://playground.omegajs.dev' } };

const SEEDED_PASSWORD = 'omega-test-password';
const SWITCHER = '[aria-label="Switch account"]';
const STORAGE = '[aria-label="Storage target"]';

/** Boot the real palette on one development page, and wait for its first roster attempt and its first auth state. */
async function boot({ config = CONFIG, roster = SEEDED, paused = false, ...options } = {}) {
  const dev = await devPage({ config, roster, ...options });
  const { call, page, requests, clock } = dev;

  if (paused) {
    // The SDK restores its session on timers of its own, so that comes first.
    await call(async ({ omega }) => { await omega.auth.settled; });
    await clock.pause();
  }
  await call(async ({ palette, visit }) => {
    palette.default();
    await visit.answered();
    await visit.heard(1);
  });

  return {
    ...dev,
    look: () => call(({ panel }) => panel.look()),
    /** Each sign-in asked of the auth emulator, in order. */
    signIns: () => requests(EMULATED_AUTH.password).map(({ body: { email, password } }) => ({ email, password })),
    /** Pick a persona, and wait for the page to reload as it. */
    switchTo: (localpart) => Promise.all([page.waitForNavigation({ timeout: SPAWN_TIMEOUT }), page.select(SWITCHER, localpart)]),
    /** Open the panel: the moment a section is rendered and the storage list is read again. */
    open: async () => {
      await page.click('.omega-devbar-tab');
      await call(({ panel }) => panel.still());
    },
    close: async () => {
      await page.click('.omega-devbar__close');
      await call(({ panel }) => panel.still());
    },
    press: (label) => page.click(`.omega-devbar button::-p-text(${label})`),
    /** Register one page section holding one button; it applies on the paths under `under`, everywhere when left out. */
    register: (id, title, label, under = '/') => call(({ sections, panel }, ...args) => {
      const [sectionId, heading, text, prefix] = args;
      window.__built = 0;
      sections.registerDevSection(sectionId, {
        title: heading,
        appliesTo: () => location.pathname.startsWith(prefix),
        buildNode: (doc) => {
          window.__built += 1;
          return panel.oneButton(text)(doc);
        },
      });
    }, id, title, label, under),
    /** Let the dev clock run on, and any roster attempt it starts finish. */
    later: async (ms) => {
      await clock.advance(ms);
      await call(({ visit }) => visit.answered());
    },
  };
}

const values = (options) => options.map(({ value }) => value);

describe('dev-palette', () => {
  test('a section without an id or a builder is a programmer error, loudly', async () => {
    const { registerDevSection } = await loadModule(path.join(PALETTE_DIR, 'dev-sections.js'));

    assert.throws(() => registerDevSection('', { buildNode: () => {} }), { message: /dev-sections/ }, 'an id is required');
    assert.throws(() => registerDevSection('fixture', {}), { message: /dev-sections/ }, 'so is a buildNode');
  });

  test('the persona dropdown draws its own chevron, clear of the right edge', async () => {
    // The native select arrow hugs the control's edge; every other dropdown on
    // the page draws its own. appearance: none suppresses the OS arrow; the
    // inline chevron sits in from the edge, and the right padding clears it.
    const { call } = await boot();

    const drawn = await call((modules, selector) => {
      const { appearance, backgroundImage, paddingLeft, paddingRight } = getComputedStyle(document.querySelector(selector));
      return { appearance, backgroundImage, left: parseFloat(paddingLeft), right: parseFloat(paddingRight) };
    }, SWITCHER);

    assert.strictEqual(drawn.appearance, 'none', 'the OS arrow is suppressed');
    assert.match(drawn.backgroundImage, /^url\("data:image\/svg\+xml/, 'a drawn chevron replaces it');
    assert.ok(drawn.right > drawn.left, `with right padding clearing it: ${drawn.right}px beside ${drawn.left}px`);
  });

  test('dev palette: the four billing-journey personas are offered beside the lifecycle ones', async () => {
    const { personas } = await (await boot()).look();
    const option = (label) => personas.find((candidate) => candidate.label === label);

    const journeys = [
      ['Journey: Upgrade', '_test.journey-flows-upgrade'],
      ['Journey: Cancel', '_test.journey-flows-cancel'],
      ['Journey: Failure', '_test.journey-flows-failure'],
      ['Journey: Trial', '_test.journey-flows-trial'],
    ];

    for (const [label, localpart] of journeys) {
      const persona = option(label);
      assert.ok(persona, `the palette should offer a "${label}" persona`);
      assert.strictEqual(persona.value, localpart, 'the option carries the persona it signs in as');
      assert.strictEqual(persona.title, `${localpart}@playground.omegajs.dev`, 'the persona should sign in as its seeded email on the brand domain');
    }

    // The lifecycle personas the journeys joined, not replaced.
    assert.ok(option('Premium'), 'the existing personas should still be offered');

    // The referral pair is offered because the SEED labels it; that is
    // pinned where it is owned (packages/backend test/routes/test/roster.test.js).

    // The steady-state mid-trial persona sits among the lifecycle states,
    // between the plan it is trialing and the state a lapsed one lands in.
    const trialing = option('Trialing');
    assert.ok(trialing, 'the palette should offer the mid-trial persona');
    assert.strictEqual(trialing.value, '_test.premium-trialing', 'it signs in as the seeded trialing persona');
    assert.strictEqual(trialing.title, '_test.premium-trialing@playground.omegajs.dev', 'on the brand domain like every other persona');
    assert.strictEqual(personas.indexOf(trialing), personas.indexOf(option('Premium')) + 1, 'it follows Premium');
    assert.strictEqual(personas.indexOf(option('Expired')), personas.indexOf(trialing) + 1, 'and precedes Expired');

    // The list opens on a placeholder, not on whichever persona happens to be
    // first: picking one has to be a deliberate choice.
    assert.strictEqual(personas[0].value, '', 'the first option is a placeholder');
    assert.strictEqual(personas[0].disabled, true, 'and it is not selectable');
    assert.strictEqual(personas.length, PERSONAS.length + 1, 'one placeholder plus every persona the roster named');
  });

  test('the dropdown is the seed\'s roster, fetched, not a list the palette keeps', async () => {
    const { look, requests } = await boot();

    const asked = requests(ROSTER);
    assert.strictEqual(asked.length, 1, 'the palette asks the backend for the roster on build');
    assert.strictEqual(asked[0].headers.authorization, undefined, 'unauthenticated, because nobody is signed in yet');

    const [, ...offered] = (await look()).personas;
    assert.deepStrictEqual(offered.map(({ value, label }) => [value, label]), PERSONAS.map(({ localpart, label }) => [localpart, label]), 'every option is a persona the roster named, in the order it named them');
    assert.deepStrictEqual(offered.map(({ title }) => title), PERSONAS.map(({ localpart }) => `${localpart}@playground.omegajs.dev`), 'each one signs in as its seeded email on the brand domain');

    // The palette holds no copy of the list: a roster of one is a dropdown of one.
    const shortlist = await (await boot({ roster: { json: { personas: [{ localpart: '_test.admin', label: 'Admin' }] } } })).look();

    assert.deepStrictEqual(shortlist.personas.map(({ label }) => label), ['Switch account…', 'Admin'], 'the dropdown offers exactly what the backend handed over');
  });

  test('a roster the emulator cannot answer leaves the placeholder alone and says why', async () => {
    const { call, page, bootClient } = await devPage({ config: CONFIG, roster: UNREACHABLE, signedInAs: '_test.referrer@playground.omegajs.dev' });

    // The next load of a signed-in visitor: the who line shows the saved copy of
    // the account, which is still being read when the roster attempt fails.
    await page.reload();
    await bootClient({ unread: true });
    const look = () => call(({ panel }) => panel.look());
    await call(async ({ palette, visit }) => {
      palette.default();
      await visit.answered();
      // The palette's two listeners, each handed the saved copy
      await visit.heard(2);
    });

    const waiting = await look();
    assert.deepStrictEqual(values(waiting.personas), [''], 'no fallback list: the placeholder stands on its own');
    assert.strictEqual(waiting.who, `_test.referrer@playground.omegajs.dev · basic\n${UNREACHED}`, 'and the who line carries the same failure every other control reports');

    // Auth settles on its own schedule, and with no emulator up the fetch
    // rejects long before it does. The explanation has to SURVIVE that delivery:
    // overwritten by the identity line, a developer would see "Signed out"
    // beside an empty dropdown and no reason.
    await call(({ visit }) => visit.signOut());

    assert.strictEqual((await look()).who, `Signed out\n${UNREACHED}`, 'the auth readout lands beside the failure, never on top of it');
  });

  test('signing in before the roster lands still preselects the persona', async () => {
    // The other order: auth settles while the fetch is in flight, so the options
    // the selection has to match do not exist yet. Filling the dropdown is what
    // resolves it, which is why appending the options syncs the selection again.
    let land;
    const landing = new Promise((resolve) => { land = resolve; });
    const { call } = await devPage({ config: CONFIG, roster: () => landing, signedInAs: '_test.referrer@playground.omegajs.dev' });

    const before = await call(async ({ palette, visit, panel }) => {
      palette.default();
      await visit.heard(1);
      return panel.look();
    });
    land(SEEDED);
    const after = await call(async ({ visit, panel }) => {
      await visit.answered();
      return panel.look();
    });

    assert.deepStrictEqual(values(before.personas), [''], 'precondition: auth settled with no option to match');
    assert.strictEqual(after.persona, '_test.referrer', 'the roster landing preselects the persona already signed in');
    assert.strictEqual(after.who, '_test.referrer@playground.omegajs.dev · basic', 'and the readout is just the identity, with its plan');
  });

  test('an unreachable backend shows a starting indicator and schedules another attempt', async () => {
    const { look, later, requests } = await boot({ roster: UNREACHABLE, paused: true });

    const first = await look();
    assert.strictEqual(first.starting, true, 'the indicator is on screen while the roster is unreachable');
    assert.strictEqual(first.startingPlace, 1, 'at the top of the panel, right under the DEV header row');
    assert.match(first.startingText, /starting/i, 'saying the backend is still coming up');
    assert.strictEqual(first.spinner, true, 'with a moving indicator beside the copy, never bare text (docs/shared/theming.md)');

    // The explanation stays where every other failure reports itself: the loop
    // says the backend is starting, the who line says how to start it.
    assert.ok(first.who.endsWith(`\n${UNREACHED}`), `the who line keeps carrying the reason during the retry loop: ${first.who}`);

    await later(1000);
    assert.strictEqual(requests(ROSTER).length, 1, 'the interval is gentle, not a busy loop');

    // Until it answers, not once: an attempt that fails again schedules the next,
    // which is the whole point of the loop.
    await later(1500);
    assert.strictEqual(requests(ROSTER).length, 2, 'one retry, not a storm of them');
    assert.strictEqual((await look()).starting, true, 'and the indicator stays up between attempts');

    await later(2500);
    assert.strictEqual(requests(ROSTER).length, 3, 'the backend is still down, so the next attempt followed');
  });

  test('the attempt that lands fills the dropdown and clears the indicator', async () => {
    let answer = UNREACHABLE;
    const { look, later, requests } = await boot({ roster: () => answer, paused: true, signedInAs: '_test.referrer@playground.omegajs.dev' });

    assert.deepStrictEqual(values((await look()).personas), [''], 'nothing to offer yet');

    // The emulator finishes booting between attempts.
    answer = SEEDED;
    await later(2500);
    const landed = await look();

    assert.deepStrictEqual(values(landed.personas).slice(1), PERSONAS.map(({ localpart }) => localpart), 'the retry fills the dropdown exactly as a first attempt that landed would');
    assert.strictEqual(landed.persona, '_test.referrer', 'including the select-sync with whoever is signed in');
    assert.strictEqual(landed.starting, false, 'the indicator is gone');
    assert.strictEqual(landed.who, '_test.referrer@playground.omegajs.dev · basic', 'and so is the explanation for a failure that is over');

    await later(10000);
    assert.strictEqual(requests(ROSTER).length, 2, 'nothing is scheduled once the backend answers');
  });

  test('a reachable backend never shows the indicator', async () => {
    const { look, later, requests } = await boot({ paused: true });

    // Off the screen, not merely marked hidden: the indicator's rule is display:
    // flex, which OUTRANKS the UA sheet's [hidden] rule, so without a rule of its
    // own a spinner would turn forever on a working backend.
    assert.strictEqual((await look()).starting, false, 'the first attempt landed, so the indicator never shows');

    await later(10000);
    assert.strictEqual(requests(ROSTER).length, 1, 'and no retry is scheduled');
  });

  test('dev palette: choosing a persona signs it in and reloads', async () => {
    const { switchTo, signIns, requests } = await boot();

    await switchTo('_test.journey-flows-trial');

    assert.deepStrictEqual(signIns(), [{ email: '_test.journey-flows-trial@playground.omegajs.dev', password: SEEDED_PASSWORD }], 'the chosen persona should be signed in with the shared test password');
    assert.strictEqual(requests('GET https://localhost:4000/').length, 1, 'and the page reloads as that persona');
  });

  test('the address a persona signs in on is the one the seeder seeded it on', async () => {
    // A switchboard config: a support address on the apex (a normal thing to
    // publish) and the site on a subdomain of it. A seeder that split that contact
    // address would create accounts on a domain the palette never composes, and
    // every switch would fail auth/user-not-found.
    const config = {
      brand: {
        url: 'https://switchboard.streamforge.app',
        contact: { email: 'support@streamforge.app' },
      },
    };

    const { switchTo, signIns } = await boot({ config });
    await switchTo('_test.premium-active');

    assert.deepStrictEqual(signIns(), [{ email: '_test.premium-active@switchboard.streamforge.app', password: SEEDED_PASSWORD }], 'the palette signs in on the brand HOST, never on the support address\'s domain');

    // And the pin that keeps the two sides from drifting again: the address is
    // composed against the SAME derivation the seeder runs (@omega.js/config's
    // resolvedBrandHost), not a lookalike of it. The seed side is pinned where it
    // is owned (packages/backend test/runner/seed/persona-domain.test.js).
    assert.strictEqual(signIns()[0].email, `_test.premium-active@${resolvedBrandHost(config)}`, 'the palette and the seeder compose the same address, function for function');
  });

  // The precedence this pins: the persona domain is a BRAND fact.
  // The seeder runs against the ONE backend every instance shares, so an admin
  // instance whose own url is admin.<brand host> still signs in at the brand
  // host, and asking for `@admin.<host>` would name an account nothing ever seeded.
  test('an instance signs in on the BRAND host, not its own', async () => {
    const config = { url: 'https://second.omegajs.dev', brand: { url: 'https://playground.omegajs.dev' } };

    const { switchTo, signIns } = await boot({ config });
    await switchTo('_test.premium-active');

    assert.strictEqual(signIns()[0].email, '_test.premium-active@playground.omegajs.dev');
    assert.strictEqual(signIns()[0].email, `_test.premium-active@${resolvedBrandHost(config)}`, 'the palette and the seeder compose the same address, or the personas are unreachable again');
  });

  test('dev palette: the placeholder does nothing, and a failed switch stays usable', async (t) => {
    const { call, page, look, signIns } = await boot({
      routes: { [EMULATED_AUTH.password]: { status: 400, json: { error: { code: 400, message: 'EMAIL_NOT_FOUND' } } } },
    });

    await page.select(SWITCHER, '');
    assert.strictEqual((await look()).busy, null, 'landing back on the placeholder is not a switch');

    await page.select(SWITCHER, '_test.premium-active');
    const failed = await t.waitFor(async () => {
      const seen = await look();
      assert.strictEqual(seen.busy, 'false', 'the dropdown is usable again');
      return seen;
    }, { timeout: SPAWN_TIMEOUT });

    assert.match(failed.who, /✕ .*auth\/user-not-found/, 'the who line says why');
    assert.strictEqual(signIns().length, 1, 'and the placeholder was never a sign-in');
    assert.deepStrictEqual(await call(({ visit }) => visit.watched.sentTo), [], 'a failed switch must not reload');
  });

  test('dev palette: the dropdown shows the persona you are signed in as', async () => {
    const { call, look } = await boot();
    const signIn = (email) => call(({ visit }, address) => visit.signIn(address), email);

    // A browser skips a disabled option at initial selection, so without the
    // explicit `selected` this would read as the first persona.
    assert.strictEqual((await look()).persona, '', 'signed out, it sits on the placeholder');

    await signIn('_test.premium-active@playground.omegajs.dev');
    assert.strictEqual((await look()).persona, '_test.premium-active', 'a persona preselects itself');

    await signIn('someone@playground.omegajs.dev');
    assert.strictEqual((await look()).persona, '', 'a real account is nobody in the list');
  });

  test('dev palette: the reset control shows for a seeded persona and hides for anybody else', async () => {
    const { call, look } = await boot();
    const signIn = (email) => call(({ visit }, address) => visit.signIn(address), email);

    assert.strictEqual((await look()).resetShown, false, 'it should be hidden while nobody is signed in');

    await signIn('_test.journey-flows-cancel@playground.omegajs.dev');
    assert.strictEqual((await look()).resetShown, true, 'a signed-in persona can be reset');

    await signIn('someone@playground.omegajs.dev');
    assert.strictEqual((await look()).resetShown, false, 'a real account is never resettable');

    await signIn('_test.journey-flows-cancel@playground.omegajs.dev');
    await call(({ visit }) => visit.signOut());
    assert.strictEqual((await look()).resetShown, false, 'signed out, there is nothing to reset');
  });

  test('dev palette: resetting posts the dev route, signs the persona back in, and reloads', async () => {
    const { page, open, press, signIns, requests } = await boot({ signedInAs: '_test.journey-flows-cancel@playground.omegajs.dev' });
    const before = signIns().length;

    await open();
    await Promise.all([page.waitForNavigation({ timeout: SPAWN_TIMEOUT }), press('Reset to seed')]);

    const resets = requests(RESET);
    assert.strictEqual(resets.length, 1, 'the control should post the dev reset route');
    assert.match(resets[0].headers.authorization, /^Bearer ./, 'for the signed-in account');
    assert.deepStrictEqual(signIns().slice(before), [{ email: '_test.journey-flows-cancel@playground.omegajs.dev', password: SEEDED_PASSWORD }], 'the reset recreates the auth user, so the same persona must be signed back in');
    assert.strictEqual(requests('GET https://localhost:4000/').length, 1, 'the page should reload onto the seeded state');
  });

  // Firebase holds the next one at once, and the panel shows the last one until the record of the next is read
  test('dev palette: a reset pressed once somebody else has signed in over the persona on show resets nobody, and the panel says why', async (t) => {
    const { call, open, press, look, requests } = await boot({ signedInAs: '_test.journey-flows-cancel@playground.omegajs.dev' });
    await open();
    await call(async ({ omega }, email, record) => {
      omega.auth._followAccount = (uid, land) => {
        window.arrive = () => land({ document: record });
        return () => {};
      };
      await omega.auth.signInWithEmailAndPassword(email, 'a-password');
    }, '_test.premium-active@playground.omegajs.dev', settledDoc());

    await press('Reset to seed');
    await call(() => { window.arrive(); });

    await t.waitFor(async () => {
      assert.deepStrictEqual(requests(RESET), []);
      assert.match((await look()).who, /nothing was sent/);
    }, { timeout: SPAWN_TIMEOUT });
  });

  test('dev palette: the checkout controls are not built in: they belong to the checkout page', async () => {
    // A built-in renders on EVERY page, which is what put "Decline next checkout"
    // in front of somebody reading the blog. It is a registered section now
    // (modules/dev-section.js), so it comes with the page or not at all.
    const { call, open, look } = await boot();

    await open();

    assert.strictEqual(await call(() => document.querySelector('#omega-devbar-decline') === null), true, 'no decline toggle on a page that is not the checkout');
    assert.ok(!(await look()).labels.includes('Checkout'), 'and no empty Checkout heading either');
  });

  test('a registered section renders on open, not before', async () => {
    const { call, register, look, open } = await boot();
    const built = () => call(() => window.__built);

    await register('fixture', 'Fixture', 'Fixture control');

    assert.strictEqual(await built(), 0, 'registering must not build anything: the palette may already be on screen');
    assert.ok(!(await look()).buttons.includes('Fixture control'), 'and nothing is in the panel yet');

    await open();

    assert.strictEqual(await built(), 1, 'opening the panel is what builds the section');
    assert.ok((await look()).buttons.includes('Fixture control'), 'the registered control is in the panel');
  });

  test('a section whose page condition fails never renders', async () => {
    const { register, look, open } = await boot({ pathname: '/pricing' });

    await register('fixture', 'Fixture', 'Fixture control', '/payment/checkout');
    await open();
    const { buttons, labels } = await look();

    assert.ok(!buttons.includes('Fixture control'), 'a section scoped to another page stays off this one');
    assert.ok(!labels.includes('Fixture'), 'and it leaves no empty heading behind');
  });

  test('a section reusing a built-in id merges into it instead of repeating the heading', async () => {
    const { register, look, open } = await boot();

    await register('links', 'Go to', 'Page link');
    await open();
    const { buttons, labels } = await look();

    // A section that landed in the extras instead would carry its own heading,
    // so the built-in's would be the second one.
    assert.deepStrictEqual(labels.filter((label) => label === 'Go to'), ['Go to'], 'one "Go to" heading, not two');
    assert.ok(buttons.includes('Page link'), 'the registered control is rendered');
  });

  test('reopening the panel does not stack a second copy of a section', async () => {
    const { register, look, open, close } = await boot();

    await register('fixture', 'Fixture', 'Fixture control');
    await open();
    await close();
    await open();

    const copies = (await look()).buttons.filter((label) => label === 'Fixture control');
    assert.strictEqual(copies.length, 1, 'rendering is idempotent: the panel opens as often as you like');
  });

  test('the storage dropdown lists All first, then every LIVE top-level key', async () => {
    const { look, open } = await boot({
      auth: false,
      storage: { trackingConsent: { status: 'granted' }, attribution: { utm_source: 'newsletter' } },
    });

    await open();
    const { labels, storageOptions } = await look();

    assert.ok(labels.includes('Storage'), 'the panel carries a Storage section');
    assert.strictEqual(storageOptions[0].label, 'All (2 keys)', 'All leads, counting the keys');
    assert.strictEqual(storageOptions[0].value, '', 'and its value is the empty target');
    assert.deepStrictEqual(values(storageOptions).slice(1), ['trackingConsent', 'attribution'], 'every top-level key is a target');
  });

  test('the options are re-derived on every open, so a key written since is already there', async () => {
    const { call, look, open, close } = await boot({ auth: false, storage: { trackingConsent: { status: 'granted' } } });

    await open();
    assert.ok(!values((await look()).storageOptions).includes('appearance'), 'nothing wrote that key yet');

    // What a page does while the panel is closed: the option set is a snapshot
    // of the blob, never a list the palette holds onto.
    await close();
    await call(({ omega }) => { omega.storage.set('appearance', 'dark'); });
    await open();

    assert.deepStrictEqual(values((await look()).storageOptions), ['', 'trackingConsent', 'appearance'], 'reopening picks up the key written since, and replaces the options rather than stacking them');
  });

  test('Clear on a selected key drops that key and leaves the rest', async () => {
    const { page, press, look, open } = await boot({
      auth: false,
      storage: { trackingConsent: { status: 'granted' }, attribution: { utm_source: 'newsletter' } },
    });

    await open();
    await page.select(STORAGE, 'trackingConsent');
    await press('Clear');
    const { stored, storageOptions, storageTarget } = await look();

    assert.deepStrictEqual(stored, { attribution: { utm_source: 'newsletter' } }, 'only the targeted key leaves the blob');
    assert.deepStrictEqual(values(storageOptions), ['', 'attribution'], 'its option goes with it, and the surviving key keeps its own');
    assert.strictEqual(storageTarget, '', 'the selection falls back to All');
  });

  test('Clear on All wipes the whole blob', async () => {
    const { press, look, open } = await boot({
      auth: false,
      storage: { trackingConsent: { status: 'granted' }, attribution: { utm_source: 'newsletter' } },
    });

    await open();
    await press('Clear');
    const { stored, storageOptions } = await look();

    assert.deepStrictEqual(stored, {}, 'the blob is empty');
    assert.deepStrictEqual(storageOptions.map(({ label }) => label), ['All (0 keys)'], 'no per-key option survives it, and All says so');
  });

  test('Log prints the parsed target, not a string dump', async () => {
    const blob = { trackingConsent: { status: 'granted' } };
    const { call, page, press, open } = await boot({ auth: false, storage: blob });

    await open();
    await call(() => {
      window.__lines = [];
      console.log = (...args) => { window.__lines.push(args); };
    });
    const lines = () => call(() => window.__lines);

    await press('Log');
    assert.deepStrictEqual(await lines(), [
      // The runtime log tag (docs/shared/logging.md), what it is, and the value
      // itself: devtools has to be able to explore it.
      ['[@omega.js/web:dev-palette]', 'storage:', blob],
    ]);

    await page.select(STORAGE, 'trackingConsent');
    await press('Log');
    assert.deepStrictEqual((await lines()).at(-1), ['[@omega.js/web:dev-palette]', 'storage.trackingConsent:', blob.trackingConsent], 'a keyed target says which key, and prints that value, still explorable');
  });
});
