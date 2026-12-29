/**
 * Google's ads behind the visitor's answer, on a page wired by the site's real `main.js`: the
 * real banner, the real record and the real slot. Google's script is asked for only while the
 * answer in effect allows marketing, and a yes on the banner fills a slot already on the page.
 * A look at the cookie settings is no answer, for the ads and for all else that waits for one.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, happensWithin, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { clientConfig } = require('../../dist/vendor/config/index.js');
const { brandPage } = require('../lib/brand-page.js');
const { CORE_DIR } = require('../lib/web-target.js');

const GOOGLE = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js';
const AD_SERVER = 'https://verts.example.com';

const CONFIG = {
  ...PAGE_CONFIG,
  advertising: {
    providers: { adsense: { client: 'ca-pub-1234567890', displaySlot: '1111111111' }, inhouse: { source: AD_SERVER } },
    fallback: 'inhouse',
  },
};

// The live site of a brand that counts its visitors with each provider, and records every visit.
const MEASURED = {
  ...clientConfig({
    analytics: { providers: { google: { id: 'G-TEST123' }, meta: { id: '1234567890' }, tiktok: { id: 'TTTEST' } } },
    monitoring: { providers: { sentry: { dsn: 'https://key@o1.ingest.sentry.io/1', tracesSampleRate: 0, replaysSessionSampleRate: 1, replaysOnErrorSampleRate: 1 } } },
  }),
  environment: 'production',
  backend: false,
};

// The two servers as the network answers them: Google has an ad for every slot, the ad server one of the brand's own.
const ROUTES = {
  [GOOGLE]: { body: 'window.adsbygoogle = { push: () => document.querySelector(\'ins.adsbygoogle\').setAttribute(\'data-ad-status\', \'filled\') };' },
  [`${AD_SERVER}/omega/verts/serve`]: { body: '<script>parent.postMessage({ type: \'omega-vert:set-dimensions\', height: 100 }, \'*\');</script>' },
};

/**
 * A visitor's page with one slot in view, once an ad stands in it.
 * @param {object} t - The case's context.
 * @param {object} options
 * @param {string} options.timeZone - Where the visitor is.
 * @param {object} [options.stored] - The answer they gave on an earlier visit.
 * @param {object} [options.client] - The brand's `client` section.
 * @param {object} [options.config] - More of its config.
 */
async function visit(t, { timeZone, stored = null, client = {}, config: more = {} }) {
  const { call, page, requests } = await brandPage({
    timeZone,
    html: '<html data-page-path="/"><body><div id="slot" class="omega-vert-unit" data-omega-vert="display"></div></body></html>',
    routes: ROUTES,
    modules: { main: path.join(CORE_DIR, 'js', 'main.js'), gate: path.join(__dirname, '..', 'lib', 'page', 'gating.js') },
    stubs: { '__theme__/_theme.js': "export { default } from '__main_assets__/themes/base/_theme.js';" },
  });
  await call(async ({ main, omega }, config, answer) => {
    // Error reporting, and the recorder with it, stays off in a driven browser
    Object.defineProperty(navigator, 'webdriver', { value: false });
    if (answer) omega.storage.set('trackingConsent', answer);
    await omega.initialize(config);
    await main.default({ omega, options: { paths: { pagePath: '/' } } });
    omega.verts.mount(document.querySelector('#slot'));
  }, { ...CONFIG, ...more, client }, stored);

  // Whose ad stands in the slot, and how often Google was asked.
  const seen = async () => ({
    ads: await call(() => Array.from(document.querySelector('#slot').children, ({ tagName }) => (tagName === 'INS' ? 'google' : 'own'))),
    asked: requests(GOOGLE).length,
  });
  await t.waitFor(async () => assert.notDeepStrictEqual((await seen()).ads, []), { timeout: SPAWN_TIMEOUT });

  // All that hangs on the answer: the slot, the recorder, each provider's script and what Google was told, and the answer.
  const measured = async () => ({
    ...await seen(),
    ...await call(async ({ omega, gate }) => {
      const { injected, dataLayer } = await gate.read();
      return {
        records: omega.sentry.Sentry.getReplay()?.getRecordingMode() !== undefined,
        scripts: injected.map((src) => new URL(src).host).sort(),
        told: dataLayer.filter(([command]) => command === 'consent').map(([, , flags]) => flags.ad_storage),
        stored: omega.storage.get('trackingConsent'),
      };
    }),
  });

  /** What is there before a press on the tab of the cookie settings, and once the panel has stood there for a while. */
  async function openSettings() {
    await t.waitFor(async () => assert.ok(await call(({ omega }) => omega.sentry.initialized)), { timeout: SPAWN_TIMEOUT });
    const before = await measured();
    await page.click('.omega-consent__tab');
    await page.waitForSelector('.omega-consent', { timeout: SPAWN_TIMEOUT });
    await happensWithin(t, async () => assert.notDeepStrictEqual(await measured(), before), { timeout: 750, interval: 50 });
    return { before, after: await measured() };
  }

  return { page, seen, openSettings, hasBanner: () => call(() => document.querySelector('.omega-consent') !== null) };
}

const OWN_AD = { ads: ['own'], asked: 0 };
const GOOGLES_AD = { ads: ['google'], asked: 1 };

describe('verts-consent', () => {
  test('in Berlin Google is not asked before an answer, and Accept fills the slot with no reload', async (t) => {
    const { page, seen } = await visit(t, { timeZone: 'Europe/Berlin' });
    assert.deepStrictEqual(await seen(), OWN_AD);

    await page.click('.omega-consent__accept');
    await t.waitFor(async () => assert.deepStrictEqual(await seen(), GOOGLES_AD), { timeout: SPAWN_TIMEOUT });
  });

  test('in Berlin a yes to Analytics alone leaves the slot to the own ad', async (t) => {
    const { page, seen } = await visit(t, { timeZone: 'Europe/Berlin' });
    await page.click('.omega-consent__customize');
    await page.click('#omega-consent-analytics');
    assert.deepStrictEqual(await seen(), OWN_AD);
  });

  test('in Berlin a brand with no banner gets no ad from Google, since nobody can say yes', async (t) => {
    const { seen, hasBanner } = await visit(t, { timeZone: 'Europe/Berlin', client: { consent: { enabled: false } } });
    assert.deepStrictEqual({ ...await seen(), banner: await hasBanner() }, { ...OWN_AD, banner: false });
  });

  test('in New York, where no yes is needed, Google is asked at once', async (t) => {
    const { seen } = await visit(t, { timeZone: 'America/New_York' });
    assert.deepStrictEqual(await seen(), GOOGLES_AD);
  });

  test('in New York a no to marketing from an earlier visit holds', async (t) => {
    const stored = { analytics: true, marketing: false, region: 'opt-out', timestamp: '2026-12-01T09:00:00.000Z', version: 1 };
    const { seen } = await visit(t, { timeZone: 'America/New_York', stored });
    assert.deepStrictEqual(await seen(), OWN_AD);
  });

  test('in New York a look at the cookie settings leaves a no as it is: no ad of Google\'s, no recording and no pixel', async (t) => {
    const stored = { analytics: false, marketing: false, region: 'opt-out', timestamp: '2026-12-01T09:00:00.000Z', version: 1 };
    const { openSettings } = await visit(t, { timeZone: 'America/New_York', stored, config: MEASURED });
    const { before, after } = await openSettings();

    assert.deepStrictEqual(before, { ...OWN_AD, records: false, scripts: [], told: ['denied'], stored }, 'the premise');
    assert.deepStrictEqual(after, before);
  });

  test('in Berlin a look at the cookie settings stops nothing of what a yes let run', async (t) => {
    const stored = { analytics: true, marketing: true, region: 'opt-in', timestamp: '2026-12-01T09:00:00.000Z', version: 1 };
    const { openSettings } = await visit(t, { timeZone: 'Europe/Berlin', stored, config: MEASURED });
    const { before, after } = await openSettings();

    const scripts = ['analytics.tiktok.com', 'connect.facebook.net', 'pagead2.googlesyndication.com', 'www.googletagmanager.com'];
    assert.deepStrictEqual(before, { ...GOOGLES_AD, records: true, scripts, told: ['granted'], stored }, 'the premise');
    assert.deepStrictEqual(after, before);
  });
});
