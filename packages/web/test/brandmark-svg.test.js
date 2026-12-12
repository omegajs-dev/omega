/**
 * The VISIBLE logo prefers the shipped svg. `brand.images.brandmark` stays a
 * RASTER (payment providers and OG cards read it); every template rendering
 * the visible lockup (nav, footer, sidebar, auth cards, launch mark, checkout
 * head, email-preferences portal, extension installed page, download cards)
 * takes `assets/images/brand/brandmark.svg` when the build ships one, else the
 * configured raster. "When the build ships one" is a BUILD-TIME fact, resolved the way the
 * favicon links resolve theirs: the static lane reports what it is about to
 * ship, the build records it on the asset manifest, and the template reads
 * `assetManifest.brandmarkSvg`.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/web/test');
const jetpack = require('fs-jetpack');

const { resolveStaticDirs, brandmarkSvgUrl } = require('../dist/static-assets.js');
const { buildSite, buildWith, miniData, MINI } = require('./lib/build.js');
const { WEB } = require('./lib/web-target.js');

const SVG_URL = '/assets/images/brand/brandmark.svg';
const PNG_URL = '/assets/images/brand/brandmark.png';

// The mini fixture with a configured RASTER brandmark — the shape every
// in-repo brand config ships.
const rasterData = { ...miniData, brand: { ...miniData.brand, images: { brandmark: PNG_URL } } };

/**
 * The fixture asset manifest, optionally carrying the shipped svg url
 * (critical-css.test.js's manifestWith, same reason: the head's own links
 * ride along so nothing else in the page changes between cases).
 * @param {string|null} [brandmarkSvg]
 * @returns {object}
 */
function manifestWith(brandmarkSvg) {
  return {
    js: {
      main: '/assets/js/main-TEST.js',
      firstPaint: '/assets/js/first-paint-TEST.js',
      pages: {},
      layouts: { 'modules/utilities/redirect': ['/assets/js/layouts/modules/utilities/redirect-TEST.js'] },
    },
    css: { main: '/assets/css/main-TEST.css', pages: {}, layouts: {} },
    brandmarkSvg: brandmarkSvg || null,
  };
}

/** The nav's brand `<img src>` (cachebreak query stripped). */
function navLogo(html) {
  const match = html.match(/<a class="navbar-brand omega-nav__brand[^"]*"[^>]*>\s*<img src="([^"?]+)/);
  assert.ok(match, 'the nav renders a brand image');
  return match[1];
}

/** The footer's brand image url — lazy-mounted, so it rides `data-lazy`. */
function footerLogo(html) {
  const match = html.match(/<footer class="omega-footer[\s\S]*?data-lazy="@src ([^"]+)"/);
  assert.ok(match, 'the footer renders a brand image');
  return match[1];
}

/** The auth card's brand `<img src>` — signin/signup/reset/token and the connections callback share it. */
function authLogo(html) {
  const match = html.match(/omega-auth__brand">\s*<img src="([^"?]+)/);
  assert.ok(match, 'the auth card renders a brand image');
  return match[1];
}

/** The checkout head's brand `<img src>` (our own page chrome, not the provider's product image). */
function checkoutLogo(html) {
  const match = html.match(/omega-checkout__brand"[\s\S]*?<img src="([^"?]+)/);
  assert.ok(match, 'the checkout head renders a brand image');
  return match[1];
}

/** A download-page brandmark url — lazy-mounted like the footer's, so it rides `data-lazy`. */
function downloadLogo(html) {
  const match = html.match(/data-lazy="@src ([^"]+)" class="brandmark"/);
  assert.ok(match, 'the download page renders a brand image');
  return match[1];
}

/** The redirect chrome's brand mark (core/_layouts/modules/utilities/redirect.html). */
function redirectLogo(html) {
  const match = html.match(/class="omega-redirect__mark"[^>]*>\s*<img src="([^"?]+)/);
  assert.ok(match, 'the redirect page renders its brand mark');
  return match[1];
}

/** Every mini page for a given manifest brandmark value. */
function sitePages(brandmarkSvg, name, siteData = rasterData) {
  return buildWith(siteData, { assetManifest: manifestWith(brandmarkSvg) }, name);
}

/** The mini fixture's home page for a given manifest brandmark value. */
async function home(brandmarkSvg, name, siteData = rasterData) {
  const pages = await sitePages(brandmarkSvg, name, siteData);

  return pages.get('/');
}

describe('brandmark-svg', () => {
  // ─── The build-time fact ─────────────────────────────────────────────────────
  test("#467: a consumer's own src/assets svg counts: it wins the same collision", async () => {
    const root = writeTree({ 'src/assets/images/brand/brandmark.svg': '<svg/>' }, 'omega-web-brandmark-');

    const dirs = await resolveStaticDirs({ brandRoot: null, assetsDir: path.join(root, 'src', 'assets') });

    assert.strictEqual(brandmarkSvgUrl(dirs), SVG_URL);
  });

  // ─── The read ────────────────────────────────────────────────────────────────
  test('#467: nav and footer take the shipped svg when the build ships one', async () => {
    const html = await home(SVG_URL, 'brandmark-svg-present');

    assert.strictEqual(navLogo(html), SVG_URL, 'nav logo is the vector');
    assert.strictEqual(footerLogo(html), SVG_URL, 'footer logo is the vector');
  });

  test('#467: no shipped svg → both fall back to the configured raster', async () => {
    const html = await home(null, 'brandmark-svg-absent');

    assert.strictEqual(navLogo(html), PNG_URL, 'nav logo is the configured raster');
    assert.strictEqual(footerLogo(html), PNG_URL, 'footer logo is the configured raster');
  });

  test('#467: the config value stays the raster: OG and payment still read it', async () => {
    const html = await home(SVG_URL, 'brandmark-svg-og');

    const og = html.match(/<meta property="og:image" content="([^"?]+)/);
    assert.ok(og, 'the page carries an og:image');
    assert.strictEqual(og[1], `${miniData.url}${PNG_URL}`, 'social cards keep the raster');
  });

  test('#467: a section-data logo.src still outranks both', async (t) => {
    // The fixture copy lives UNDER cwd: Eleventy matches its `**/_layouts/**`
    // ignores against cwd-relative paths, and a `../../`-relative input dir
    // slips past them (the farm gotcha engine.js documents).
    const root = path.join(WEB, '.omega', `brandmark-override-site-${process.pid}`);
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    jetpack.copy(MINI, root, { overwrite: true });
    for (const section of ['nav', 'footer']) {
      jetpack.write(
        path.join(root, '_includes', 'frontend', 'sections', `${section}.json`),
        JSON.stringify({ logo: { src: '/custom/mark.svg', href: '/', text: 'MiniCo' } }),
      );
    }

    const pages = await buildSite(root, rasterData, { assetManifest: manifestWith(SVG_URL) }, 'brandmark-svg-override');
    const html = pages.get('/');

    assert.strictEqual(navLogo(html), '/custom/mark.svg', 'the authored nav logo wins');
    assert.strictEqual(footerLogo(html), '/custom/mark.svg', 'the authored footer logo wins');
  });

  // ─── The one home of the rule ───────────────────────────────────────────────
  test('the brandmark-src include answers the manifest svg when the build ships one, else the config brandmark', async (t) => {
    // A consumer page standing in for any template that reads the rule. The
    // include either assigns `brandmark_src` or renders the url, so the
    // probe reads whichever it did.
    const root = path.join(WEB, '.omega', `brandmark-src-site-${process.pid}`);
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    jetpack.copy(MINI, root, { overwrite: true });
    jetpack.write(path.join(root, 'pages', 'brandmark-probe.html'), [
      '---',
      'layout: frontend/core/minimal',
      'permalink: /brandmark-probe',
      'meta:',
      '  title: "Brandmark probe"',
      '  index: false',
      '---',
      '{% capture brandmark_rendered %}{% include core/brandmark-src.html %}{% endcapture %}',
      '<div id="brandmark-probe">{{ brandmark_src | default: brandmark_rendered | strip }}</div>',
      '',
    ].join('\n'));

    const probe = async (brandmarkSvg, name) => {
      const pages = await buildSite(root, rasterData, { assetManifest: manifestWith(brandmarkSvg) }, name);
      const match = pages.get('/brandmark-probe').match(/<div id="brandmark-probe">([^<]*)<\/div>/);
      assert.ok(match, 'the probe page renders its brandmark');
      return match[1];
    };

    assert.strictEqual(await probe(SVG_URL, 'brandmark-src-svg'), SVG_URL, 'the shipped svg wins');
    assert.strictEqual(await probe(null, 'brandmark-src-raster'), PNG_URL, 'no svg on disk, the configured raster answers');
  });

  // ─── The rest of the visible lockups ─────────────────────────────────────────
  test('#467: the other visible lockups take the shipped svg too', async () => {
    const pages = await sitePages(SVG_URL, 'brandmark-svg-lockups');

    assert.strictEqual(authLogo(pages.get('/signin')), SVG_URL, 'the auth card is the vector');
    assert.strictEqual(checkoutLogo(pages.get('/payment/checkout')), SVG_URL, 'the checkout head is the vector');
    assert.strictEqual(downloadLogo(pages.get('/download')), SVG_URL, 'the download cards are the vector');
    assert.strictEqual(redirectLogo(pages.get('/careers')), SVG_URL, 'the redirect chrome mark is the vector');
  });

  test('#467: and every one of them falls back to the configured raster', async () => {
    const pages = await sitePages(null, 'brandmark-svg-lockups-absent');

    assert.strictEqual(authLogo(pages.get('/signin')), PNG_URL, 'the auth card is the configured raster');
    assert.strictEqual(checkoutLogo(pages.get('/payment/checkout')), PNG_URL, 'the checkout head is the configured raster');
    assert.strictEqual(downloadLogo(pages.get('/download')), PNG_URL, 'the download cards are the configured raster');
    assert.strictEqual(redirectLogo(pages.get('/careers')), PNG_URL, 'the redirect chrome mark is the configured raster');
  });
});
