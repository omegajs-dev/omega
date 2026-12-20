/**
 * The attribution a page's events carry to GA4: the stored touch's utm tags
 * ride every event as GA4's flat campaign params (`source`, `medium`,
 * `campaign`, `term`, `content`), the last touch when there is one, else the first.
 *
 * The REAL facade, catalog and adapters run, with `gtag` as the assertion.
 */
const assert = require('node:assert/strict');
const { describe, test, PAGE_CONFIG } = require('@omega.js/web/test');
const path = require('node:path');

const { brandPage } = require('../lib/brand-page.js');
const { CORE_DIR } = require('../lib/web-target.js');

const ENTRY = path.join(CORE_DIR, 'js', 'libs', 'analytics.js');
const PIXELS = path.join(__dirname, '..', 'lib', 'page', 'pixels.js');

// The key @omega.js/client's Storage writes its whole blob under.
const STORAGE_KEY = '_manager';

const LAUNCH_TAGS = { utm_source: 'meta', utm_medium: 'cpc', utm_campaign: 'launch', utm_term: 'omega', utm_content: 'hero' };

/** Store `attribution` as the capture would, fire one event, and answer what GA4 was told. */
async function fireWith(attribution) {
  const { call } = await brandPage({
    // An opt-out region grants everything; a denied category is consent/gating.test.js.
    timeZone: 'America/New_York',
    modules: { analytics: ENTRY, pixels: PIXELS },
    config: PAGE_CONFIG,
  });

  return call(({ analytics, pixels }, key, stored) => {
    localStorage.setItem(key, JSON.stringify({ attribution: stored }));
    pixels.install(['gtag']);
    analytics.event('page_not_found', { path: '/missing' });

    return pixels.told;
  }, STORAGE_KEY, attribution);
}

describe('attribution-context', () => {
  test('a touch\'s utm tags reach GA4 as its campaign params', async () => {
    const told = await fireWith({ first: { tags: { utm_source: 'newsletter' } }, last: { tags: LAUNCH_TAGS } });

    assert.deepStrictEqual(told, [['gtag', 'event', 'page_not_found', {
      path: '/missing', source: 'meta', medium: 'cpc', campaign: 'launch', term: 'omega', content: 'hero',
    }]], 'the last touch wins, each utm tag under its GA4 name');
  });

  test('with no tagged last touch, the first touch\'s tags ride instead', async () => {
    const told = await fireWith({ first: { tags: { utm_source: 'newsletter', utm_campaign: 'spring' } } });

    assert.deepStrictEqual(told, [['gtag', 'event', 'page_not_found', { path: '/missing', source: 'newsletter', campaign: 'spring' }]]);
  });
});
