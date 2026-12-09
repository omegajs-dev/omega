/**
 * Test: the SERVER half of `sign_up`, fired from the post-auth request
 * ([#577](https://github.com/Omega-JS-Stack/omega/issues/577)).
 *
 * It used to fire from the auth trigger, which has no HTTP request behind it:
 * no IP, no user agent, no `_fbc`/`_fbp`/`_ttp`, and an attribution the browser
 * had not posted yet. Meta scored the resulting CompleteRegistration around
 * 4/10 on match quality for exactly that reason.
 *
 * So the fire moved to the one request the browser ALREADY makes after auth
 * (`POST /user/signup`), which carries all four. The trigger fires nothing —
 * that is what keeps a registration from being counted twice — and this module
 * is the ONE home of the server half: its dedupe id, its provider selection and
 * its method vocabulary are the contract with the browser half.
 *
 *   THE DEDUPE ID IS `sign_up.<uid>`.
 *
 * Pure: `buildSignupFire()` is what `trackSignup()` hands to `deliverConversion`,
 * so the payload can be read without a route, a request or a platform.
 */
const crypto = require('crypto');
const signup = require('../../dist/omega/libraries/analytics/signup.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-signup-conversion-uid';
const IP = '203.0.113.9';
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

// The Auth record the route reads back, and the doc it just wrote — carrying the
// attribution the browser posted, cookies included (the checkout intent's shape).
function authUser(providerId = 'password') {
  return {
    uid: UID,
    email: 'Ada.Lovelace@Example.COM',
    providerData: [{ providerId: providerId }],
  };
}

function userRecord() {
  return {
    auth: { uid: UID, email: 'Ada.Lovelace@Example.COM' },
    personal: {
      name: { first: 'Ada', last: 'Lovelace' },
      location: { country: 'US', region: 'California', city: 'San Diego' },
    },
    attribution: {
      last: {
        tags: { utm_source: 'meta', utm_medium: 'cpc' },
        clickIds: { fbclid: 'FB-CLICK' },
        url: 'https://brand.test/signup',
        timestamp: '2026-08-01T00:00:00.000Z',
      },
      cookies: { fbc: 'fb.1.1754006400000.REAL-COOKIE', fbp: 'fb.1.1754006400000.987654321', ttp: 'TTP-COOKIE' },
    },
    trackingConsent: { analytics: true, marketing: true, region: 'opt-in', version: 1 },
  };
}

describe('sign_up: the server half fires from the post-auth request, with the request\'s match data', () => {
  test('the-server-half-carries-the-requests-ip-user-agent-and-cookies', async () => {
    const fire = signup.buildSignupFire({
      authUser: authUser(),
      userRecord: userRecord(),
      request: { ip: IP, userAgent: USER_AGENT },
    });

    assert.strictEqual(fire.event, 'sign_up');
    assert.strictEqual(fire.eventId, `sign_up.${UID}`, 'the dedupe id is the one the browser half sends');
    assert.deepStrictEqual(fire.providers, ['meta', 'tiktok'], 'GA4 has no cross-source dedupe: the browser half owns it');

    // The four things the auth trigger could never see.
    assert.strictEqual(fire.identity.ip, IP, 'the request\'s IP');
    assert.strictEqual(fire.identity.userAgent, USER_AGENT, 'and its user agent');
    assert.strictEqual(fire.attribution.fbp, 'fb.1.1754006400000.987654321', 'the platform cookies the browser posted');
    assert.strictEqual(fire.attribution.fbc, 'fb.1.1754006400000.REAL-COOKIE');
    assert.strictEqual(fire.attribution.ttp, 'TTP-COOKIE');
    assert.strictEqual(fire.attribution.source, 'meta', 'and the campaign that brought them here');

    // Plus the account itself, through the shared reader.
    assert.strictEqual(fire.identity.emailHash, sha256('ada.lovelace@example.com'));
    assert.strictEqual(fire.identity.meta.ct, sha256('sandiego'), 'the personal set rides too');
    assert.strictEqual(fire.trackingConsent.marketing, true, 'the consent snapshot the record stored gates the fire');
  });

  test('the-method-speaks-the-same-vocabulary-as-the-browser-half', async () => {
    // The client fires trackSignup('email') / trackSignup('google'); the
    // server twin must not say 'password' / 'google.com' for the same act.
    assert.strictEqual(signup.resolveSignupMethod({ providerData: [{ providerId: 'password' }] }), 'email');
    assert.strictEqual(signup.resolveSignupMethod({ providerData: [{ providerId: 'google.com' }] }), 'google');
    assert.strictEqual(signup.resolveSignupMethod({ providerData: [{ providerId: 'apple.com' }] }), 'apple');
    assert.strictEqual(signup.resolveSignupMethod({}), 'email', 'an unknown provider reads as the default email signup');

    const fire = signup.buildSignupFire({ authUser: authUser('google.com'), userRecord: userRecord(), request: {} });

    assert.strictEqual(fire.params.method, 'google', 'and the params carry it');
    assert.strictEqual(fire.params.user_id, UID);
  });

  test('a-signup-with-nothing-behind-it-still-fires-on-external-id', async () => {
    // A blocked pixel, a cleared jar, a request with no geolocation header:
    // absent match data never blocks the registration itself.
    const fire = signup.buildSignupFire({ authUser: { uid: UID }, userRecord: {}, request: {} });

    assert.deepStrictEqual(Object.keys(fire.attribution), [], 'no attribution to send');
    assert.strictEqual(Object.hasOwn(fire.identity, 'ip'), false, 'an absent key is absent, never empty');
    assert.strictEqual(fire.identity.externalId, UID, 'external_id alone still identifies the registration');
    assert.strictEqual(fire.trackingConsent, null, 'and an unrecorded snapshot is not a denial');
  });
});
