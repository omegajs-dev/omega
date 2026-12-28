/**
 * A page that runs the scripts a site ships, started by the page itself as a visitor's browser starts
 * them: the main bundle with its theme and sections, and the page module of its address. The real asset
 * build makes them, once per theme in a process.
 */
const fs = require('node:fs');
const path = require('node:path');
const cheerio = require('cheerio');
const { casePage, mkTmp, PAGE_CONFIG } = require('@omega.js/web/test');

const { buildAssets, resolvePageAsset } = require('../../dist/assets.js');
const { assetLayers } = require('../../dist/layers.js');
const { CORE_DIR, THEMES_DIR } = require('./web-target.js');

// The cookie box is off beside what PAGE_CONFIG turns off: it would lie over what a case is about.
const CONFIG = { ...PAGE_CONFIG, consent: { enabled: false } };

const built = new Map();

/** The manifest of a site in this theme that adds nothing of its own, and a route for each script it names. */
async function build(theme) {
  const outDir = mkTmp(`omega-running-page-${theme}-`);
  const { js } = await buildAssets({
    ...assetLayers({ consumerDir: mkTmp('omega-running-site-'), siteData: { theme: { id: theme } } }),
    themesDir: THEMES_DIR,
    coreDir: CORE_DIR,
    outDir,
    dev: true,
    only: 'js',
  });
  const files = fs.readdirSync(outDir, { recursive: true }).map(String).filter((file) => file.endsWith('.js'));

  return {
    js,
    routes: Object.fromEntries(files.map((file) => [`/${file.split(path.sep).join('/')}`, { body: fs.readFileSync(path.join(outDir, file), 'utf8') }])),
  };
}

/**
 * The document of one page of the site.
 * @param {object} options
 * @param {string} options.body - What the page shows.
 * @param {string} [options.address] - Its path, `/` by default.
 * @param {string} [options.theme] - The site's, classy by default.
 * @returns {Promise<{html: string, routes: object}>} It, and what answers for its scripts.
 */
async function sitePage({ body, address = '/', theme = 'classy' }) {
  if (!built.has(theme)) built.set(theme, build(theme));
  const { js, routes } = await built.get(theme);
  // In the order a page of the site has them
  const scripts = [js.firstPaint, js.main, ...(resolvePageAsset(js.pages, address.slice(1) || 'index') ?? [])];
  // A page would ask for each of its pictures, and none is served here
  const $ = cheerio.load(body, null, false);
  $('i, img').remove();

  return {
    html: `<html data-page-path="${address}" data-page-loading="true">
      <head><script>window.OMEGA_BUILD_JSON = ${JSON.stringify({ config: CONFIG })};</script></head>
      <body>${$.html()}${scripts.map((src) => `<script type="module" src="${src}"></script>`).join('\n')}</body>
    </html>`,
    routes,
  };
}

/**
 * Open one.
 * @param {object} options - What `sitePage` takes, and:
 * @param {Object<string, object|Function>} [options.routes] - What answers its other requests.
 * @returns {Promise<object>} What `casePage` hands back.
 */
async function runningPage({ routes = {}, address = '/', ...options }) {
  const site = await sitePage({ address, ...options });

  return casePage({ url: `https://brand.test${address}`, html: site.html, routes: { ...site.routes, ...routes } });
}

module.exports = { runningPage, sitePage };
