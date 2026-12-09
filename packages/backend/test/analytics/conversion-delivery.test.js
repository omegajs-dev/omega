/**
 * Test: server conversion delivery — the match data every platform receives
 * ([#385](https://github.com/Omega-JS-Stack/omega/issues/385), stage D of
 * [#302](https://github.com/Omega-JS-Stack/omega/issues/302)).
 *
 * The point of the stage is that a server conversion can be MATCHED to the human
 * who clicked the ad. So these tests read the actual bodies that would go on the
 * wire — built by the real adapters from `@omega.js/analytics`' catalog, fed by
 * the real match-data builders — from a realistic order: attribution with both
 * touches, the platform cookies the checkout collected, the request pair the
 * intent captured, and the tracking-consent snapshot.
 *
 * Four contracts under test:
 *   1. Match data — hashed email/phone (raw PII never leaves), external_id, the
 *      click ids and cookies in each platform's own slot, IP + user agent.
 *   2. The consent gate — an explicit `false` blocks its category's providers;
 *      an ABSENT snapshot (legacy orders, the raw-API recovery lane) allows all.
 *   3. Absence never throws — an order with no attribution and no request still
 *      delivers, on external_id alone.
 *   4. The environment gate — only PRODUCTION reaches a platform; a dev or
 *      emulator run resolves the whole walk and delivers nothing
 *      ([#464](https://github.com/Omega-JS-Stack/omega/issues/464)).
 *
 * Zero I/O: nothing here reaches a platform. Most assertions are on the bodies
 * the builders return; the two that read the WIRE drive a copy of the delivery
 * module whose transport is a recorder (`fireOnRecordedWire`), so a send is
 * observed without a byte leaving the process.
 */
const crypto = require('crypto');
const path = require('path');
const conversions = require('../../dist/omega/libraries/analytics/conversions.js');
const matchData = require('../../dist/omega/libraries/analytics/match-data.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, applyEnv } = require('@omega.js/backend/test');

// A uid the way one actually looks — Firebase's alphabet is case-SENSITIVE —
// carrying the padding a stored id can pick up. A lowercased or untrimmed
// digest is a different digest, so a fixture that was already trim and
// lowercase would have let either drift through unnoticed.
const UID = '  AYVZezRcE9CsyI ';
const UID_TRIMMED = 'AYVZezRcE9CsyI';
// TikTok's Events API documents external_id as "SHA-256 hashing is required",
// while Meta documents it as "Hashing recommended" and its own Pixel example
// sends a raw id ([#410](https://github.com/Omega-JS-Stack/omega/issues/410)).
// So the two platforms take the SAME uid in two shapes, and the digest is
// hard-coded (shasum of the TRIMMED, case-preserved uid) rather than computed
// here: a hash that stops matching the browser half's `ttq.identify()` fails
// here instead of on a live pixel.
const UID_DIGEST = '12266491d7fe2f07c833999f4d011444564df71cfd7aaafb346f0edf473572b4';
const EMAIL = 'Buyer@Example.COM';
const IP = '203.0.113.7';
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';

// An account doc with everything the schema can hold — what the ONE shared
// reader (`readUserMatchFields`) turns into the full match block (#577).
const FULL_USER_DOC = {
  auth: { uid: UID_TRIMMED, email: 'Ada.Lovelace@Example.COM' },
  personal: {
    name: { first: 'Ada', last: 'Lovelace' },
    birthday: { timestamp: '1985-02-16T00:00:00.000Z', timestampUNIX: 477273600 },
    gender: 'female',
    location: { country: 'US', region: 'California', city: 'San Diego', postalCode: '94035' },
    telephone: { countryCode: 1, national: 5550102030 },
  },
};

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

// The attribution shape the landing capture writes and the intent fold carries:
// an organic first touch, a paid last touch, plus the cookies read at checkout.
function fullAttribution() {
  return {
    first: {
      tags: { utm_source: 'newsletter', utm_medium: 'email' },
      referrer: 'https://news.ycombinator.com/',
      url: 'https://brand.test/',
      page: '/',
      timestamp: '2026-06-01T00:00:00.000Z',
    },
    last: {
      tags: { utm_source: 'meta', utm_medium: 'cpc', utm_campaign: 'launch', utm_term: 'omega', utm_content: 'hero' },
      clickIds: { fbclid: 'FB-CLICK', gclid: 'G-CLICK', ttclid: 'TT-CLICK' },
      referrer: 'https://facebook.com/',
      url: 'https://brand.test/pricing?utm_source=meta',
      page: '/pricing',
      timestamp: '2026-08-01T00:00:00.000Z',
    },
    affiliate: { code: 'IAN7', timestamp: '2026-08-01T00:00:00.000Z', url: 'https://brand.test/', page: '/' },
    cookies: { fbc: 'fb.1.1754006400000.REAL-COOKIE', fbp: 'fb.1.1754006400000.987654321', ttp: 'TTP-COOKIE' },
  };
}

const PURCHASE_PARAMS = {
  transaction_id: '_test-sub-conversion',
  value: 9.99,
  currency: 'USD',
  items: [{ item_id: 'premium', item_name: 'Premium', price: 9.99, quantity: 1 }],
  payment_provider: 'stripe',
  payment_frequency: 'monthly',
  is_trial: false,
  is_recurring: false,
};

/** Deliver one event exactly as the payment webhook would, and hand back the per-provider results. */
function deliver({ ctx, omega, event = 'purchase', params = PURCHASE_PARAMS, attribution = fullAttribution(), trackingConsent = null, providers, identity }) {
  return conversions.deliverConversion({
    event: event,
    params: params,
    providers: providers,
    attribution: matchData.buildAttributionContext(attribution),
    identity: identity || matchData.buildIdentity({
      uid: UID,
      email: EMAIL,
      telephone: { countryCode: 1, national: 5550102030 },
      request: { ip: IP, userAgent: USER_AGENT },
    }),
    trackingConsent: trackingConsent,
    eventId: `${event}._test-webhook-event`,
    ctx: ctx,
    omega: omega,
  });
}

function descriptorFor(results, provider) {
  return results.find((result) => result.provider === provider)?.descriptor;
}

function outcomeFor(results, provider) {
  return results.find((result) => result.provider === provider)?.outcome;
}

// The pixel ids a brand configures, in the shape the config resolves them from
// (`analytics.providers.<provider>.id`).
const META_PIXEL = '_TEST_META_PIXEL';
const TIKTOK_PIXEL = '_TEST_TIKTOK_PIXEL';

/**
 * Fire one purchase at the two ad transports with the wire RECORDED.
 *
 * The delivery module is re-required with its `wonderful-fetch` replaced by a
 * recorder, so the real `sendMeta`/`sendTikTok` run — config read, body built,
 * POST issued — and the test reads exactly what a platform would have received.
 * The module and the cache entry are both restored, so every other test in this
 * file keeps the real transport.
 *
 * GA4 is out of the fire: its transport is the Omega instance's own Measurement
 * Protocol helper rather than this module's `post`, and the server half of a
 * purchase-shaped fire names the two providers that dedupe anyway.
 *
 * @param {object} options
 * @param {boolean} options.production - What the ctx answers for `isProduction()`.
 * @returns {{results: object[], calls: object[], lines: string[]}}
 */
function fireOnRecordedWire({ production }) {
  const modulePath = require.resolve('../../dist/omega/libraries/analytics/conversions.js');
  const fetchPath = require.resolve('wonderful-fetch', { paths: [path.dirname(modulePath)] });
  const realFetch = require.cache[fetchPath];
  const calls = [];
  const lines = [];
  const record = (...args) => lines.push(args.map((arg) => String(arg)).join(' '));

  require.cache[fetchPath] = {
    id: fetchPath,
    filename: fetchPath,
    loaded: true,
    exports: (url, options) => {
      calls.push({ url: url, options: options });
      return Promise.resolve({});
    },
  };
  delete require.cache[modulePath];

  // A configured brand is the only one that can send at all — without a token
  // both transports answer `skipped (not configured)` and prove nothing.
  const restoreEnv = applyEnv({ META_ACCESS_TOKEN: '_test-meta-token', TIKTOK_ACCESS_TOKEN: '_test-tiktok-token' });

  try {
    const results = require(modulePath).deliverConversion({
      event: 'purchase',
      params: PURCHASE_PARAMS,
      attribution: matchData.buildAttributionContext(fullAttribution()),
      identity: matchData.buildIdentity({ uid: UID, email: EMAIL, request: { ip: IP, userAgent: USER_AGENT } }),
      providers: ['meta', 'tiktok'],
      eventId: 'purchase._test-wire-event',
      ctx: {
        log: record,
        error: record,
        warn: record,
        isProduction: () => production,
        isDevelopment: () => !production,
      },
      omega: { config: { analytics: { providers: { meta: { id: META_PIXEL }, tiktok: { id: TIKTOK_PIXEL } } } } },
    });

    return { results: results, calls: calls, lines: lines };
  } finally {
    restoreEnv();

    if (realFetch) {
      require.cache[fetchPath] = realFetch;
    } else {
      delete require.cache[fetchPath];
    }
    delete require.cache[modulePath];
    require(modulePath);
  }
}

describe('Server conversion delivery: match data, consent gating, absent-data tolerance', () => {
  test('meta-user-data-carries-the-full-match-block', async () => {
    const { omega, ctx } = await emulator();
    const results = deliver({ ctx, omega });
    const body = conversions.buildMetaBody({
      descriptor: descriptorFor(results, 'meta'),
      identity: matchData.buildIdentity({
        uid: UID,
        email: EMAIL,
        telephone: { countryCode: 1, national: 5550102030 },
        request: { ip: IP, userAgent: USER_AGENT },
      }),
      eventId: 'purchase._test-webhook-event',
    });

    const event = body.data[0];

    assert.strictEqual(event.event_name, 'Purchase', 'the catalog names the Meta event');
    assert.strictEqual(event.event_id, 'purchase._test-webhook-event', 'the dedupe id rides the event');
    assert.strictEqual(event.action_source, 'website');

    // Identity: hashed, never raw
    assert.strictEqual(event.user_data.em, sha256('buyer@example.com'), 'email is SHA256 of the trimmed lowercase address');
    assert.strictEqual(event.user_data.ph, sha256('15550102030'), 'phone is SHA256 of the digits, country code included');
    assert.strictEqual(event.user_data.external_id, UID, 'Meta only RECOMMENDS hashing external_id, and its Pixel half sends the raw uid (#410)');
    assert.strictEqual(JSON.stringify(event).includes(EMAIL), false, 'the raw email must never appear anywhere in the body');
    assert.strictEqual(JSON.stringify(event).includes('5550102030'), false, 'the raw phone number must never appear anywhere in the body');

    // Same-device match
    assert.strictEqual(event.user_data.client_ip_address, IP);
    assert.strictEqual(event.user_data.client_user_agent, USER_AGENT);
    assert.strictEqual(event.user_data.fbc, 'fb.1.1754006400000.REAL-COOKIE', 'the real cookie wins over any construction');
    assert.strictEqual(event.user_data.fbp, 'fb.1.1754006400000.987654321');

    // Commerce, in Meta's own vocabulary (the catalog's map)
    assert.strictEqual(event.custom_data.value, 9.99);
    assert.strictEqual(event.custom_data.currency, 'USD');
    assert.deepStrictEqual(event.custom_data.content_ids, ['premium']);
    assert.strictEqual(event.custom_data.fbc, undefined, 'match data never rides the custom data');
  });

  // Meta REQUIRES `action_source` and makes its accuracy a term of use; its
  // enum names this exact case: `system_generated`, "a subscription renewal
  // that's set to auto-pay each month", never `website`. The catalog decides
  // it per event; the body is where it has to show up.
  test('a-billed-charge-tells-meta-system-generated-and-a-checkout-website', async () => {
    const { omega, ctx } = await emulator();
    const identity = matchData.buildIdentity({ uid: UID, email: EMAIL, request: { ip: IP, userAgent: USER_AGENT } });
    const actionSourceFor = (event) => conversions.buildMetaBody({
      descriptor: descriptorFor(deliver({ ctx, omega, event: event }), 'meta'),
      identity: identity,
      eventId: `${event}._test-webhook-event`,
    }).data[0].action_source;

    for (const event of ['subscription_renew', 'payment_recovered', 'trial_convert']) {
      assert.strictEqual(actionSourceFor(event), 'system_generated', `${event} bills a card with nobody present`);
    }

    for (const event of ['purchase', 'trial_start', 'subscription_cancel']) {
      assert.strictEqual(actionSourceFor(event), 'website', `${event} is something a person did on the site`);
    }
  });

  // The match block a real account can fill: Meta accepts the doc's name,
  // birthday, gender and location, so the body carries every parameter, not
  // just `em` + `external_id`. match-normalization.test.js pins each value;
  // this asserts the BODY carries them, from the one shared reader.
  test('a-full-account-fills-every-meta-parameter', async () => {
    const { omega, ctx } = await emulator();
    const identity = matchData.buildIdentity({
      uid: UID,
      user: FULL_USER_DOC,
      request: { ip: IP, userAgent: USER_AGENT },
    });

    const results = deliver({ ctx, omega, identity });
    const userData = conversions.buildMetaBody({
      descriptor: descriptorFor(results, 'meta'),
      identity: identity,
      eventId: 'purchase._test-webhook-event',
    }).data[0].user_data;

    assert.deepStrictEqual(Object.keys(userData).sort(), ['client_ip_address', 'client_user_agent', 'country', 'ct', 'db', 'em', 'external_id', 'fbc', 'fbp', 'fn', 'ge', 'ln', 'ph', 'st', 'zp'], 'every parameter Meta accepts from this account rides the body');

    // The email and phone still come off the SAME reader: a call site that
    // passes a doc must not lose the two keys it always had.
    assert.strictEqual(userData.em, sha256('ada.lovelace@example.com'), 'the doc\'s email is read and normalized like any other');
    assert.strictEqual(userData.ph, sha256('15550102030'), 'and its telephone pair');
    assert.strictEqual(JSON.stringify(userData).includes('Lovelace'), false, 'no raw personal value anywhere in the block');
  });

  // The fire log is how a brand SEES its match quality without opening an
  // ads manager: per provider, the keys that went and the accepted keys
  // that were empty. KEY NAMES ONLY: a match value, raw or hashed, must
  // never reach a log line.
  test('the-fire-log-names-the-match-keys-sent-and-the-ones-that-were-empty', async () => {
    const { omega } = await emulator();
    const lines = [];
    const record = (...args) => lines.push(args.map((arg) => String(arg)).join(' '));
    const identity = matchData.buildIdentity({ uid: UID, email: EMAIL, request: { ip: IP, userAgent: USER_AGENT } });

    conversions.deliverConversion({
      event: 'purchase',
      params: PURCHASE_PARAMS,
      attribution: matchData.buildAttributionContext({}),
      identity: identity,
      providers: ['meta'],
      eventId: 'purchase._test-fire-log',
      ctx: { log: record, error: record, warn: record, isProduction: () => false, isDevelopment: () => true },
      omega: omega,
    });

    const summary = lines.find((line) => line.startsWith('deliverConversion: purchase →'));

    assert.strictEqual(!!summary, true, `the walk logs one summary line: ${lines.join(' | ')}`);
    assert.strictEqual(summary.includes('meta blocked (dev) sent em,external_id,client_ip_address,client_user_agent;'), true, `the line names what went: ${summary}`);
    assert.strictEqual(summary.includes('empty ph,fn,ln,ct,st,zp,country,db,ge,fbc,fbp'), true, `and what the platform accepts but this fire had nothing for: ${summary}`);
    assert.strictEqual(summary.includes(EMAIL), false, 'never the raw value');
    assert.strictEqual(summary.includes(identity.emailHash), false, 'and never the hashed one either');
  });

  test('meta-constructs-fbc-from-the-captured-fbclid', async () => {
    const { omega, ctx } = await emulator();
    // The cookie never made it to checkout (cleared jar, ITP, another device)
    const attribution = fullAttribution();
    delete attribution.cookies.fbc;

    const results = deliver({ ctx, omega, attribution });
    const descriptor = descriptorFor(results, 'meta');
    const capturedMs = Date.parse('2026-08-01T00:00:00.000Z');

    assert.strictEqual(descriptor.userData.fbc, `fb.1.${capturedMs}.FB-CLICK`, 'fbc is built per Meta spec from the click id, stamped when it was captured');
    assert.strictEqual(descriptor.userData.fbp, 'fb.1.1754006400000.987654321', 'the browser cookie is untouched by the construction');

    // Nothing to build from is not an error: the fire still goes with what it has
    const noClick = fullAttribution();
    delete noClick.cookies.fbc;
    delete noClick.last.clickIds.fbclid;

    const bare = descriptorFor(deliver({ ctx, omega, attribution: noClick }), 'meta');
    assert.strictEqual(bare.userData.fbc, undefined, 'no cookie and no fbclid means no fbc, never a malformed one');
  });

  // Events API 2.0 keeps the match block FLAT: one `data[].user` object, the
  // click id a plain `user.ttclid` and the phone under `phone`, never the
  // v1.2 `data[].context` nesting. An off-spec key does not error: it
  // matches nobody, silently.
  test('tiktok-user-block-carries-the-full-match-block', async () => {
    const { omega, ctx } = await emulator();
    const results = deliver({ ctx, omega });
    const body = conversions.buildTikTokBody({
      descriptor: descriptorFor(results, 'tiktok'),
      identity: matchData.buildIdentity({
        uid: UID,
        email: EMAIL,
        telephone: { countryCode: 1, national: 5550102030 },
        request: { ip: IP, userAgent: USER_AGENT },
      }),
      eventId: 'purchase._test-webhook-event',
      pixelCode: '_TEST_PIXEL',
    });

    const event = body.data[0];

    assert.strictEqual(event.event, 'Purchase', 'the catalog names the TikTok event Purchase, not CompletePayment');
    assert.strictEqual(event.event_id, 'purchase._test-webhook-event');
    assert.strictEqual(event.user.email, sha256('buyer@example.com'), 'TikTok takes the email hashed too');
    assert.strictEqual(event.user.phone, sha256('+15550102030'), 'TikTok\'s spec is the E.164 number, plus included');
    assert.strictEqual(event.user.external_id, UID_DIGEST, 'TikTok REQUIRES external_id hashed, and a raw one matches nobody (#410)');
    assert.strictEqual(JSON.stringify(event).includes(UID_TRIMMED), false, 'the raw uid must not ride a TikTok body under any key');
    assert.strictEqual(event.user.ttp, 'TTP-COOKIE');
    assert.strictEqual(event.user.ttclid, 'TT-CLICK', 'the click id is a match key like any other in 2.0');
    assert.strictEqual(event.user.ip, IP);
    assert.strictEqual(event.user.user_agent, USER_AGENT);
    assert.strictEqual(event.properties.contents[0].content_id, 'premium', 'TikTok commerce rides its documented `contents` array ([#652])');
    assert.strictEqual(event.properties.value, 9.99);

    // The v1.2 nesting is GONE, not duplicated alongside: a body carrying
    // both shapes is how the two drift apart on the next edit.
    assert.strictEqual(Object.hasOwn(event, 'context'), false, 'the v1.2 context block never rides along');
    assert.strictEqual(JSON.stringify(event).includes('phone_number'), false, 'nor its key names');
  });

  // 2.0's REQUIRED field is `event_time`, in Unix SECONDS, the same stamp
  // Meta's body carries. An ISO string here is either a rejection or an event
  // attributed to the wrong day, and neither shows up anywhere but the
  // platform's own dashboard.
  test('the-tiktok-item-stamps-event-time-in-unix-seconds', async () => {
    const { omega, ctx } = await emulator();
    const before = Math.floor(Date.now() / 1000);
    const results = deliver({ ctx, omega });
    const event = conversions.buildTikTokBody({
      descriptor: descriptorFor(results, 'tiktok'),
      identity: matchData.buildIdentity({ uid: UID }),
      eventId: 'purchase._test-webhook-event',
      pixelCode: TIKTOK_PIXEL,
    }).data[0];

    assert.strictEqual(Number.isInteger(event.event_time), true, `event_time is an integer of seconds, not ${JSON.stringify(event.event_time)}`);
    assert.strictEqual(event.event_time >= before, true, 'stamped at build time');
    assert.strictEqual(event.event_time <= Math.floor(Date.now() / 1000), true, 'and never in the future');
    // Milliseconds pass Number.isInteger too, and are the failure the unit
    // gets wrong silently: a 13-digit stamp reads as the year 46,000.
    assert.strictEqual(String(event.event_time).length, 10, 'seconds, not milliseconds');
    assert.strictEqual(Object.hasOwn(event, 'timestamp'), false, 'the v1.2 ISO field is replaced, not kept beside it');
    assert.strictEqual(JSON.stringify(event).includes('T00:00:00'), false, 'no ISO stamp rides the item under any key');
  });

  // TikTok's Events API validates the DESTINATION at the top level of the
  // request: `event_source` and `event_source_id`. A pixel id sent only as
  // `data[].pixel_code` comes back `{"code":40002,"message":"Invalid value for
  // event_source_id: not a valid string."}` on every live fire.
  test('the-tiktok-body-names-the-pixel-in-event-source-id', async () => {
    const { omega, ctx } = await emulator();
    const results = deliver({ ctx, omega });
    const body = conversions.buildTikTokBody({
      descriptor: descriptorFor(results, 'tiktok'),
      identity: matchData.buildIdentity({ uid: UID }),
      eventId: 'purchase._test-webhook-event',
      pixelCode: TIKTOK_PIXEL,
    });

    assert.strictEqual(body.event_source_id, TIKTOK_PIXEL, 'the configured pixel id is the event source id TikTok validates');
    assert.strictEqual(body.event_source, 'web', 'a conversion for a website is the web source');
    assert.strictEqual(body.data[0].pixel_code, undefined, 'one home for the id: a second copy in the data item is what drifted');
  });

  test('the-tiktok-send-puts-the-configured-pixel-on-the-wire', async () => {
    // The body test above proves the SHAPE; this one proves the id actually
    // reaches it: the resolution step is where a send goes wrong.
    const { calls, lines } = fireOnRecordedWire({ production: true });
    const tiktok = calls.find((call) => call.url.includes('business-api.tiktok.com'));

    assert.strictEqual(!!tiktok, true, `a configured brand in production must reach TikTok: ${lines.join(' | ')}`);
    assert.strictEqual(tiktok.options.body.event_source_id, TIKTOK_PIXEL, 'the id on the wire is the one config resolved');
    assert.strictEqual(tiktok.options.body.event_source, 'web');
    assert.strictEqual(JSON.stringify(tiktok.options.body).includes('pixel_code'), false, 'the v1.2 field never rides along');

    // The other transport is the control: it was delivering all along.
    const meta = calls.find((call) => call.url.includes('graph.facebook.com'));

    assert.strictEqual(!!meta, true, `Meta must still be reached: ${lines.join(' | ')}`);
    assert.strictEqual(meta.url.includes(`/${META_PIXEL}/events`), true, 'Meta names its pixel in the path');
  });

  // A server conversion has no page of its own (a webhook fires from Stripe's
  // servers), so the only URL it can honestly claim is the one the attribution
  // touch captured. Without it TikTok's item has no `page` and Meta's event no
  // `event_source_url`, and both platforms score the match lower.
  test('the-page-the-conversion-happened-on-rides-both-ad-bodies', async () => {
    const { omega, ctx } = await emulator();
    const context = matchData.buildAttributionContext(fullAttribution());

    assert.strictEqual(context.url, 'https://brand.test/pricing?utm_source=meta', 'the CREDITED touch\'s url reaches the adapters');
    assert.strictEqual(context.referrer, 'https://facebook.com/', 'and the referrer it landed from');

    const results = deliver({ ctx, omega });
    const identity = matchData.buildIdentity({ uid: UID });

    const meta = conversions.buildMetaBody({
      descriptor: descriptorFor(results, 'meta'),
      identity: identity,
      eventId: 'purchase._test-webhook-event',
    }).data[0];

    const tiktok = conversions.buildTikTokBody({
      descriptor: descriptorFor(results, 'tiktok'),
      identity: identity,
      eventId: 'purchase._test-webhook-event',
      pixelCode: TIKTOK_PIXEL,
    }).data[0];

    assert.strictEqual(meta.event_source_url, 'https://brand.test/pricing?utm_source=meta', 'Meta reads the conversion\'s page as event_source_url');
    assert.deepStrictEqual(tiktok.page, { url: 'https://brand.test/pricing?utm_source=meta', referrer: 'https://facebook.com/' }, 'TikTok 2.0 reads it as the item\'s page object');

    // It is context, not commerce and not a match key: a url in either
    // block is an off-spec field the platform reads as neither.
    assert.strictEqual(meta.custom_data.url, undefined, 'the page never rides Meta\'s custom data');
    assert.strictEqual(tiktok.properties.url, undefined, 'nor TikTok\'s properties');
    assert.strictEqual(tiktok.user.url, undefined, 'nor either match block');
    assert.strictEqual(meta.user_data.url, undefined);

    // GA4's Measurement Protocol gets no invented slot: the campaign params
    // are what its half of this attribution has always been.
    assert.strictEqual(descriptorFor(results, 'google').payload.url, undefined, 'GA4 gains no url param');
  });

  test('a-direct-landing-sends-a-page-of-the-url-alone', async () => {
    const { omega, ctx } = await emulator();
    // The landing capture writes `referrer: null` for a visit that came from
    // no page at all (a typed url, an app link). An empty referrer key is a
    // field we tried and failed to send.
    const attribution = fullAttribution();
    attribution.last.referrer = null;

    const results = deliver({ ctx, omega, attribution });
    const identity = matchData.buildIdentity({ uid: UID });

    const meta = conversions.buildMetaBody({
      descriptor: descriptorFor(results, 'meta'),
      identity: identity,
      eventId: 'purchase._test-webhook-event',
    }).data[0];

    const tiktok = conversions.buildTikTokBody({
      descriptor: descriptorFor(results, 'tiktok'),
      identity: identity,
      eventId: 'purchase._test-webhook-event',
      pixelCode: TIKTOK_PIXEL,
    }).data[0];

    assert.strictEqual(meta.event_source_url, 'https://brand.test/pricing?utm_source=meta', 'the url still goes: a referrer was never part of Meta\'s field');
    assert.deepStrictEqual(tiktok.page, { url: 'https://brand.test/pricing?utm_source=meta' }, 'the page is the url alone');
    assert.strictEqual(Object.hasOwn(tiktok.page, 'referrer'), false, 'never an empty referrer beside it');
  });

  test('no-touch-url-means-no-page-and-no-event-source-url', async () => {
    const { omega, ctx } = await emulator();
    // The raw-API recovery lane: no browser was ever involved, so there is
    // no touch and no url. An invented one is worse than an absent one:
    // the brand's home page would credit every recovered order to a page
    // nobody converted on.
    const results = deliver({ ctx, omega, attribution: {}, identity: matchData.buildIdentity({ uid: UID }) });
    const identity = matchData.buildIdentity({ uid: UID });

    const meta = conversions.buildMetaBody({
      descriptor: descriptorFor(results, 'meta'),
      identity: identity,
      eventId: 'purchase._test-webhook-event',
    }).data[0];

    const tiktok = conversions.buildTikTokBody({
      descriptor: descriptorFor(results, 'tiktok'),
      identity: identity,
      eventId: 'purchase._test-webhook-event',
      pixelCode: TIKTOK_PIXEL,
    }).data[0];

    assert.strictEqual(Object.hasOwn(meta, 'event_source_url'), false, 'Meta gets no key at all, never an empty string');
    assert.strictEqual(Object.hasOwn(tiktok, 'page'), false, 'and TikTok no empty page object');
  });

  test('google-gains-the-campaign-params-and-gclid', async () => {
    const { omega, ctx } = await emulator();
    const descriptor = descriptorFor(deliver({ ctx, omega }), 'google');

    assert.strictEqual(descriptor.name, 'purchase');
    assert.strictEqual(descriptor.payload.source, 'meta', 'last touch is the credited one');
    assert.strictEqual(descriptor.payload.medium, 'cpc');
    assert.strictEqual(descriptor.payload.campaign, 'launch');
    assert.strictEqual(descriptor.payload.term, 'omega');
    assert.strictEqual(descriptor.payload.content, 'hero');
    assert.strictEqual(descriptor.payload.gclid, 'G-CLICK', 'the Google click id rides as an event param');
    assert.strictEqual(descriptor.payload.value, 9.99, 'the commerce params are untouched');
    assert.strictEqual(descriptor.payload.fbc, undefined, 'another platform\'s match data never rides GA4');
  });

  test('campaign-falls-back-to-the-first-touch', async () => {
    const { omega, ctx } = await emulator();
    // A user who arrived on a tagged link and never came back through one:
    // last touch is only ever written by a tagged visit.
    const attribution = fullAttribution();
    delete attribution.last;

    const descriptor = descriptorFor(deliver({ ctx, omega, attribution }), 'google');

    assert.strictEqual(descriptor.payload.source, 'newsletter', 'first touch credits the conversion when there is no last');
    assert.strictEqual(descriptor.payload.medium, 'email');
    assert.strictEqual(descriptor.payload.campaign, undefined, 'a param the touch never carried is absent, not empty');
  });

  test('marketing-declined-blocks-meta-and-tiktok-but-not-google', async () => {
    const { omega, ctx } = await emulator();
    const results = deliver({
      ctx,
      omega,
      trackingConsent: { analytics: true, marketing: false, region: 'opt-in', version: 1 },
    });

    assert.strictEqual(outcomeFor(results, 'meta'), 'skipped (consent: marketing)', 'an opted-out user reaches no ad platform');
    assert.strictEqual(outcomeFor(results, 'tiktok'), 'skipped (consent: marketing)');
    assert.strictEqual(descriptorFor(results, 'meta'), undefined, 'a blocked provider never even resolves its payload');
    assert.strictEqual(outcomeFor(results, 'google').startsWith('skipped (consent'), false, 'analytics was granted, so GA4 still counts it');
  });

  test('analytics-declined-blocks-google-but-not-the-ad-platforms', async () => {
    const { omega, ctx } = await emulator();
    const results = deliver({
      ctx,
      omega,
      trackingConsent: { analytics: false, marketing: true, region: 'opt-in', version: 1 },
    });

    assert.strictEqual(outcomeFor(results, 'google'), 'skipped (consent: analytics)');
    assert.strictEqual(outcomeFor(results, 'meta').startsWith('skipped (consent'), false, 'the two categories gate independently');
  });

  test('an-absent-snapshot-is-not-a-denial', async () => {
    const { omega, ctx } = await emulator();
    // A legacy order, or one minted by the raw-API recovery lane, carries no
    // snapshot at all. Blocking it would be a silent revenue hole.
    for (const snapshot of [null, undefined, {}]) {
      const granted = conversions.resolveTrackingConsent(snapshot);

      assert.strictEqual(granted.analytics, true, `${JSON.stringify(snapshot)} allows analytics`);
      assert.strictEqual(granted.marketing, true, `${JSON.stringify(snapshot)} allows marketing`);
    }

    const results = deliver({ ctx, omega, trackingConsent: null });

    for (const provider of ['google', 'meta', 'tiktok']) {
      assert.strictEqual(outcomeFor(results, provider).startsWith('skipped (consent'), false, `${provider} fires without a snapshot`);
    }
  });

  test('an-order-with-no-attribution-still-fires-on-external-id', async () => {
    const { omega, ctx } = await emulator();
    // The raw-API recovery lane: no browser was ever involved, so there is no
    // attribution, no cookies and no request pair.
    const results = deliver({
      ctx,
      omega,
      attribution: {},
      identity: matchData.buildIdentity({ uid: UID }),
    });

    const body = conversions.buildMetaBody({
      descriptor: descriptorFor(results, 'meta'),
      identity: matchData.buildIdentity({ uid: UID }),
      eventId: 'purchase._test-webhook-event',
    });

    assert.deepStrictEqual(body.data[0].user_data, { external_id: UID }, 'external_id alone, no empty match keys invented');

    // The lane where external_id is the ONLY match key is exactly where its
    // shape decides whether the fire matches anybody at all.
    const tiktok = conversions.buildTikTokBody({
      descriptor: descriptorFor(results, 'tiktok'),
      identity: matchData.buildIdentity({ uid: UID }),
      eventId: 'purchase._test-webhook-event',
      pixelCode: '_TEST_PIXEL',
    });

    assert.deepStrictEqual(tiktok.data[0].user, { external_id: UID_DIGEST }, 'TikTok\'s lone match key is the digest its Events API requires');

    assert.strictEqual(descriptorFor(results, 'google').payload.source, undefined, 'no campaign params either');
    assert.strictEqual(outcomeFor(results, 'meta').startsWith('skipped (consent'), false, 'missing match data never blocks the fire');
  });

  // `sign_up` is a `placement: 'both'` event whose halves do NOT all dedupe:
  // Meta and TikTok merge on event_id, but GA4 counts a Measurement Protocol
  // sign_up beside the browser's gtag one as two registrations. So the server
  // half names the providers it owns; GA4 stays mapped for the client.
  test('a-provider-the-other-half-owns-is-never-fired', async () => {
    const { omega, ctx } = await emulator();
    const results = deliver({
      ctx,
      omega,
      event: 'sign_up',
      params: { method: 'email', user_id: UID },
      providers: ['meta', 'tiktok'],
    });

    assert.strictEqual(outcomeFor(results, 'google'), 'skipped (not selected)', 'GA4 must not be fired by a half that cannot dedupe against the other');
    assert.strictEqual(descriptorFor(results, 'google'), undefined, 'an unselected provider never even resolves its payload');

    // The two that DO dedupe are resolved and handed to their transport.
    for (const provider of ['meta', 'tiktok']) {
      assert.strictEqual(descriptorFor(results, provider).name, 'CompleteRegistration', `${provider} resolves its native event`);
      assert.strictEqual(outcomeFor(results, provider).startsWith('skipped (not selected)'), false, `${provider} is this half's to fire`);
    }

    // Unrestricted stays unrestricted: the seam is opt-in per fire.
    const everyProvider = deliver({ ctx, omega, event: 'sign_up', params: { method: 'email', user_id: UID } });

    assert.strictEqual(outcomeFor(everyProvider, 'google').startsWith('skipped (not selected)'), false, 'a fire that names no providers reaches every mapped one');
  });

  test('an-account-with-no-phone-sends-no-phone-hash', async () => {
    // The account schema stores the pair as NUMBERS defaulting to 0. Hashing
    // that would give every phoneless account the same match key, junk the
    // platforms would happily match strangers to each other on.
    for (const hash of [matchData.hashPhone, matchData.hashPhoneE164]) {
      assert.strictEqual(hash({ countryCode: 0, national: 0 }), null, 'the schema default is no phone');
      assert.strictEqual(hash(undefined), null);
    }

    assert.strictEqual(matchData.hashPhone({ countryCode: 1, national: 5550102030 }), sha256('15550102030'), 'a real number still hashes');

    // Firebase Auth hands the trigger an E.164 string instead of the pair.
    assert.strictEqual(matchData.hashPhone('+1 555-010-2030'), sha256('15550102030'), 'the Auth record shape hashes to the same digest');

    const identity = matchData.buildIdentity({ uid: UID, telephone: { countryCode: 0, national: 0 } });

    assert.strictEqual(Object.hasOwn(identity, 'metaPhoneHash'), false, 'an unresolvable match key is absent, never empty');
    assert.strictEqual(Object.hasOwn(identity, 'tiktokPhoneHash'), false, 'and neither normalization invents one');
  });

  // The platforms do not agree on what to hash: Meta's advanced matching wants
  // bare digits, TikTok's Events API the E.164 form WITH the plus. Same person,
  // two digests; an off-spec key does not error, it silently matches nobody.
  test('the-phone-hash-is-normalized-per-provider-spec', async () => {
    const { omega, ctx } = await emulator();
    const telephone = { countryCode: 1, national: 5550102030 };
    const identity = matchData.buildIdentity({ uid: UID, telephone: telephone });

    assert.strictEqual(identity.metaPhoneHash, sha256('15550102030'), 'Meta hashes the bare digits');
    assert.strictEqual(identity.tiktokPhoneHash, sha256('+15550102030'), 'TikTok hashes the E.164 number');
    assert.strictEqual(identity.metaPhoneHash === identity.tiktokPhoneHash, false, 'two specs, two digests, never one hash for both');

    // The same normalizers the browser half uses (`@omega.js/analytics/identity`),
    // so a server conversion and a pixel event carry the SAME match key.
    const results = deliver({ ctx, omega, identity });

    const meta = conversions.buildMetaBody({ descriptor: descriptorFor(results, 'meta'), identity: identity, eventId: 'purchase._test-webhook-event' });
    const tiktok = conversions.buildTikTokBody({ descriptor: descriptorFor(results, 'tiktok'), identity: identity, eventId: 'purchase._test-webhook-event', pixelCode: '_TEST_PIXEL' });

    assert.strictEqual(meta.data[0].user_data.ph, sha256('15550102030'), 'the Meta body carries the digits-only digest');
    assert.strictEqual(tiktok.data[0].user.phone, sha256('+15550102030'), 'the TikTok body carries the E.164 digest');
  });

  test('an-event-name-the-catalog-does-not-know-is-loud-and-harmless', async () => {
    const { omega, ctx } = await emulator();
    // A typo in a canonical name gets its own outcome word: read as a null from
    // every adapter it would look like a deliberate non-mapping, and a webhook
    // could stop reporting revenue with clean logs. The walk still cannot take
    // the webhook down with it.
    const warnings = [];
    const record = (line) => warnings.push(String(line));
    const guarded = { ...ctx, log: record, error: record, warn: record };

    const results = conversions.deliverConversion({
      event: 'purchsae',
      params: PURCHASE_PARAMS,
      eventId: 'purchsae._test-typo',
      ctx: guarded,
      omega: omega,
    });

    for (const provider of ['google', 'meta', 'tiktok']) {
      assert.strictEqual(outcomeFor(results, provider), 'skipped (unknown event)', `${provider} must say the NAME was wrong, not that the provider declined to map a real event`);
    }

    const loud = warnings.filter((line) => line.includes('[unknown canonical event]'));

    assert.strictEqual(loud.length, 1, `exactly one loud line, not one per provider: ${warnings.join(' | ')}`);
    assert.strictEqual(loud[0].includes('purchsae'), true, `the line must name the offender: ${loud[0]}`);
  });

  test('the-outcomes-an-ad-platform-has-no-use-for-reach-google-only', async () => {
    const { omega, ctx } = await emulator();
    // The catalog maps none of these on Meta or TikTok: an unmapped provider is
    // a decision, and the adapter skips rather than inventing an event. A lapsed
    // trialist is a win-back audience, not one to hide ads from; the other two
    // stay dark to an ad platform because no money moved.
    for (const event of ['subscription_uncancel', 'subscription_plan_change', 'trial_lapse']) {
      const results = deliver({ ctx, omega, event });

      assert.strictEqual(descriptorFor(results, 'google').name, event, `${event} resolves on GA4 under its own name`);
      assert.strictEqual(outcomeFor(results, 'meta'), 'skipped (no mapping)', `${event} has no Meta mapping`);
      assert.strictEqual(outcomeFor(results, 'tiktok'), 'skipped (no mapping)', `${event} has no TikTok mapping`);
    }
  });

  test('a-cancellation-and-a-refund-build-exclusion-audiences-worth-zero', async () => {
    const { omega, ctx } = await emulator();
    // The churn moments an ad platform CAN use: neither Meta nor TikTok can
    // subtract revenue, but both build an exclusion audience from a custom
    // event. So each fire that reaches GA4 resolves on both platforms too, at
    // value ZERO: a refund carrying its amount would ADD to their reported return.
    for (const [event, native] of [['subscription_cancel', 'SubscriptionCancel'], ['refund', 'Refund']]) {
      const results = deliver({ ctx, omega, event });

      const google = descriptorFor(results, 'google');
      const meta = descriptorFor(results, 'meta');
      const tiktok = descriptorFor(results, 'tiktok');

      assert.strictEqual(google.name, event, `${event} still resolves on GA4 under its own name`);
      assert.strictEqual(google.payload.value, 9.99, 'GA4 keeps the real number: its revenue report is where a refund nets out');

      assert.strictEqual(meta.name, native, `${event} reaches Meta as ${native}`);
      assert.strictEqual(meta.kind, 'custom', 'Meta defines no churn event, so the pixel command is trackCustom');
      assert.strictEqual(meta.payload.value, 0, 'a churn signal must never book revenue in an ad account');
      assert.deepStrictEqual(meta.payload.content_ids, ['premium'], 'the plan is what makes the audience worth building');

      assert.strictEqual(tiktok.name, native, `${event} reaches TikTok as ${native}`);
      assert.strictEqual(tiktok.kind, 'custom');
      assert.strictEqual(tiktok.payload.value, 0, 'TikTok cannot subtract revenue either');
      assert.strictEqual(tiktok.payload.contents[0].content_id, 'premium');
      assert.strictEqual(tiktok.payload.contents[0].price, undefined, 'the per-item price would put the amount back on the wire');
      assert.strictEqual(tiktok.payload.contents[0].quantity, undefined, 'so it comes off with the value, like Meta\'s signal');

      // The bodies that would go on the wire carry the same zero.
      const body = conversions.buildMetaBody({ descriptor: meta, identity: {}, eventId: `${event}._test-webhook-event` });
      const tiktokBody = conversions.buildTikTokBody({ descriptor: tiktok, identity: {}, eventId: `${event}._test-webhook-event`, pixelCode: '_TEST_PIXEL' });

      assert.strictEqual(body.data[0].event_name, native);
      assert.strictEqual(body.data[0].custom_data.value, 0);
      assert.strictEqual(tiktokBody.data[0].event, native);
      assert.strictEqual(tiktokBody.data[0].properties.value, 0);
      assert.strictEqual(JSON.stringify(tiktokBody).includes('9.99'), false, 'no amount rides a churn body under ANY key');
    }
  });

  test('a-trial-conversion-reaches-all-three-as-real-revenue', async () => {
    const { omega, ctx } = await emulator();
    // The one lifecycle event where money actually moved, so unlike the four
    // above it carries a full mapping: GA4's standard purchase (revenue
    // belongs in the revenue report) and each ad platform's Purchase, which
    // is what every real charge is to them.
    const results = deliver({
      ctx,
      omega,
      event: 'trial_convert',
      params: { ...PURCHASE_PARAMS, is_trial: true, is_recurring: false },
    });

    const google = descriptorFor(results, 'google');

    assert.strictEqual(google.name, 'purchase', 'the first real charge lands in GA4 revenue');
    assert.strictEqual(google.payload.value, 9.99);
    assert.strictEqual(google.payload.is_trial, true, 'the flag pair is what marks it inside GA4 purchase');
    assert.strictEqual(google.payload.is_recurring, false);

    assert.strictEqual(descriptorFor(results, 'meta').name, 'Purchase');
    assert.strictEqual(descriptorFor(results, 'tiktok').name, 'Purchase');
  });

  // An emulator boot seeds personas, and each one fires the server half of
  // `sign_up`: ungated, that is fake registrations on the brand's live pixel.
  // The gate is the one `@omega.js/monitoring` and the GA4 Measurement
  // Protocol helper use: outside production, nothing goes out.
  test('a-dev-run-resolves-the-whole-walk-and-delivers-nothing', async () => {
    const { results, calls, lines } = fireOnRecordedWire({ production: false });

    assert.strictEqual(calls.length, 0, `an emulator run must reach no platform: ${calls.map((call) => call.url).join(', ')}`);

    for (const [provider, native] of [['meta', 'Purchase'], ['tiktok', 'Purchase']]) {
      assert.strictEqual(outcomeFor(results, provider), 'blocked (dev)', `${provider} says it was blocked, not that it sent`);
      assert.strictEqual(descriptorFor(results, provider).name, native, `${provider} still resolves: the dev trace names what WOULD have fired`);

      const blocked = lines.filter((line) => line.includes(`[${provider}]`) && line.includes('blocked (dev)'));

      assert.strictEqual(blocked.length, 1, `exactly one blocked line for ${provider}: ${lines.join(' | ')}`);
      assert.strictEqual(blocked[0].includes('purchase'), true, `the line names the event: ${blocked[0]}`);
    }

    // And the same fire in production is the proof the gate reads the
    // environment rather than simply never sending.
    assert.strictEqual(fireOnRecordedWire({ production: true }).calls.length, 2, 'production still delivers to both platforms');
  });
});
