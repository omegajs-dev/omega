/**
 * The provider gate (`core/js/core/analytics-loader.js`).
 *
 * The chrome ships no loader, and the runtime injects one only for a category the
 * visitor's consent allows: nobody is counted before they answer. Google Consent Mode:
 * `consent default` is in dataLayer BEFORE gtag.js could read it, and a later change
 * pushes an `update` even when nothing loads. Each pixel hears the PAGE VIEW from the
 * catalog, once per page load; GA4 is left to its own `config` command.
 *
 * The providers' scripts are asked for and answered with nothing, so each queue
 * stays as the page filled it.
 */
const assert = require('node:assert/strict');
const { describe, test, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const fs = require('node:fs');
const path = require('node:path');
const { ANALYTICS_PROVIDERS, clientConfig } = require('../../../dist/vendor/config/index.js');

const { brandPage } = require('../../lib/brand-page.js');
const { CORE_DIR } = require('../../lib/web-target.js');
const CORE_JS = path.join(CORE_DIR, 'js');

const MODULES = {
  loader: path.join(CORE_JS, 'core', 'analytics-loader.js'),
  consent: path.join(CORE_JS, 'libs', 'tracking-consent.js'),
  gate: path.join(__dirname, '..', '..', 'lib', 'page', 'gating.js'),
};

const IDS = { google: 'G-TEST123', meta: '1234567890', tiktok: 'TTTEST' };

// The host each provider's script comes from.
const SCRIPT_HOSTS = { 'www.googletagmanager.com': 'google', 'connect.facebook.net': 'meta', 'analytics.tiktok.com': 'tiktok' };

/** A page's client config with these ids, a provider left out having none. */
const configWith = (ids) => ({
  ...PAGE_CONFIG,
  // The build's own bake, so the provider rows ride it as analytics.capabilities
  ...clientConfig({
    analytics: {
      providers: Object.fromEntries(Object.keys(IDS).map((provider) => [provider, ids[provider] ? { id: ids[provider] } : {}])),
    },
  }),
});

/** Boot the real loader in one region with one set of configured ids; `answer` is the visitor's, in a later click. */
async function boot({ timeZone = 'America/New_York', ids = IDS, storage = {}, html } = {}) {
  const { call, requests } = await brandPage({ timeZone, html, modules: MODULES });

  await call(async ({ loader, omega }, config, stored) => {
    omega.storage.set('', stored);
    await omega.initialize(config);
    loader.default({ omega });
  }, configWith(ids), storage);

  return {
    requests,
    answer: (choices) => call(({ consent }, given) => { consent.setTrackingConsent(given); }, choices),
    async read() {
      const { injected, dataLayer, meta, tiktok } = await call(({ gate }) => gate.read());
      return {
        injected,
        dataLayer,
        // Which provider each injected script belongs to, in order.
        loaded: injected.map((src) => SCRIPT_HOSTS[new URL(src).host] ?? src),
        consentCommands: (dataLayer ?? []).filter(([command]) => command === 'consent'),
        metaCalls: meta,
        tiktokCalls: tiktok,
      };
    },
  };
}

// The scripts of the providers as this case answers them: each notes the address it finds, which is what it counts.
const SCRIPTS = ['https://www.googletagmanager.com/gtag/js', 'https://connect.facebook.net/en_US/fbevents.js', 'https://analytics.tiktok.com/i18n/pixel/events.js'];
const NOTES_ADDRESS = { headers: { 'content-type': 'text/javascript' }, body: 'window.counted = [...(window.counted ?? []), location.href];' };

// What a page can be opened with that signs somebody in.
const CREDENTIALS = ['authCustomToken', 'authPrivateKey', 'authToken'];

/**
 * Open a page with the query `opened`, and check that each provider counts it, and the visit keeps
 * it as its first page, with the query `counted`. The real main.js, since what counts here is what
 * a page runs first.
 */
async function countedAs(t, at, { opened, counted }) {
  const { call } = await brandPage({
    url: `https://brand.test${at}?${opened}`,
    html: `<html data-page-path="${at}"><body></body></html>`,
    timeZone: 'America/New_York',
    routes: Object.fromEntries(SCRIPTS.map((address) => [address, NOTES_ADDRESS])),
    modules: { main: path.join(CORE_JS, 'main.js') },
    stubs: { '__theme__/_theme.js': "export { default } from '__main_assets__/themes/base/_theme.js';" },
    config: { ...configWith(IDS), environment: 'production' },
  });

  await call(({ main, omega }, pagePath) => main.default({ omega, options: { paths: { pagePath } } }).then(() => {}), at);
  const read = () => call(({ omega }) => ({ counted: window.counted ?? [], first: omega.storage.get('attribution.first.url') }));

  const shown = `https://brand.test${at}?${counted}`;
  await t.waitFor(async () => assert.deepStrictEqual(await read(), { counted: SCRIPTS.map(() => shown), first: shown }, opened), { timeout: SPAWN_TIMEOUT });
}

const DENIED = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' };
const GRANTED = { ad_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'granted', analytics_storage: 'granted' };

describe('consent-gating', () => {
  test('the loader itself counts nothing: it makes no raw call', () => {
    // TikTok's half looks the same ON THE WIRE as a raw `ttq.page()`, which is the
    // point of the mapping, so the loader gets its own pin. It fires no pixel
    // itself: the fire belongs to the facade, behind the catalog and the
    // per-event consent gate.
    const loader = fs.readFileSync(MODULES.loader, 'utf8');
    // Comment lines dropped: a call NAMED in that file's prose is no call.
    const code = loader.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');

    assert.ok(!/ttq\.page\(/.test(code), 'no raw ttq.page() at pixel init');
    assert.ok(!/fbq\('track'/.test(code), 'no raw fbq track at pixel init');
    assert.ok(code.includes('countPageView('), 'the page view goes through the facade');
  });

  test('the chrome ships no provider loader of its own', () => {
    // A loader in the chrome makes the banner decorative. It ships no stub
    // either: the transport checks `typeof` per provider, and a stub would
    // fake a provider that never loaded.
    const foot = fs.readFileSync(path.join(CORE_DIR, '_includes', 'core', 'foot.html'), 'utf8');

    assert.ok(!foot.includes('googletagmanager.com/gtag/js'), 'no gtag.js tag in the chrome');
    assert.ok(!foot.includes('connect.facebook.net'), 'no Meta pixel snippet in the chrome');
    assert.ok(!foot.includes('analytics.tiktok.com'), 'no TikTok pixel snippet in the chrome');
    assert.ok(!foot.includes('facebook.com/tr?id='), 'and no ungated <noscript> tracking pixel');
  });

  test('opt-in region: nothing loads, and Consent Mode is denied by default', async () => {
    const { loaded, consentCommands, dataLayer } = await (await boot({ timeZone: 'Europe/Berlin' })).read();

    assert.deepStrictEqual(loaded, [], 'no provider script is injected before a grant');
    assert.deepStrictEqual(consentCommands, [['consent', 'default', DENIED]], 'the default is queued, denied');

    // Queued BEFORE anything else gtag-related, which is the whole point: gtag.js
    // reads the head of dataLayer when it loads.
    assert.strictEqual(dataLayer[0][1], 'default', 'the consent default is the first thing in dataLayer');
  });

  test('opt-in region: Accept injects the loaders and updates Consent Mode', async (t) => {
    const gate = await boot({ timeZone: 'Europe/Berlin' });

    await gate.answer({ analytics: true, marketing: true });
    const { loaded, injected, consentCommands, dataLayer, metaCalls } = await gate.read();

    assert.deepStrictEqual(loaded.toSorted(), ['google', 'meta', 'tiktok'], 'all three load, with no reload');
    assert.deepStrictEqual(consentCommands, [['consent', 'default', DENIED], ['consent', 'update', GRANTED]], 'and the tag is told the flags flipped');

    assert.ok(injected.some((src) => src.includes(`id=${IDS.google}`)), 'gtag.js carries the configured id');
    assert.ok(injected.some((src) => src.includes(`sdkid=${IDS.tiktok}`)), 'the TikTok pixel carries its sdkid');
    assert.ok(dataLayer.some((entry) => entry[0] === 'config' && entry[1] === IDS.google), 'GA4 is configured');
    assert.deepStrictEqual(metaCalls[0], ['init', IDS.meta], 'the Meta pixel is initialized');

    await t.waitFor(() => assert.deepStrictEqual(gate.requests().map(({ url }) => url).toSorted(), injected.toSorted(), 'the browser asks for each of them'), { timeout: SPAWN_TIMEOUT });
  });

  // ─── The page view ───
  test('the page view is the facade\'s fire, never a raw pixel call', async () => {
    // Meta's and TikTok's page view rides the facade like every other event, so
    // it passes the catalog, the per-event consent gate and the dedupe ids,
    // never a raw `fbq('track', 'PageView')` / `ttq.page()` from the loader.
    const { metaCalls, tiktokCalls, dataLayer } = await (await boot({ timeZone: 'America/New_York' })).read();

    assert.deepStrictEqual(metaCalls, [['init', IDS.meta], ['track', 'PageView', {}]], 'Meta hears its standard PageView through the transport, once, after the init');

    assert.deepStrictEqual(tiktokCalls, [['page']], 'TikTok keeps its own documented method: the catalog names it and the TRANSPORT calls it');

    assert.deepStrictEqual(dataLayer.filter(([command]) => command === 'event'), [], 'GA4 counts the page view off its own `config` command, so nothing fires it a second time');
  });

  test('a page opened with a credential in its address is counted, and kept as the visit\'s first page, without it', async (t) => {
    for (const name of CREDENTIALS) {
      await countedAs(t, '/signin', { opened: `${name}=a-credential&returnUrl=%2Fpricing`, counted: 'returnUrl=%2Fpricing' });
    }
  });

  test('so is a page whose own link carries something private, in any language, and any other page keeps the same names', async (t) => {
    await countedAs(t, '/portal/email-preferences', { opened: 'email=YWRhQGJyYW5kLnRlc3Q&asmId=MjQwNzc&sig=signed', counted: 'asmId=MjQwNzc' });
    await countedAs(t, '/connections/callback', { opened: 'code=one-time&state=sealed&scope=mail', counted: 'scope=mail' });
    await countedAs(t, '/es/connections/callback', { opened: 'code=one-time&state=sealed&scope=mail', counted: 'scope=mail' });

    const common = 'code=SPRING&state=CA&email=on&sig=blue';
    await countedAs(t, '/pricing', { opened: common, counted: common });
  });

  // The extension's token stays in that page's address, and a pixel counts an address again when it changes.
  test('no provider runs on /token, in any language, whatever the visitor agreed to', async () => {
    for (const at of ['/token', '/es/token']) {
      const { loaded, dataLayer, metaCalls, tiktokCalls } = await (await boot({ html: `<html data-page-path="${at}"><body></body></html>` })).read();

      assert.deepStrictEqual({ loaded, dataLayer, metaCalls, tiktokCalls }, { loaded: [], dataLayer: null, metaCalls: [], tiktokCalls: [] }, at);
    }
  });

  test('a page view is counted once per pixel, however often consent is re-saved', async () => {
    const gate = await boot({ timeZone: 'Europe/Berlin' });

    await gate.answer({ analytics: true, marketing: true });
    await gate.answer({ analytics: true, marketing: true });
    const { metaCalls, tiktokCalls } = await gate.read();

    assert.deepStrictEqual(metaCalls.filter(([command]) => command === 'track'), [['track', 'PageView', {}]]);
    assert.deepStrictEqual(tiktokCalls, [['page']]);
  });

  test('a denied marketing category counts no page view at all', async () => {
    const gate = await boot({ timeZone: 'Europe/Berlin' });

    await gate.answer({ analytics: true, marketing: false });
    const { loaded, metaCalls, tiktokCalls } = await gate.read();

    assert.deepStrictEqual(loaded, ['google'], 'no marketing pixel exists to count one');
    assert.deepStrictEqual(metaCalls, [], 'and nothing is queued for one that never installed');
    assert.deepStrictEqual(tiktokCalls, []);
  });

  test('a category is gated on its OWN provider: analytics alone loads GA4 alone', async () => {
    const gate = await boot({ timeZone: 'Europe/Berlin' });

    await gate.answer({ analytics: true, marketing: false });
    const { loaded, consentCommands } = await gate.read();

    assert.deepStrictEqual(loaded, ['google'], 'the marketing pair stays unloaded');
    assert.deepStrictEqual(consentCommands.at(-1), ['consent', 'update', { ...DENIED, analytics_storage: 'granted' }], 'the ad_* flags stay denied; only analytics_storage flips');
  });

  test('each provider loads on its own row\'s consent category, and no other', async () => {
    const rows = Object.values(ANALYTICS_PROVIDERS);

    for (const row of rows) {
      const gate = await boot({ timeZone: 'Europe/Berlin' });

      await gate.answer({ analytics: false, marketing: false, [row.consentCategory]: true });
      const { loaded } = await gate.read();

      const sameCategory = rows.filter((other) => other.consentCategory === row.consentCategory).map((other) => other.id).sort();
      assert.deepStrictEqual(loaded.toSorted(), sameCategory, `granting ${row.consentCategory} alone loads ${row.id} and only the providers that share its category`);
    }
  });

  test('opt-out region: everything loads at boot and Consent Mode is granted', async () => {
    const { loaded, consentCommands } = await (await boot({ timeZone: 'America/New_York' })).read();

    assert.deepStrictEqual(loaded.toSorted(), ['google', 'meta', 'tiktok'], 'no wait: the banner is informational here');
    assert.deepStrictEqual(consentCommands, [['consent', 'default', GRANTED]]);
  });

  test('opt-out region: a Customize opt-out updates Consent Mode, and never loads more', async () => {
    const gate = await boot({ timeZone: 'America/New_York' });

    await gate.answer({ analytics: false, marketing: false });
    const { loaded, consentCommands } = await gate.read();

    // Revoking cannot unload a running script (there is no such thing), so the
    // promise is the tag being TOLD, and nothing new arriving.
    assert.deepStrictEqual(loaded.toSorted(), ['google', 'meta', 'tiktok'], 'no second injection');
    assert.deepStrictEqual(consentCommands.at(-1), ['consent', 'update', DENIED], 'the tag is told to stop');
  });

  test('a stored decision is honored at boot, ahead of the region default', async () => {
    const storage = {
      trackingConsent: { analytics: false, marketing: false, region: 'opt-out', timestamp: '2026-08-19T00:00:00.000Z', version: 1 },
    };

    const { loaded, consentCommands } = await (await boot({ timeZone: 'America/New_York', storage })).read();

    assert.deepStrictEqual(loaded, [], 'a visitor who opted out stays opted out on every later page');
    assert.deepStrictEqual(consentCommands, [['consent', 'default', DENIED]]);
  });

  test('a re-grant of a loaded category never injects twice', async () => {
    const gate = await boot({ timeZone: 'Europe/Berlin' });

    await gate.answer({ analytics: true, marketing: false });
    await gate.answer({ analytics: true, marketing: false });
    await gate.answer({ analytics: true, marketing: true });
    const { loaded } = await gate.read();

    assert.deepStrictEqual(loaded.toSorted(), ['google', 'meta', 'tiktok'], 'one script per provider, ever');
  });

  test('an unconfigured provider is never loaded, and no id means no queue at all', async () => {
    const partial = await (await boot({ timeZone: 'America/New_York', ids: { google: IDS.google } })).read();
    assert.deepStrictEqual(partial.loaded, ['google'], 'only the configured provider loads');

    const none = await (await boot({ timeZone: 'America/New_York', ids: {} })).read();
    assert.deepStrictEqual(none.loaded, []);
    assert.strictEqual(none.dataLayer, null, 'nothing configured, nothing installed');
  });
});
