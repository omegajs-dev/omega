/**
 * Test: marketing/webhook/forward route — unit-style coverage
 *
 * Why this exists as a unit test (not an emulator test):
 *
 * The forwarder is gated on omega.isParent(): the brand names no company, or
 * names itself as one (`company: { id: 'self' }`, #677). In real test runs
 * we run AGAINST a child brand's @omega.js/backend (Somiibo, etc.), so the route is invisible
 * (404). To verify the fan-out logic, we exercise the route handler directly
 * against a mocked admin SDK + mocked fetch, no HTTP needed.
 *
 * What's covered:
 *   - Gate: returns 404 if omega.isParent() returns false (the brand belongs to a company)
 *   - Auth: returns 401 if key missing/wrong
 *   - Provider validation: returns 400 if missing
 *   - Brand iteration: reads brands collection, derives API URLs
 *   - URL derivation: brand.url 'https://somiibo.com' → 'https://api.somiibo.com/omega/marketing/webhook?provider=X&key=Y'
 *   - Body forwarding: raw body POSTed to every child unchanged
 *   - Failure isolation: one failed child doesn't break the others
 *   - Brands without brand.url skipped silently
 */

const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const route = loadHandler(require.resolve('../../dist/omega/routes/marketing/webhook/forward/post.js'));
const assert = require('node:assert/strict');
const { describe, test, before, after, withEnv } = require('@omega.js/backend/test');

// The stand-in sits at globalThis.fetch, the network boundary wonderful-fetch
// calls on every request. Each call is recorded as it reached the wire: the
// URL less wonderful-fetch's `cb` cache breaker, and the JSON body.
const realFetch = globalThis.fetch;
const fetchCalls = [];
let fetchMockBehavior = () => ({ received: true });

async function standInFetch(url, init) {
  const target = new URL(url);

  target.searchParams.delete('cb');

  const call = { url: target.toString(), body: JSON.parse(init.body) };

  fetchCalls.push(call);

  return new Response(JSON.stringify(fetchMockBehavior(call.url)), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

// --- Test scaffolding ---

function makeFirestoreMock(brandDocs) {
  return {
    collection: (name) => {
      if (name !== 'brands') {
        throw new Error(`Unexpected collection: ${name}`);
      }
      return {
        get: async () => ({
          forEach: (cb) => {
            for (const { id, data } of brandDocs) {
              cb({ id, data: () => data });
            }
          },
        }),
      };
    },
  };
}

function makeAdminMock(brandDocs) {
  const fs = makeFirestoreMock(brandDocs);
  return { firestore: () => fs };
}

function makeAssistant({ query, body }) {
  const responses = [];
  return {
    request: { query: query || {} },
    req: { body: body !== undefined ? body : [] },
    log: () => {},
    error: () => {},
    respond: (data, opts) => {
      responses.push({ data, code: opts?.code || 200 });
      return { data, code: opts?.code || 200 };
    },
    _responses: responses,
  };
}

function makeOmega(configOverrides) {
  const config = {
    company: { id: 'self', url: 'https://itwcreativeworks.com', images: {} },
    ...configOverrides,
  };
  return {
    config,
    // The real gate's rule (#677): no company, or this brand IS the company
    isParent: () => !config.company?.id || config.company.id === 'self',
  };
}

function resetFetchMock() {
  fetchCalls.length = 0;
  fetchMockBehavior = () => ({ received: true });
}

describe('webhook/forward unit tests (mocked admin + fetch)', () => {
  before(() => {
    globalThis.fetch = standInFetch;
  });
  after(() => {
    globalThis.fetch = realFetch;
  });

  // ─── Gating ───
  test('returns-404-when-the-brand-belongs-to-a-company', async () => {
    await withEnv({ OMEGA_WEBHOOK_KEY: 'test-key' }, async () => {
      resetFetchMock();
      const ctx = makeAssistant({ query: { provider: 'sendgrid', key: 'test-key' } });
      const omega = makeOmega({ company: { id: 'itw-creative-works', url: 'https://itwcreativeworks.com', images: {} } }); // belongs to a company
      const admin = makeAdminMock([]);

      await route({ ctx, omega: { ...omega, firebase: { admin } } });

      assert.strictEqual(ctx._responses.length, 1, 'should respond once');
      assert.strictEqual(ctx._responses[0].code, 404, 'should return 404');
      assert.strictEqual(fetchCalls.length, 0, 'should NOT call fetch when gated');
    });
  });

  test('allows-route-when-the-brand-is-the-company', async () => {
    await withEnv({ OMEGA_WEBHOOK_KEY: 'test-key' }, async () => {
      resetFetchMock();
      const ctx = makeAssistant({ query: { provider: 'sendgrid', key: 'test-key' } });
      const omega = makeOmega({ company: { id: 'self', url: 'https://itwcreativeworks.com', images: {} } });
      const admin = makeAdminMock([]); // No brands, but route still reaches the fan-out step

      await route({ ctx, omega: { ...omega, firebase: { admin } } });

      assert.strictEqual(ctx._responses[0].code, 200, "should return 200 when company.id is 'self'");
      assert.strictEqual(ctx._responses[0].data.forwarded, 0, 'no brands means 0 forwarded');
    });
  });

  // ─── Auth ───
  test('rejects-missing-provider', async () => {
    await withEnv({ OMEGA_WEBHOOK_KEY: 'test-key' }, async () => {
      resetFetchMock();
      const ctx = makeAssistant({ query: { key: 'test-key' } }); // no provider
      const omega = makeOmega();
      const admin = makeAdminMock([]);

      await route({ ctx, omega: { ...omega, firebase: { admin } } });

      assert.strictEqual(ctx._responses[0].code, 400, 'missing provider → 400');
    });
  });

  test('rejects-missing-key', async () => {
    await withEnv({ OMEGA_WEBHOOK_KEY: 'test-key' }, async () => {
      resetFetchMock();
      const ctx = makeAssistant({ query: { provider: 'sendgrid' } }); // no key
      const omega = makeOmega();
      const admin = makeAdminMock([]);

      await route({ ctx, omega: { ...omega, firebase: { admin } } });

      assert.strictEqual(ctx._responses[0].code, 401, 'missing key → 401');
    });
  });

  test('rejects-wrong-key', async () => {
    await withEnv({ OMEGA_WEBHOOK_KEY: 'real-key' }, async () => {
      resetFetchMock();
      const ctx = makeAssistant({ query: { provider: 'sendgrid', key: 'wrong-key' } });
      const omega = makeOmega();
      const admin = makeAdminMock([]);

      await route({ ctx, omega: { ...omega, firebase: { admin } } });

      assert.strictEqual(ctx._responses[0].code, 401, 'wrong key → 401');
    });
  });

  // ─── Fan-out logic ───
  test('derives-api-url-from-brand-url-and-fans-out', async () => {
    await withEnv({ OMEGA_WEBHOOK_KEY: 'test-key' }, async () => {
      resetFetchMock();
      const body = [{ sg_event_id: 'evt1', event: 'group_unsubscribe', email: 't@example.com' }];
      const ctx = makeAssistant({
        query: { provider: 'sendgrid', key: 'test-key' },
        body,
      });
      const omega = makeOmega();
      const admin = makeAdminMock([
        { id: 'somiibo', data: { brand: { id: 'somiibo', url: 'https://somiibo.com' } } },
        { id: 'chatsy', data: { brand: { id: 'chatsy', url: 'https://chatsy.com' } } },
      ]);

      await route({ ctx, omega: { ...omega, firebase: { admin } } });

      assert.strictEqual(fetchCalls.length, 2, 'should fan out to both brands');
      assert.strictEqual(fetchCalls[0].url, 'https://api.somiibo.com/omega/marketing/webhook?provider=sendgrid&key=test-key', 'first child URL derived correctly');
      assert.strictEqual(fetchCalls[1].url, 'https://api.chatsy.com/omega/marketing/webhook?provider=sendgrid&key=test-key', 'second child URL derived correctly');
      assert.deepStrictEqual(fetchCalls[0].body, body, 'raw body forwarded unchanged');
      assert.strictEqual(ctx._responses[0].data.succeeded, 2, '2 children succeeded');
    });
  });

  test('forwards-raw-body-unchanged-for-beehiiv', async () => {
    await withEnv({ OMEGA_WEBHOOK_KEY: 'test-key' }, async () => {
      resetFetchMock();
      const body = {
        id: 'beehiiv-evt1',
        event: 'subscription.unsubscribed',
        email: 'x@example.com',
        publication_id: 'pub_abc',
      };
      const ctx = makeAssistant({
        query: { provider: 'beehiiv', key: 'test-key' },
        body,
      });
      const omega = makeOmega();
      const admin = makeAdminMock([
        { id: 'somiibo', data: { brand: { id: 'somiibo', url: 'https://somiibo.com' } } },
      ]);

      await route({ ctx, omega: { ...omega, firebase: { admin } } });

      assert.strictEqual(fetchCalls.length, 1);
      assert.ok(fetchCalls[0].url.includes('provider=beehiiv'), 'provider param preserved');
      assert.deepStrictEqual(fetchCalls[0].body, body, 'raw Beehiiv body forwarded unchanged');
    });
  });

  test('skips-brands-without-brand-url', async () => {
    await withEnv({ OMEGA_WEBHOOK_KEY: 'test-key' }, async () => {
      resetFetchMock();
      const ctx = makeAssistant({ query: { provider: 'sendgrid', key: 'test-key' }, body: [] });
      const omega = makeOmega();
      const admin = makeAdminMock([
        { id: 'somiibo', data: { brand: { id: 'somiibo', url: 'https://somiibo.com' } } },
        { id: 'partial-brand', data: { brand: { id: 'partial-brand' /* no url */ } } },
        { id: 'no-brand-key', data: { /* no brand at all */ } },
      ]);

      await route({ ctx, omega: { ...omega, firebase: { admin } } });

      assert.strictEqual(fetchCalls.length, 1, 'only the brand with a URL should be fanned to');
      assert.ok(fetchCalls[0].url.includes('api.somiibo.com'), 'somiibo was the one called');
    });
  });

  test('failure-isolation-one-bad-child-does-not-break-others', async () => {
    await withEnv({ OMEGA_WEBHOOK_KEY: 'test-key' }, async () => {
      resetFetchMock();
      fetchMockBehavior = (url) => {
        if (url.includes('chatsy.com')) {
          throw new Error('connection refused');
        }
        return { received: true };
      };

      const ctx = makeAssistant({ query: { provider: 'sendgrid', key: 'test-key' }, body: [] });
      const omega = makeOmega();
      const admin = makeAdminMock([
        { id: 'somiibo', data: { brand: { id: 'somiibo', url: 'https://somiibo.com' } } },
        { id: 'chatsy', data: { brand: { id: 'chatsy', url: 'https://chatsy.com' } } },
        { id: 'dashqr', data: { brand: { id: 'dashqr', url: 'https://dashqr.com' } } },
      ]);

      await route({ ctx, omega: { ...omega, firebase: { admin } } });

      assert.strictEqual(fetchCalls.length, 3, 'all 3 children attempted');
      const response = ctx._responses[0];
      assert.strictEqual(response.code, 200, 'response is still 200: provider should not retry parent');
      assert.strictEqual(response.data.succeeded, 2, '2 children succeeded');
      assert.strictEqual(response.data.failed, 1, '1 child failed');
      assert.ok(response.data.failures, 'failures array populated');
      assert.strictEqual(response.data.failures[0].brandId, 'chatsy', 'failure entry names the brand');
    });
  });

  test('invalid-brand-url-counted-as-failure-not-thrown', async () => {
    await withEnv({ OMEGA_WEBHOOK_KEY: 'test-key' }, async () => {
      resetFetchMock();
      const ctx = makeAssistant({ query: { provider: 'sendgrid', key: 'test-key' }, body: [] });
      const omega = makeOmega();
      const admin = makeAdminMock([
        { id: 'somiibo', data: { brand: { id: 'somiibo', url: 'https://somiibo.com' } } },
        { id: 'broken', data: { brand: { id: 'broken', url: 'not-a-valid-url' } } },
      ]);

      await route({ ctx, omega: { ...omega, firebase: { admin } } });

      const response = ctx._responses[0];
      assert.strictEqual(response.code, 200, 'route still returns 200');
      assert.strictEqual(response.data.succeeded, 1, 'somiibo succeeded');
      assert.strictEqual(response.data.failed, 1, 'broken brand counted as failed');
      assert.strictEqual(fetchCalls.length, 1, 'only the valid URL was actually fetched');
    });
  });

  test('self-is-included-in-fanout', async () => {
    // The parent's own brand IS expected to be in the brands collection.
    // It should be fanned to via HTTP like any other brand, so its own
    // @omega.js/backend processes its own user updates the same way as siblings.
    await withEnv({ OMEGA_WEBHOOK_KEY: 'test-key' }, async () => {
      resetFetchMock();
      const ctx = makeAssistant({ query: { provider: 'sendgrid', key: 'test-key' }, body: [] });
      const omega = makeOmega({ brand: { id: 'itw-creative-works' } });
      const admin = makeAdminMock([
        { id: 'itw-creative-works', data: { brand: { id: 'itw-creative-works', url: 'https://itwcreativeworks.com' } } },
        { id: 'somiibo', data: { brand: { id: 'somiibo', url: 'https://somiibo.com' } } },
      ]);

      await route({ ctx, omega: { ...omega, firebase: { admin } } });

      assert.strictEqual(fetchCalls.length, 2, 'parent fans out to ALL brands including itself');
      assert.ok(fetchCalls.some(c => c.url.includes('api.itwcreativeworks.com')), 'self IS in the fan-out target list');
    });
  });

  test('zero-brands-handled-gracefully', async () => {
    await withEnv({ OMEGA_WEBHOOK_KEY: 'test-key' }, async () => {
      resetFetchMock();
      const ctx = makeAssistant({ query: { provider: 'sendgrid', key: 'test-key' }, body: [] });
      const omega = makeOmega();
      const admin = makeAdminMock([]);

      await route({ ctx, omega: { ...omega, firebase: { admin } } });

      assert.strictEqual(fetchCalls.length, 0);
      assert.strictEqual(ctx._responses[0].code, 200, 'still 200 with no brands');
      assert.strictEqual(ctx._responses[0].data.forwarded, 0);
    });
  });
});
