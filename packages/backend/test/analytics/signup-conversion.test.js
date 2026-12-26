/**
 * Test: the SERVER half of `sign_up`, a part of the sign-up's job.
 *
 * It reads the IP, the user agent, `_fbc`/`_fbp`/`_ttp` and the attribution off the record
 * the browser's request filled. The auth trigger has none of them and fires nothing, so a
 * registration is never counted twice. This module is the ONE home of the server half: its
 * dedupe id (`sign_up.<uid>`), provider selection and method vocabulary are the contract
 * with the browser half.
 *
 * `buildSignupFire()` is pure: what `trackSignup()` hands to `deliverConversion`. The one
 * case that fires for real answers for the two platforms at `fetch`.
 */
const crypto = require('crypto');
const signup = require('../../dist/omega/libraries/analytics/signup.js');
const { User } = require('../../dist/omega/helpers/account.js');
const assert = require('node:assert/strict');
const { describe, test, applyEnv, happensWithin, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');

// A platform with no token is skipped, and proves nothing
applyEnv({ META_ACCESS_TOKEN: '_test-meta-token', TIKTOK_ACCESS_TOKEN: '_test-tiktok-token' });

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
    // The client fires trackSignup('email') / trackSignup('google.com'); the
    // server twin must not say 'password' / 'google' for the same act.
    const paramsOf = (user) => signup.buildSignupFire({ authUser: user, userRecord: userRecord(), request: {} }).params;

    // The method alone: the person's raw uid is no parameter of any event
    assert.deepStrictEqual(paramsOf(authUser('password')), { method: 'email' });
    assert.deepStrictEqual(paramsOf(authUser('google.com')), { method: 'google.com' });
    assert.deepStrictEqual(paramsOf(authUser('apple.com')), { method: 'apple.com' });
    assert.deepStrictEqual(paramsOf({ uid: UID }), { method: 'email' }, 'an unknown provider reads as the default email signup');
  });

  test('a-signup-with-nothing-behind-it-still-fires-on-external-id', async () => {
    // A blocked pixel, a cleared jar, a request with no geolocation header:
    // absent match data never blocks the registration itself.
    const fire = signup.buildSignupFire({ authUser: { uid: UID }, userRecord: {}, request: {} });

    assert.deepStrictEqual(Object.keys(fire.attribution), [], 'no attribution to send');
    assert.strictEqual(Object.hasOwn(fire.identity, 'ip'), false, 'an absent key is absent, never empty');
    assert.strictEqual(fire.identity.externalId, UID, 'external_id alone still identifies the registration');
  });
});

/** An instance that reaches the two platforms, as production alone does, and a Context on it. */
function liveBackend() {
  const omega = ownOmega({
    config: { analytics: { providers: { meta: { id: '_TEST_META_PIXEL' }, tiktok: { id: '_TEST_TIKTOK_PIXEL' } } } },
    env: { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined },
  });

  return { omega, ctx: ownContext(omega).ctx };
}

describe('sign_up: an account nobody answered about tracking for', () => {
  // What an app's request, an admin's new account or an old browser leaves: no answer at all, or the
  // empty one every record is born with. An order's absence is no denial; a sign-up's is.
  for (const [named, trackingConsent] of [['no answer on the record', undefined], ['the empty answer a record is born with', new User({}).toJSON().trackingConsent]]) {
    test(`${named}: no platform is asked, and the part is done all the same`, async (t) => {
      const asked = t.mock.method(globalThis, 'fetch', async () => Response.json({}));

      await signup.trackSignup({ ...liveBackend(), authUser: authUser(), record: { ...userRecord(), trackingConsent } });

      assert.strictEqual(asked.mock.callCount(), 0);
    });
  }
});

describe('sign_up: the job waits for the platforms', () => {
  test('it-ends-only-once-both-have-answered-and-names-the-caller-off-the-record', async (t) => {
    const { omega, ctx } = liveBackend();
    const answered = Promise.withResolvers();
    const events = [];
    t.mock.method(globalThis, 'fetch', async (url, { body }) => {
      events.push(JSON.parse(body).data[0]);
      await answered.promise;
      return Response.json({});
    });
    const record = { ...userRecord(), activity: { geolocation: { ip: IP }, client: { userAgent: USER_AGENT } } };
    let ended = false;

    const running = signup.trackSignup({ omega, ctx, authUser: authUser(), record }).then(() => { ended = true; });
    await t.waitFor(() => assert.strictEqual(events.length, 2), { timeout: SPAWN_TIMEOUT });
    const endedEarly = await happensWithin(t, () => assert.ok(ended), { timeout: 250, interval: 1 });
    answered.resolve();
    await running;

    assert.strictEqual(endedEarly, false, 'a function that ends first may be stopped with its request on the way');
    assert.deepStrictEqual(events.map(({ event_id: id }) => id), [`sign_up.${UID}`, `sign_up.${UID}`]);
    const meta = events.find((event) => event.user_data);
    assert.deepStrictEqual([meta.user_data.client_ip_address, meta.user_data.client_user_agent], [IP, USER_AGENT]);
  });
});
