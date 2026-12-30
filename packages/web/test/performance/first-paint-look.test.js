/**
 * A page is dark or light from its first paint: the ground a visitor sees before
 * the whole sheet has come is the one the page ends up with, and so is the color of
 * a band that opens it. Every page here is a production build's, opened with only
 * what its head prints.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const cheerio = require('cheerio');
const { describe, test, casePage, mkTmp, ownEnv } = require('@omega.js/web/test');

const { buildSite } = require('../../dist/build.js');
const { loadSiteData } = require('../../dist/consumer.js');
const { changeMedia } = require('../../dist/vendor/devkit/test/case-page.js');
const { buildSite: renderSite } = require('../lib/build.js');
const { once, asLoaded, assetRoutes, dropGoogleFonts } = require('../lib/built-page.js');
const { ownSite } = require('../lib/own-site.js');
const { webTarget, CLIENT_ENTRY } = require('../lib/web-target.js');

const THEMES = ['classy', 'newsflash', 'neobrutalism'];
const ORIGIN = 'https://brand.test';

const CASES = [
  { name: 'a dark brand on a light system is dark', appearance: 'dark', system: 'light', look: 'dark' },
  { name: 'a brand that says nothing is dark on a dark system', system: 'dark', look: 'dark' },
  { name: 'a visitor who chose dark sees dark on a light system', saved: 'dark', system: 'light', look: 'dark' },
  { name: 'a visitor who chose light sees light on a dark system', saved: 'light', system: 'dark', look: 'light' },
];

// A page of a light brand that is dark by its own config, and one that says nothing
const NIGHT = `---
layout: frontend/core/base
permalink: /night
config:
  theme:
    appearance: dark
---
<h1>Night</h1>
`;
const DAY = `---
layout: frontend/core/base
permalink: /day
---
<h1>Day</h1>
`;

const sites = new Map();
const brands = new Map();
const grounds = new Map();

/** The site data of a brand in this theme, its config read as a build reads it. */
function siteDataOf(theme, appearance) {
  const target = webTarget({
    'config/omega.json5': JSON.stringify({
      brand: { id: 'look', name: 'Look', url: ORIGIN, description: 'A brand to look at.' },
      theme: { id: theme, appearance },
      targets: { web: { type: 'web' } },
    }),
  });

  return loadSiteData(target, { environment: 'production', env: ownEnv({ OMEGA_HOME: mkTmp('omega-look-home-') }) });
}

/** The production build of a site with the two pages, its home page the theme's own, built once per theme and only read. */
const builtSite = (theme) => once(sites, theme, async () => {
  const consumerDir = ownSite();
  fs.mkdirSync(path.join(consumerDir, 'pages'));
  fs.writeFileSync(path.join(consumerDir, 'pages', 'night.html'), NIGHT);
  fs.writeFileSync(path.join(consumerDir, 'pages', 'day.html'), DAY);

  const outDir = mkTmp('omega-first-paint-look-');
  const { manifest } = await buildSite({
    env: ownEnv({ OMEGA_ENVIRONMENT: 'production' }), consumerDir, siteData: siteDataOf(theme), outDir, clientEntry: CLIENT_ENTRY,
  });

  return { consumerDir, outDir, manifest };
});

/**
 * The pages of a brand in this theme, by their addresses, rendered once over the theme's build: no appearance changes it.
 * @param {string} theme
 * @param {string} [appearance] - its `theme.appearance`; none leaves it unsaid
 * @returns {Promise<Map<string, string>>}
 */
const brandPages = (theme, appearance) => once(brands, `${theme} ${appearance}`, async () => {
  const { consumerDir, manifest } = await builtSite(theme);
  return renderSite(consumerDir, siteDataOf(theme, appearance), { environment: 'production', assetManifest: manifest }, 'first-paint-look');
});

/**
 * The page before anything has come that its head only asks for: no main sheet, and no
 * script but the ones printed in the head, with the build snapshot they read.
 */
function asFirstPainted(html) {
  const $ = cheerio.load(html);
  $('body script, script[src]:not([src^="/build.js"]), noscript, img, source, iframe').remove();
  $('link').not('[rel="stylesheet"]').remove();
  dropGoogleFonts($);
  // The first element of the body, so it reads the mark before any other part of the body can set one
  $('body').prepend('<script>window.markAtBody = document.documentElement.getAttribute("data-bs-theme");</script>');

  return $.html();
}

/** Runs in the page: its ground, the color the band that opens it is seen in, and the mark its body started with. */
function look() {
  const ground = getComputedStyle(document.body).backgroundColor;
  const $band = document.querySelector('main section');
  const painted = $band ? getComputedStyle($band).backgroundColor : null;

  // A band with no color of its own shows the page's
  return { ground, band: painted === 'rgba(0, 0, 0, 0)' ? ground : painted, markAtBody: window.markAtBody };
}

/**
 * One page, open before a visitor.
 * @param {string} address
 * @param {object} visit
 * @param {string} visit.theme
 * @param {string} [visit.appearance] - the brand's `theme.appearance`
 * @param {string} visit.system - what the visitor's system says, `light` or `dark`
 * @param {string} [visit.saved] - what they chose on an earlier visit
 * @param {(html: string) => string} stage - how far the page has come
 * @returns {Promise<object>} puppeteer's page
 */
async function opened(address, { theme, appearance, system, saved }, stage) {
  const { outDir } = await builtSite(theme);
  const pages = await brandPages(theme, appearance);
  const { call, page } = await casePage({
    url: `${ORIGIN}/start`,
    media: { 'prefers-color-scheme': system },
    routes: {
      ...assetRoutes(outDir),
      '/build.js': { body: pages.get('/build.js') },
      [address]: { body: stage(pages.get(address)) },
    },
  });
  if (saved) await call((_, preference) => { localStorage.setItem('_manager', JSON.stringify({ appearance: { preference } })); }, saved);
  await page.goto(`${ORIGIN}${address}`);

  return page;
}

/** What a visitor sees of one page, as `look` answers it; it takes what `opened` does. */
const seen = async (...visit) => (await opened(...visit)).evaluate(look);

const firstPaint = (address, visit) => seen(address, visit, asFirstPainted);

/** The same page once its whole sheet is there, in the system's mode. */
const wholePage = (address, visit) => seen(address, visit, (html) => asLoaded(html, visit.system));

/** A theme's two grounds, `light` and `dark`, as a page shows them once the whole sheet is there. */
const groundsOf = (theme) => once(grounds, theme, async () => {
  const [light, dark] = await Promise.all(['light', 'dark'].map((system) => wholePage('/day', { theme, system })));
  assert.notStrictEqual(light.ground, dark.ground, `${theme} has a ground for each mode`);
  return { light: light.ground, dark: dark.ground };
});

describe('first-paint-look', () => {
  for (const theme of THEMES) {
    for (const { name, look: expected, ...visit } of CASES) {
      test(`${name} from its first paint: ${theme}`, async () => {
        const { ground } = await firstPaint('/day', { theme, ...visit });

        assert.strictEqual(ground, (await groundsOf(theme))[expected], `the ${expected} ground`);
      });
    }
  }

  test('one dark page of a light brand is dark from its first paint, and the next page light', async () => {
    const { light, dark } = await groundsOf('classy');

    const night = await firstPaint('/night', { theme: 'classy', appearance: 'light', system: 'light' });
    const day = await firstPaint('/day', { theme: 'classy', appearance: 'light', system: 'dark' });

    assert.deepStrictEqual({ night: night.ground, day: day.ground }, { night: dark, day: light });
  });

  test('the mark of a visitor who chose dark is set before the body starts', async () => {
    const { markAtBody } = await firstPaint('/day', { theme: 'classy', system: 'light', saved: 'dark' });

    assert.strictEqual(markAtBody, 'dark');
  });

  test('an open page of a brand that says nothing turns dark with the system, before any script but its head\'s has come', async () => {
    const page = await opened('/day', { theme: 'classy', system: 'light' }, asFirstPainted);
    const mark = () => page.evaluate(() => document.documentElement.getAttribute('data-bs-theme'));
    assert.strictEqual(await mark(), 'light');

    await changeMedia(page, { 'prefers-color-scheme': 'dark' });

    assert.strictEqual(await mark(), 'dark');
  });

  test('the band that opens neobrutalism\'s home page has its color from the first paint', async () => {
    const visit = { theme: 'neobrutalism', system: 'light' };
    const whole = await wholePage('/', visit);
    assert.notStrictEqual(whole.band, whole.ground, 'the band has a color of its own');

    const { band } = await firstPaint('/', visit);

    assert.strictEqual(band, whole.band);
  });
});
