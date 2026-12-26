/**
 * The VISIBLE logo prefers the shipped svg. `brand.images.brandmark` stays a
 * RASTER (payment providers and OG cards read it); every template rendering
 * the visible lockup (nav, footer, sidebar, auth cards, launch mark, checkout
 * head, email-preferences portal, extension installed page, download cards)
 * takes `assets/images/brand/brandmark.svg` when the build ships one, else the
 * configured raster. "When the build ships one" is a BUILD-TIME fact, resolved the way the
 * favicon links resolve theirs: the static lane reports what it is about to
 * ship, the build records it on the asset manifest, and the template reads
 * `assetManifest.brandmarkSvg`. A brand with neither has its name there instead.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const cheerio = require('cheerio');
const { describe, test, writeTree } = require('@omega.js/web/test');
const jetpack = require('fs-jetpack');

const { resolveStaticDirs, brandmarkSvgUrl } = require('../../dist/static-assets.js');
const { brandSite } = require('../lib/brand-site.js');
const { buildSite, buildWith, miniData, MINI } = require('../lib/build.js');
const { ownSite } = require('../lib/own-site.js');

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

/** Each address the brand pictures inside a page's drawings take, once, an empty one too: lazy-mounted like the footer's, they ride `data-lazy`. */
function drawnLogos(html) {
  const addresses = html.matchAll(/data-lazy="@src ([^"]*)" class="(?:extension-(?:toolbar-)?)?brandmark"/g);
  return [...new Set([...addresses].map(([, address]) => address))];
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

// The pages that show the logo alone (`/careers` is one of the redirect pages), and those with the brand's name beside it.
const LOGO_ALONE = ['/signin', '/signup', '/reset', '/token', '/agree', '/connections/callback', '/portal/email-preferences', '/careers'];
const NAME_BESIDE = ['/app', '/payment/checkout', '/download', '/extension/installed'];

/** Every page of a website whose brand is `Acme`, with this logo or with none. */
const acmeSite = (images) => brandSite({ brand: { id: 'acme', name: 'Acme', url: 'https://acme.test', images }, targets: { web: { type: 'web' } } });

/** The address a picture shows: the one it swaps in when it is lazy, else its own, empty when there is none. */
function addressOf($img) {
  const lazy = $img.attr('data-lazy');
  return (lazy === undefined ? $img.attr('src') ?? '' : lazy.replace(/^@src\s*/, '')).split('?')[0];
}

/** Each address the pictures of Acme's logo in a page's main part show, once. */
function logosOf(html) {
  const $ = cheerio.load(html);
  const logos = $('main img').toArray().map((img) => $(img)).filter(($img) => /^Acme( logo)?$/i.test($img.attr('alt')));
  return [...new Set(logos.map(addressOf))];
}

/** How often the words of a page's main part name Acme. */
function named(html) {
  const $ = cheerio.load(html);
  $('style, script').remove();
  return $('main').text().split('Acme').length - 1;
}

describe('brandmark-svg', () => {
  // ─── The build-time fact ─────────────────────────────────────────────────────
  test("a consumer's own src/assets svg counts: it wins the same collision", async () => {
    const root = writeTree({ 'src/assets/images/brand/brandmark.svg': '<svg/>' }, 'omega-web-brandmark-');

    const dirs = await resolveStaticDirs({ brandRoot: null, assetsDir: path.join(root, 'src', 'assets') });

    assert.strictEqual(brandmarkSvgUrl(dirs), SVG_URL);
  });

  // ─── The read ────────────────────────────────────────────────────────────────
  test('nav and footer take the shipped svg when the build ships one', async () => {
    const html = await home(SVG_URL, 'brandmark-svg-present');

    assert.strictEqual(navLogo(html), SVG_URL, 'nav logo is the vector');
    assert.strictEqual(footerLogo(html), SVG_URL, 'footer logo is the vector');
  });

  test('no shipped svg → both fall back to the configured raster', async () => {
    const html = await home(null, 'brandmark-svg-absent');

    assert.strictEqual(navLogo(html), PNG_URL, 'nav logo is the configured raster');
    assert.strictEqual(footerLogo(html), PNG_URL, 'footer logo is the configured raster');
  });

  test('the config value stays the raster: OG and payment still read it', async () => {
    const html = await home(SVG_URL, 'brandmark-svg-og');

    const og = html.match(/<meta property="og:image" content="([^"?]+)/);
    assert.ok(og, 'the page carries an og:image');
    assert.strictEqual(og[1], `${miniData.url}${PNG_URL}`, 'social cards keep the raster');
  });

  test('a section-data logo.src still outranks both', async () => {
    const root = ownSite(MINI);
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
  test('the brandmark-src include answers the manifest svg when the build ships one, else the config brandmark', async () => {
    // A consumer page standing in for any template that reads the rule. The
    // include either assigns `brandmark_src` or renders the url, so the
    // probe reads whichever it did.
    const root = ownSite(MINI);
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
  test('the other visible lockups take the shipped svg too', async () => {
    const pages = await sitePages(SVG_URL, 'brandmark-svg-lockups');

    assert.strictEqual(authLogo(pages.get('/signin')), SVG_URL, 'the auth card is the vector');
    assert.strictEqual(checkoutLogo(pages.get('/payment/checkout')), SVG_URL, 'the checkout head is the vector');
    assert.deepStrictEqual(drawnLogos(pages.get('/download')), [SVG_URL], 'every picture of the download page is the vector');
    assert.deepStrictEqual(drawnLogos(pages.get('/extension/installed')), [SVG_URL], 'and so is every one of the installed page');
    assert.strictEqual(redirectLogo(pages.get('/careers')), SVG_URL, 'the redirect chrome mark is the vector');
  });

  test('and every page that shows the logo falls back to the configured raster', async () => {
    const pages = await acmeSite({ brandmark: PNG_URL });

    for (const at of [...LOGO_ALONE, ...NAME_BESIDE]) assert.deepStrictEqual(logosOf(pages.get(at)), [PNG_URL], at);
  });

  // ─── A brand with no logo ────────────────────────────────────────────────────
  test('with no logo, a page that shows it alone has the brand\'s name in its place', async () => {
    const without = await acmeSite();
    const withLogo = await acmeSite({ brandmark: PNG_URL });

    for (const at of LOGO_ALONE) {
      assert.deepStrictEqual(logosOf(without.get(at)), [], `${at} shows no picture`);
      assert.strictEqual(named(without.get(at)), named(withLogo.get(at)) + 1, `${at} names the brand once more`);
    }
  });

  test('with no logo, no page has a picture with an empty address, and those with the name beside it leave the picture out', async () => {
    const pages = await acmeSite();

    const broken = [...pages].filter(([, html]) => {
      if (!/^\s*<!doctype html/i.test(html)) return false;
      const $ = cheerio.load(html);
      return $('img').toArray().some((img) => addressOf($(img)) === '');
    }).map(([at]) => at);
    assert.deepStrictEqual(broken, []);

    for (const at of NAME_BESIDE) {
      assert.deepStrictEqual(logosOf(pages.get(at)), [], `${at} shows no picture`);
      assert.ok(named(pages.get(at)) > 0, `${at} still names the brand`);
    }
  });
});
