/**
 * Test: the backend's analytics readers derive from the one row per provider.
 *
 * `ANALYTICS_PROVIDERS` (`@omega.js/config`) states each provider's facts once.
 * The server senders, the match blocks and the signup fire's provider selection
 * keep their functions here, so each must be exactly the rows that say so: a
 * row without its reader, or a reader without a row, fails here.
 *
 * Plain node: the delivery runs on a real instance outside production, so the
 * walk resolves every body and nothing reaches a platform.
 */
const conversions = require('../../dist/omega/libraries/analytics/conversions.js');
const matchData = require('../../dist/omega/libraries/analytics/match-data.js');
const signup = require('../../dist/omega/libraries/analytics/signup.js');
const { ANALYTICS_PROVIDERS, analyticsProvider } = require('../../dist/vendor/config/index.js');
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');
const { stamp } = require('../lib/_webhook-harness.js');

// A configured brand: without a token a sender answers before the walk reaches its body.
applyEnv({ META_ACCESS_TOKEN: '_test-meta-token', TIKTOK_ACCESS_TOKEN: '_test-tiktok-token' });

const UID = '_test-provider-registry-uid';
const EVENT_ID = 'purchase._test-provider-registry';

// An account and a visit holding every value a match block can carry, so an
// absent key in a body is the block's, never the fixture's.
const FULL_USER_DOC = {
  auth: { uid: UID, email: 'Ada.Lovelace@Example.COM' },
  personal: {
    name: { first: 'Ada', last: 'Lovelace' },
    birthday: stamp(477360000),
    gender: 'female',
    location: { country: 'US', region: 'California', city: 'San Diego', postalCode: '94035' },
    telephone: { countryCode: 1, national: 5550102030 },
  },
};

const FULL_ATTRIBUTION = {
  last: {
    tags: { utm_source: 'meta', utm_medium: 'cpc' },
    clickIds: { fbclid: 'FB-CLICK', gclid: 'G-CLICK', ttclid: 'TT-CLICK' },
    url: 'https://brand.test/pricing',
    timestamp: '2026-08-01T00:00:00.000Z',
  },
  cookies: { fbc: 'fb.1.1754006400000.REAL-COOKIE', fbp: 'fb.1.1754006400000.987654321', ttp: 'TTP-COOKIE' },
};

const IDENTITY = matchData.buildIdentity({
  uid: UID,
  user: FULL_USER_DOC,
  request: { ip: '203.0.113.7', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
});

// Where each provider's match block lands in the body its sender posts
const USER_BLOCK = {
  meta: (descriptor) => conversions.buildMetaBody({ descriptor, identity: IDENTITY, eventId: EVENT_ID }).data[0].user_data,
  tiktok: (descriptor) => conversions.buildTikTokBody({ descriptor, identity: IDENTITY, eventId: EVENT_ID, pixelCode: '_TEST_TIKTOK_PIXEL' }).data[0].user,
};

/** The row ids a predicate picks, sorted */
function ids(predicate) {
  return Object.values(ANALYTICS_PROVIDERS).filter(predicate).map((row) => row.id).sort();
}

/**
 * One purchase walked for the given providers, its results per provider.
 * `lines` collects `{ method, text }` per logged line; `production` picks the environment.
 */
function deliverFull(providers, { lines = [], production = false } = {}) {
  const omega = ownOmega({
    config: { analytics: { providers: { meta: { id: '_TEST_META_PIXEL' }, tiktok: { id: '_TEST_TIKTOK_PIXEL' } } } },
    env: production ? { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined } : {},
  });
  const { ctx, calls } = ownContext(omega);

  const results = conversions.deliverConversion({
    event: 'purchase',
    params: { transaction_id: '_test-registry-order', value: 9.99, currency: 'USD', items: [{ item_id: 'premium', price: 9.99, quantity: 1 }] },
    providers: providers,
    attribution: matchData.buildAttributionContext(FULL_ATTRIBUTION),
    identity: IDENTITY,
    eventId: EVENT_ID,
    ctx,
    omega,
  });

  lines.push(...calls.map(({ level, line }) => ({ method: level, text: line })));

  return results;
}

describe('Analytics provider rows: the server senders, the match blocks and the signup fire', () => {
  test('the-server-senders-are-exactly-the-rows-that-say-serverSender', async () => {
    assert.deepStrictEqual(Object.keys(conversions.SENDERS).sort(), ids((row) => row.serverSender), 'a sender for every row that says it has one, and none for a row that does not');
    assert.deepStrictEqual(ids((row) => row.serverSender), ['google', 'meta', 'tiktok'], 'every provider takes a server conversion');
  });

  test('each-match-block-is-exactly-its-rows-match-keys-and-google-has-none', async () => {
    const withKeys = ids((row) => row.matchKeys.length > 0);

    assert.deepStrictEqual(analyticsProvider('google').matchKeys, [], 'GA4 takes its campaign fields as event params, never a match block');
    assert.deepStrictEqual(Object.keys(conversions.MATCH_BLOCKS).sort(), withKeys, 'a match block for every row with match keys, and none for a row without');

    const results = deliverFull(withKeys);

    for (const id of withKeys) {
      const descriptor = results.find((result) => result.provider === id)?.descriptor;

      assert.strictEqual(Boolean(USER_BLOCK[id]), true, `${id} has match keys, so its body carries a match block`);
      assert.deepStrictEqual(Object.keys(USER_BLOCK[id](descriptor)).sort(), [...analyticsProvider(id).matchKeys].sort(), `${id}'s body carries exactly its row's match keys`);
    }
  });

  test('the-signup-fire-goes-to-the-rows-that-dedupe-on-event-id', async () => {
    const fire = signup.buildSignupFire({ authUser: { uid: UID }, userRecord: {}, request: {} });

    assert.deepStrictEqual([...fire.providers].sort(), ids((row) => row.dedupesOnEventId), 'the server half reaches exactly the providers that collapse it with the browser half');
    assert.deepStrictEqual(ids((row) => row.dedupesOnEventId), ['meta', 'tiktok'], 'GA4 has no event-id slot, so the browser half owns its registration count');
  });

  // A webhook's conversion is revenue already earned: a stale id in its list
  // must cost a warning, never the conversion the known providers still owe.
  test('an-unknown-provider-id-warns-and-the-known-ones-still-deliver', async () => {
    const unknownWarnings = (lines) => lines.filter((line) => line.text.includes('ga4'));

    // Production too: the list names the unknown id alone, so nothing reaches a platform
    const live = [];
    deliverFull(['ga4'], { lines: live, production: true });
    assert.deepStrictEqual(unknownWarnings(live).map((line) => line.method), ['warn'], `production warns once: ${JSON.stringify(live)}`);
    assert.strictEqual(unknownWarnings(live)[0].text.includes('purchase'), true, 'and the warning names the event');

    const lines = [];
    const results = deliverFull(['ga4', 'meta', 'tiktok'], { lines: lines });
    assert.deepStrictEqual(unknownWarnings(lines).map((line) => line.method), ['warn'], `development warns once: ${JSON.stringify(lines)}`);
    assert.strictEqual(unknownWarnings(lines)[0].text.includes('purchase'), true, 'and the warning names the event');

    for (const id of ['meta', 'tiktok']) {
      const result = results.find((entry) => entry.provider === id);

      assert.strictEqual(Boolean(result && result.descriptor), true, `${id} still resolves its conversion`);
      assert.strictEqual(result.outcome.startsWith('skipped'), false, `${id} is walked to its sender, got "${result.outcome}"`);
    }
  });
});
