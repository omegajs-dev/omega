/**
 * The platform cookies riding the POST-AUTH request (`core/js/core/auth.js`'s
 * `sendUserSignupMetadata`): the one moment the backend hears from the browser
 * that just registered, so the server half of `sign_up` has no other source.
 * `_fbc`/`_fbp`/`_ttp` are read FRESH at send time through the ONE reader the
 * checkout uses (`readPlatformCookies`) and never persisted: a stale value would
 * match the wrong click.
 *
 * The assertion is the payload the `/user/signup` route received.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { postSignup } = require('../../lib/signup-post.js');

// The attribution the landing capture wrote before this visitor registered.
const STORED_ATTRIBUTION = {
  first: { tags: { utm_source: 'newsletter' }, referrer: null, url: 'https://brand.test/', page: '/', timestamp: '2026-06-01T00:00:00.000Z' },
  last: { clickIds: { fbclid: 'FB-CLICK' }, referrer: 'https://facebook.com/', url: 'https://brand.test/signup', page: '/signup', timestamp: '2026-08-01T00:00:00.000Z' },
};

/** Run the real post-auth request once with a given cookie jar; `attribution` is what the route received. */
async function sendMetadata(cookies = {}) {
  const posted = await postSignup({ cookies, stored: { attribution: STORED_ATTRIBUTION, consent: { legal: { granted: true } } } });

  return { ...posted, attribution: posted.sent[0].body.attribution };
}

describe('signup-metadata-cookies', () => {
  test('signup metadata: every present platform cookie rides the post-auth request', async () => {
    const { sent, attribution } = await sendMetadata({
      _ga: 'GA1.1.123', _fbc: 'fb.1.1754006400000.FB-CLICK', _fbp: 'fb.1.1754006400000.987654321', _ttp: 'TTP-COOKIE', session: 'abc',
    });

    assert.strictEqual(sent.length, 1, 'the one request the browser already makes after auth');
    assert.deepStrictEqual(attribution.cookies, {
      fbc: 'fb.1.1754006400000.FB-CLICK',
      fbp: 'fb.1.1754006400000.987654321',
      ttp: 'TTP-COOKIE',
    });

    assert.deepStrictEqual(attribution.first, STORED_ATTRIBUTION.first, 'the captured touches ride unchanged');
    assert.deepStrictEqual(attribution.last, STORED_ATTRIBUTION.last);
  });

  test('signup metadata: only the cookies that exist are sent', async () => {
    const { attribution } = await sendMetadata({ _fbp: 'fb.1.1754006400000.987654321' });

    assert.deepStrictEqual(attribution.cookies, { fbp: 'fb.1.1754006400000.987654321' });
  });

  test('signup metadata: an empty jar sends no cookies key at all', async () => {
    const { attribution } = await sendMetadata();

    assert.strictEqual(Object.hasOwn(attribution, 'cookies'), false, 'no husk when the pixels wrote nothing');
    assert.deepStrictEqual(attribution, STORED_ATTRIBUTION, 'the stored attribution rides exactly as captured');
  });

  test('signup metadata: the read is fresh and never persisted', async () => {
    const { attribution, stored } = await sendMetadata({ _fbc: 'fb.1.1754006400000.FB-CLICK' });

    assert.strictEqual(attribution.cookies.fbc, 'fb.1.1754006400000.FB-CLICK');
    assert.strictEqual(Object.hasOwn(stored.attribution, 'cookies'), false, 'a stale cookie in storage would match the wrong click next time');
  });

  test('signup metadata: an already-processed account posts nothing', async () => {
    const { sent, again } = await sendMetadata({ _ttp: 'TTP-COOKIE' });

    assert.strictEqual(sent.length, 1, 'precondition: an unprocessed account does post');

    // The doc's flag is the single source of truth, and the server half of
    // sign_up fires from this request: a second post would be a second
    // registration.
    assert.strictEqual((await again({ processed: true })).sent.length, 1, 'a processed account never posts again');
  });
});
