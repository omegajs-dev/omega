/**
 * Test: marketing/webhook/forward route, the handler called directly
 *
 * The forwarder is gated on omega.isParent(): the brand names no company, or names
 * itself as one (`company: { id: 'self' }`). It runs on a real instance, and the brands it
 * fans out to are read from a project of the case's own on the emulator; `fetch` is a
 * stand-in, since each child is another brand's live backend.
 *
 * URL derivation: brand.url 'https://somiibo.com' →
 * 'https://api.somiibo.com/omega/marketing/webhook?provider=X&key=Y'. A brand without a
 * brand.url is skipped silently, and one failed child never breaks the others.
 */

const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const route = loadHandler(require.resolve('../../../dist/omega/routes/marketing/webhook/forward/post.js'));
const assert = require('node:assert/strict');
const { describe, test, before, after, applyEnv } = require('@omega.js/backend/test');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega } = require('../../lib/_own-omega.js');
const { callHandler } = require('../../lib/_route-harness.js');

// The key the route checks and hands each child.
applyEnv({ OMEGA_WEBHOOK_KEY: 'test-key' });

// The stand-in sits at globalThis.fetch, the network boundary wonderful-fetch
// calls on every request. Each call is recorded as it reached the wire: the
// URL less wonderful-fetch's `cb` cache breaker, and the JSON body.
const realFetch = globalThis.fetch;
const fetchCalls = [];
let childAnswer = null;

async function standInFetch(url, init) {
  const target = new URL(url);

  target.searchParams.delete('cb');

  const call = { url: target.toString(), body: JSON.parse(init.body) };

  fetchCalls.push(call);

  return Response.json(childAnswer(call.url));
}

const ROOT_COMPANY = { id: 'self', url: 'https://itwcreativeworks.com', images: {} };
const SENDGRID = { provider: 'sendgrid', key: 'test-key' };

/** A brand's registry document, at the url its website has. */
const brandAt = (id, url) => ({ brand: { id, url } });

/**
 * One event forwarded by a backend whose whole `brands` collection is `brands`.
 * @param {object} options
 * @param {object} options.query - The request's query
 * @param {*} [options.body] - The provider's body
 * @param {Object<string, object>} [options.brands] - The registry's documents, by id
 * @param {object} [options.config] - Config keys over the webhook root's
 * @param {function(string): object} [options.child] - What a child answers, given its url
 * @returns {Promise<{ code: number, body: * }>} What the route put on the wire
 */
async function forward({ query, body = [], brands = {}, config = {}, child = () => ({ received: true }) }) {
  const { admin } = await ownFirestore({ docs: Object.fromEntries(Object.entries(brands).map(([id, data]) => [`brands/${id}`, data])) });

  fetchCalls.length = 0;
  childAnswer = child;

  return callHandler({
    omega: ownOmega({ admin, config: { company: ROOT_COMPANY, ...config } }),
    handler: route,
    functionName: 'marketing-webhook-forward',
    req: { query, body },
  });
}

describe('webhook/forward fans a provider event out to every brand', () => {
  before(() => {
    globalThis.fetch = standInFetch;
  });
  after(() => {
    globalThis.fetch = realFetch;
  });

  // ─── Gating ───
  test('returns-404-when-the-brand-belongs-to-a-company', async () => {
    const sent = await forward({
      query: SENDGRID,
      brands: { somiibo: brandAt('somiibo', 'https://somiibo.com') },
      config: { company: { id: 'itw-creative-works', url: 'https://itwcreativeworks.com', images: {} } },
    });

    assert.strictEqual(sent.code, 404, 'should return 404');
    assert.strictEqual(fetchCalls.length, 0, 'should NOT call fetch when gated');
  });

  test('allows-route-when-the-brand-is-the-company', async () => {
    // No brands, but route still reaches the fan-out step
    const sent = await forward({ query: SENDGRID });

    assert.strictEqual(sent.code, 200, "should return 200 when company.id is 'self'");
    assert.strictEqual(sent.body.forwarded, 0, 'no brands means 0 forwarded');
  });

  // ─── Auth ───
  test('rejects-missing-provider', async () => {
    const sent = await forward({ query: { key: 'test-key' } });

    assert.strictEqual(sent.code, 400, 'missing provider → 400');
  });

  test('rejects-missing-key', async () => {
    const sent = await forward({ query: { provider: 'sendgrid' } });

    assert.strictEqual(sent.code, 401, 'missing key → 401');
  });

  test('rejects-wrong-key', async () => {
    const sent = await forward({ query: { provider: 'sendgrid', key: 'wrong-key' } });

    assert.strictEqual(sent.code, 401, 'wrong key → 401');
  });

  // ─── Fan-out logic ───
  test('derives-api-url-from-brand-url-and-fans-out', async () => {
    const body = [{ sg_event_id: 'evt1', event: 'group_unsubscribe', email: 't@example.com' }];
    const sent = await forward({
      query: SENDGRID,
      body,
      brands: { somiibo: brandAt('somiibo', 'https://somiibo.com'), chatsy: brandAt('chatsy', 'https://chatsy.com') },
    });

    assert.deepStrictEqual(fetchCalls.map((call) => call.url).sort(), [
      'https://api.chatsy.com/omega/marketing/webhook?provider=sendgrid&key=test-key',
      'https://api.somiibo.com/omega/marketing/webhook?provider=sendgrid&key=test-key',
    ], 'should fan out to both brands, each child URL derived correctly');
    assert.deepStrictEqual(fetchCalls.map((call) => call.body), [body, body], 'raw body forwarded unchanged');
    assert.strictEqual(sent.body.succeeded, 2, '2 children succeeded');
  });

  test('forwards-raw-body-unchanged-for-beehiiv', async () => {
    const body = {
      id: 'beehiiv-evt1',
      event: 'subscription.unsubscribed',
      email: 'x@example.com',
      publication_id: 'pub_abc',
    };

    await forward({ query: { provider: 'beehiiv', key: 'test-key' }, body, brands: { somiibo: brandAt('somiibo', 'https://somiibo.com') } });

    assert.strictEqual(fetchCalls.length, 1);
    assert.ok(fetchCalls[0].url.includes('provider=beehiiv'), 'provider param preserved');
    assert.deepStrictEqual(fetchCalls[0].body, body, 'raw Beehiiv body forwarded unchanged');
  });

  test('skips-brands-without-brand-url', async () => {
    await forward({
      query: SENDGRID,
      brands: {
        somiibo: brandAt('somiibo', 'https://somiibo.com'),
        'partial-brand': { brand: { id: 'partial-brand' } },
        'no-brand-key': {},
      },
    });

    assert.strictEqual(fetchCalls.length, 1, 'only the brand with a URL should be fanned to');
    assert.ok(fetchCalls[0].url.includes('api.somiibo.com'), 'somiibo was the one called');
  });

  test('failure-isolation-one-bad-child-does-not-break-others', async () => {
    const sent = await forward({
      query: SENDGRID,
      brands: {
        somiibo: brandAt('somiibo', 'https://somiibo.com'),
        chatsy: brandAt('chatsy', 'https://chatsy.com'),
        dashqr: brandAt('dashqr', 'https://dashqr.com'),
      },
      child: (url) => {
        if (url.includes('chatsy.com')) {
          throw new Error('connection refused');
        }
        return { received: true };
      },
    });

    assert.strictEqual(fetchCalls.length, 3, 'all 3 children attempted');
    assert.strictEqual(sent.code, 200, 'response is still 200: provider should not retry parent');
    assert.strictEqual(sent.body.succeeded, 2, '2 children succeeded');
    assert.strictEqual(sent.body.failed, 1, '1 child failed');
    assert.ok(sent.body.failures, 'failures array populated');
    assert.strictEqual(sent.body.failures[0].brandId, 'chatsy', 'failure entry names the brand');
  });

  test('invalid-brand-url-counted-as-failure-not-thrown', async () => {
    const sent = await forward({
      query: SENDGRID,
      brands: { somiibo: brandAt('somiibo', 'https://somiibo.com'), broken: brandAt('broken', 'not-a-valid-url') },
    });

    assert.strictEqual(sent.code, 200, 'route still returns 200');
    assert.strictEqual(sent.body.succeeded, 1, 'somiibo succeeded');
    assert.strictEqual(sent.body.failed, 1, 'broken brand counted as failed');
    assert.strictEqual(fetchCalls.length, 1, 'only the valid URL was actually fetched');
  });

  test('self-is-included-in-fanout', async () => {
    // The parent's own brand IS expected to be in the brands collection.
    // It should be fanned to via HTTP like any other brand, so its own
    // @omega.js/backend processes its own user updates the same way as siblings.
    await forward({
      query: SENDGRID,
      brands: {
        'itw-creative-works': brandAt('itw-creative-works', 'https://itwcreativeworks.com'),
        somiibo: brandAt('somiibo', 'https://somiibo.com'),
      },
      config: { brand: { id: 'itw-creative-works' } },
    });

    assert.strictEqual(fetchCalls.length, 2, 'parent fans out to ALL brands including itself');
    assert.ok(fetchCalls.some((call) => call.url.includes('api.itwcreativeworks.com')), 'self IS in the fan-out target list');
  });

  test('zero-brands-handled-gracefully', async () => {
    const sent = await forward({ query: SENDGRID });

    assert.strictEqual(fetchCalls.length, 0);
    assert.strictEqual(sent.code, 200, 'still 200 with no brands');
    assert.strictEqual(sent.body.forwarded, 0);
  });
});
