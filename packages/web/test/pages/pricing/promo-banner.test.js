/**
 * The PRICING promo banner's push.
 *
 * The banner is fixed chrome above the nav and joins the NAV chrome: when it
 * arrives the fixed nav moves down by its height and the page does not, so a
 * visitor a second into /pricing never watches the masthead jump.
 *
 * The REAL module runs over the built pricing page, and the second it waits before
 * the banner passes on the page's own clock.
 */
const assert = require('node:assert/strict');
const { describe, test, PAGE_CONFIG } = require('@omega.js/web/test');
const path = require('node:path');

const { brandPage } = require('../../lib/brand-page.js');
const { buildWith, miniData } = require('../../lib/build.js');
const { builtBody } = require('../../lib/built-body.js');
const { CORE_DIR } = require('../../lib/web-target.js');

const PRICING_ENTRY = path.join(CORE_DIR, 'js', 'pages', 'pricing', 'index.js');

// Well past the one second the page waits before it shows the banner.
const PAST_THE_WAIT = 3000;

describe('pricing-promo-banner', () => {
  test('the promo banner pushes the NAV down and leaves the page where it is, and closing it hands the nav its margin back', async () => {
    const pages = await buildWith(miniData, { activeTheme: 'classy' }, 'pricing-promo-banner');
    const { call, clock } = await brandPage({
      url: 'https://brand.test/pricing',
      html: builtBody(pages.get('/pricing')),
      routes: { 'GET /omega/health': { body: '' } },
      modules: { pricing: PRICING_ENTRY },
      config: PAGE_CONFIG,
    });

    const look = () => call(() => {
      const $banner = document.getElementById('pricing-promo-banner');
      const $opening = document.querySelector('main section');

      return {
        shown: $banner.checkVisibility(),
        height: $banner.offsetHeight,
        navMargin: document.querySelector('.omega-nav').style.marginTop,
        openingStyle: $opening.getAttribute('style'),
        openingPadding: getComputedStyle($opening).paddingTop,
      };
    });
    const painted = await look();
    assert.strictEqual(painted.shown, false, 'the banner is not there when the page paints');

    await clock.pause();
    await call(async ({ pricing }) => { await pricing.default(); });
    await clock.advance(PAST_THE_WAIT);

    const pushed = await look();
    assert.strictEqual(pushed.shown, true, 'the banner is shown');
    assert.ok(pushed.height > 0, 'and it takes room');
    assert.strictEqual(pushed.navMargin, `${pushed.height}px`, 'the fixed nav takes the banner\'s full height');

    // Giving the opening section that height as extra top padding too would drop the
    // masthead (and everything under it) a banner's worth a second into the page.
    assert.strictEqual(pushed.openingStyle, painted.openingStyle, 'the opening section is never touched: the banner is nav chrome, not page layout');
    assert.strictEqual(pushed.openingPadding, painted.openingPadding, 'and keeps the padding it painted with');

    const inline = await call(() => {
      const $close = document.getElementById('pricing-promo-close');
      $close.click();
      return $close.getAttribute('onclick');
    });
    assert.strictEqual(inline, null, 'the close is the module\'s listener, not markup');

    const closed = await look();
    assert.strictEqual(closed.shown, false, 'the click hides the banner');
    assert.strictEqual(closed.navMargin, '', 'and the nav sits back at the top');
  });
});
