/**
 * The platform cookies and the tracking answer riding the checkout intent (the
 * checkout's `modules/api.js`). Meta's `_fbc`/`_fbp` and TikTok's `_ttp` let a SERVER
 * conversion match the browser session that clicked the ad, so the intent
 * carries them, read FRESH at send time and never persisted: a stale value from
 * an earlier session would match the wrong click.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, PAGE_CONFIG } = require('@omega.js/web/test');
const { brandPage } = require('../../lib/brand-page.js');
const { CORE_DIR } = require('../../lib/web-target.js');

const API_ENTRY = path.join(CORE_DIR, 'js', 'pages', 'payment', 'checkout', 'modules', 'api.js');
const INTENT = 'POST /omega/payments/intent';

// The stored attribution a returning visitor carries into checkout.
const STORED_ATTRIBUTION = {
  first: { tags: { utm_source: 'newsletter' }, referrer: null, url: 'https://brand.test/', page: '/', timestamp: '2026-06-01T00:00:00.000Z' },
  last: { clickIds: { fbclid: 'FB-CLICK' }, referrer: 'https://facebook.com/', url: 'https://brand.test/pricing', page: '/pricing', timestamp: '2026-08-01T00:00:00.000Z' },
};

/** Run the real intent call once over a cookie jar, in a visitor's zone; hand back the payload sent and the attribution left in storage. */
async function createIntent({ cookies = {}, attribution = STORED_ATTRIBUTION, timeZone } = {}) {
  const { call, requests } = await brandPage({
    url: 'https://brand.test/payment/checkout',
    cookies,
    timeZone,
    routes: { [INTENT]: { json: { url: 'https://provider.test/checkout/abc' } } },
    modules: { api: API_ENTRY },
    config: { ...PAGE_CONFIG, environment: 'production' },
  });

  const stored = await call(async ({ api, omega }, seed) => {
    omega.storage.set('attribution', seed);
    await api.createPaymentIntent({
      state: { product: { id: 'premium' }, frequency: 'monthly', trialEligible: false },
      provider: 'stripe',
      formData: {},
    });
    return omega.storage.get('attribution');
  }, attribution);

  return { payload: requests(INTENT).at(-1).body, stored };
}

describe('checkout-attribution-cookies', () => {
  test('platform cookies: every present cookie rides the intent attribution', async () => {
    const { payload } = await createIntent({
      cookies: { _ga: 'GA1.1.123', _fbc: 'fb.1.1754006400000.FB-CLICK', _fbp: 'fb.1.1754006400000.987654321', _ttp: 'TTP-COOKIE', session: 'abc' },
    });

    assert.deepStrictEqual(payload.attribution.cookies, {
      fbc: 'fb.1.1754006400000.FB-CLICK',
      fbp: 'fb.1.1754006400000.987654321',
      ttp: 'TTP-COOKIE',
    });

    assert.deepStrictEqual(payload.attribution.first, STORED_ATTRIBUTION.first, 'the captured touches ride unchanged');
    assert.deepStrictEqual(payload.attribution.last, STORED_ATTRIBUTION.last);
  });

  test('platform cookies: only the cookies that exist are sent', async () => {
    // A visitor who has the Meta pixel's browser id but never clicked a Meta ad,
    // and no TikTok pixel at all. The server constructs `fbc` from the captured
    // fbclid: the client only ever sends real cookies.
    const { payload } = await createIntent({ cookies: { _fbp: 'fb.1.1754006400000.987654321' } });

    assert.deepStrictEqual(payload.attribution.cookies, { fbp: 'fb.1.1754006400000.987654321' });
  });

  test('platform cookies: an empty jar sends no cookies key at all', async () => {
    const { payload } = await createIntent();

    assert.strictEqual(Object.hasOwn(payload.attribution, 'cookies'), false, 'no husk when the pixels wrote nothing');
    assert.deepStrictEqual(payload.attribution, STORED_ATTRIBUTION, 'the stored attribution rides exactly as captured');
  });

  test('platform cookies: the read is fresh and never persisted', async () => {
    const { payload, stored } = await createIntent({ cookies: { _fbc: 'fb.1.1754006400000.FB-CLICK' } });

    assert.strictEqual(payload.attribution.cookies.fbc, 'fb.1.1754006400000.FB-CLICK');
    assert.strictEqual(Object.hasOwn(stored, 'cookies'), false, 'a stale cookie in storage would match the wrong click on the next checkout');
  });

  test('platform cookies: a checkout with no stored attribution still sends what the jar holds', async () => {
    const { payload } = await createIntent({ cookies: { _ttp: 'TTP-COOKIE' }, attribution: {} });

    assert.deepStrictEqual(payload.attribution, { cookies: { ttp: 'TTP-COOKIE' } });
  });
});

// The server's half of the purchase is sent by this answer, so it is the one in effect, asked for or not.
describe('checkout-tracking-answer', () => {
  test('a buyer in an opt-in region who never answered the banner is sent as a no to both', async () => {
    const { payload } = await createIntent({ timeZone: 'Europe/Berlin' });

    const { analytics, marketing } = payload.trackingConsent;
    assert.deepStrictEqual({ analytics, marketing }, { analytics: false, marketing: false });
  });
});
