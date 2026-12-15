/**
 * The 404 page counts the miss: `page_not_found` carries the path the visitor
 * asked for, exactly once per load, the trailing-slash fixer's reload included.
 * A census keeps the fire on the 404 page's own module, where a normal page
 * never loads it.
 *
 * The REAL facade, catalog and adapters run, with `gtag` as the assertion: who
 * hears an event is the catalog's call, so stubbing it would prove nothing about
 * a page that must reach GA4.
 */
const assert = require('node:assert/strict');
const { describe, test, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const fs = require('node:fs');
const path = require('node:path');

const { brandPage } = require('../lib/brand-page.js');
const { WEB, CORE_DIR, THEMES_DIR } = require('../lib/web-target.js');
const CORE_JS = path.join(CORE_DIR, 'js');
const PAGE_ENTRY = path.join(CORE_JS, 'pages', '404', 'index.js');
const PIXELS = path.join(__dirname, '..', 'lib', 'page', 'pixels.js');

// The census roots: every tree of ours a page can load js from: web's own
// modules, the boot runtime every generated bundle imports, and the theme
// entries a page pulls in with its skin. dev-palette/hooks-guard.test.js's roots, minus
// the shared client (the runtimes without pages fire their own screen events).
const SCAN_ROOTS = [
  CORE_JS,
  path.join(WEB, 'runtime'),
  THEMES_DIR,
];

// Vendored upstream trees sitting inside a scan root: Bootstrap's own source
// and its Sass harness are third-party code, not ours to rule on.
const SCAN_EXCLUDES = [
  path.join(THEMES_DIR, 'bootstrap', 'js'),
  path.join(THEMES_DIR, 'bootstrap', 'scss'),
];

/**
 * Land on a dead URL and run the page's real module over it. `tracked` is what
 * GA4 was told, `shown` the address on the page, `sentTo` each place the page
 * went next: the fixer's, whose timer runs inside the same call.
 */
async function land(href, routes) {
  const { call, requests } = await brandPage({
    url: href,
    html: '<code id="page-url"></code>',
    routes,
    // An opt-out region grants everything; a denied category is consent/gating.test.js.
    timeZone: 'America/New_York',
    modules: { notFound: PAGE_ENTRY, pixels: PIXELS },
    config: PAGE_CONFIG,
  });

  const landed = await call(async ({ notFound, pixels }) => {
    pixels.install(['gtag']);

    const sentTo = [];
    navigation.addEventListener('navigate', (event) => sentTo.push(event.destination.url));
    await notFound.default();
    // Armed after the fixer's 1 ms timer, so it runs after it.
    await new Promise((resolve) => setTimeout(resolve, 10));

    return { tracked: pixels.told, sentTo, shown: document.getElementById('page-url').innerText };
  });

  return { ...landed, requests };
}

describe('page-not-found', () => {
  test('only the 404 page module counts a miss: a normal page cannot', async () => {
    // `page_not_found` belongs to the one page that IS the miss. A shared module
    // firing it (main.js, a core module, a lib, a THEME entry: themes ship
    // first-party js that every page of that skin loads) would count every page
    // view on the site as a dead link, which is the failure this census catches.
    const offenders = [];

    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);

        if (entry.isDirectory()) {
          if (SCAN_EXCLUDES.includes(full)) {
            continue;
          }
          walk(full);
          continue;
        }
        if (!/\.m?js$/.test(entry.name)) {
          continue;
        }
        if (fs.readFileSync(full, 'utf8').includes('page_not_found')) {
          offenders.push(path.relative(WEB, full));
        }
      }
    };

    SCAN_ROOTS.forEach(walk);

    assert.deepStrictEqual(offenders, [path.join('core', 'js', 'pages', '404', 'index.js')], 'page_not_found belongs to the 404 page module alone: a shared module firing it counts every page view as a dead link');
  });

  test('a dead link counts one page_not_found, carrying the path asked for', async () => {
    const { tracked, sentTo, shown } = await land('https://brand.test/blog/moved-post?ref=newsletter');

    assert.deepStrictEqual(tracked, [['gtag', 'event', 'page_not_found', { path: '/blog/moved-post' }]], 'the miss reaches GA4 once, under the canonical name, with the missed path');
    assert.deepStrictEqual(sentTo, [], 'a path with no trailing slash is not rewritten');
    assert.strictEqual(shown, 'https://brand.test/blog/moved-post?ref=newsletter', 'and the visitor is shown what they asked for');
  });

  test('the trailing-slash fixer counts the path asked for, exactly once', async (t) => {
    // The fixer REWRITES the url it then reloads (`url.pathname` loses its slash),
    // so the payload's path says which side of the fixer the count happened on:
    // `/blog/moved-post/` is the visitor's own path, and `/blog/moved-post` would
    // mean the count read the corrected url instead.

    // That value is the assertion, not the call order: the reload is deferred
    // through setTimeout, so ANY synchronous fire precedes it and a sequence
    // assertion could never fail. The reload must also not turn one miss into two.
    // The fixer's address is aborted, so the page stays to be read.
    const { tracked, sentTo, requests } = await land('https://brand.test/blog/moved-post/', { 'GET /blog/moved-post': { abort: true } });

    assert.deepStrictEqual(tracked, [['gtag', 'event', 'page_not_found', { path: '/blog/moved-post/' }]], 'the path the visitor asked for is the one counted, slash and all');
    assert.deepStrictEqual(sentTo, ['https://brand.test/blog/moved-post?404Fixer=trailing-slash'], 'and the fixer still runs');
    await t.waitFor(() => assert.deepStrictEqual(requests('/blog/moved-post').map(({ url }) => url), sentTo, 'the browser really goes there'), { timeout: SPAWN_TIMEOUT });
  });
});
