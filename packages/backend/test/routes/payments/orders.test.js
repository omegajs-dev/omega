/**
 * Test: GET /payments/orders, every order of a brand, or one of them, for an admin alone
 *
 * An order's document holds all the payment service sent, with the buyer's address and IP. The
 * route answers the summary the buyer sees, with whose order it is and what the service calls
 * it. Each case is a whole request over a backend of its own.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ADMIN, ownBackend } = require('../../lib/_request-lines.js');
const { stamp } = require('../../lib/_webhook-harness.js');

/** What stands in each order, and in no answer. */
const PRIVATE = ['buyer@omegajs-test.dev', '12 Analytical Row', '203.0.113.7', 'fingerprint-of-the-card', 'Mozilla', 'footer'];

/** The order of a paid plan, as the payment service's events write it. */
const order = (id, owner, created) => ({
  id,
  type: 'subscription',
  owner,
  productId: 'premium',
  provider: 'stripe',
  resourceId: `sub_${id}`,
  unified: {
    product: { id: 'premium', name: 'Premium' },
    status: 'active',
    payment: { provider: 'stripe', orderId: id, resourceId: `sub_${id}`, unitAmount: 1999, currency: 'EUR', frequency: 'monthly' },
  },
  raw: { customer_email: 'buyer@omegajs-test.dev', shipping: { address: { line1: '12 Analytical Row' } }, card: { fingerprint: 'fingerprint-of-the-card' } },
  request: { ip: '203.0.113.7', userAgent: 'Mozilla/5.0' },
  attribution: { source: 'footer' },
  metadata: { created: stamp(created) },
});

const DOCS = {
  ...ADMIN.docs,
  'users/ada': { auth: { uid: 'ada', email: 'ada@omegajs-test.dev' }, roles: { admin: false }, api: { privateKey: 'key-of-ada' } },
  // Their ids are in another order than their days
  'payments-orders/2222-2222-2222': order('2222-2222-2222', 'ada', 1768392000),
  'payments-orders/3333-3333-3333': order('3333-3333-3333', 'grace', 1768478400),
  'payments-orders/1111-1111-1111': order('1111-1111-1111', 'ada', 1768564800),
};

/** The one of the first day as the route answers it. */
const OLDEST = {
  id: '2222-2222-2222',
  type: 'subscription',
  productId: 'premium',
  productName: 'Premium',
  status: 'active',
  refunded: false,
  refundable: false,
  unitAmount: 1999,
  currency: 'EUR',
  frequency: 'monthly',
  provider: 'stripe',
  date: { timestamp: '2026-01-14T12:00:00.000Z', timestampUNIX: 1768392000 },
  owner: 'ada',
  resourceId: 'sub_2222-2222-2222',
};

/**
 * A backend that holds the three orders.
 * @param {object} t - The case
 * @returns {Promise<{ orders: function(string, string=): Promise<object>, changed: function(): Promise<string[]> }>} `orders(query, key)`
 *   is one request, an admin's unless a key names another caller, or `null` nobody
 */
async function backendOf(t) {
  const { ask, changed } = await ownBackend(t, { docs: DOCS });

  return { changed, orders: (query, key = ADMIN.key) => ask({ path: `/omega/payments/orders?${query}`, ...(key && { key }) }) };
}

describe('GET /payments/orders', () => {
  test('the orders of every buyer, the newest first and page by page, and reading them changes nothing', async (t) => {
    const { orders, changed } = await backendOf(t);
    const pages = [];

    for (const query of ['limit=2', 'limit=2&startAfter=3333-3333-3333']) {
      const { status, text } = await orders(query);

      assert.strictEqual(status, 200, text);
      const { orders: found, ...page } = JSON.parse(text);
      pages.push({ ...page, found: found.map(({ id, owner }) => `${id} of ${owner}`) });
    }

    assert.deepStrictEqual(pages, [
      { success: true, count: 2, nextCursor: '3333-3333-3333', found: ['1111-1111-1111 of ada', '3333-3333-3333 of grace'] },
      { success: true, count: 1, nextCursor: null, found: ['2222-2222-2222 of ada'] },
    ]);
    assert.deepStrictEqual(await changed(), []);
  });

  test('an order is its summary, its owner and the service\'s own id, and nothing the service sent, in the list and alone', async (t) => {
    const { orders } = await backendOf(t);
    const [list, one] = [await orders(''), await orders('id=2222-2222-2222')];

    assert.deepStrictEqual([list.status, one.status], [200, 200], `${list.text} ${one.text}`);
    assert.deepStrictEqual(JSON.parse(one.text), { success: true, order: OLDEST });
    assert.deepStrictEqual(JSON.parse(list.text).orders.at(-1), OLDEST);
    assert.deepStrictEqual(PRIVATE.filter((words) => list.text.includes(words) || one.text.includes(words)), []);
  });

  test('an order nobody made is a 404', async (t) => {
    const { orders } = await backendOf(t);
    const { status, text } = await orders('id=4444-4444-4444');

    assert.strictEqual(status, 404, text);
    assert.match(text, /^Order not found/);
  });

  test('nobody signed in is a 401, and a buyer a 403, also for an order of their own', async (t) => {
    const { orders } = await backendOf(t);

    for (const query of ['', 'id=2222-2222-2222']) {
      const [nobody, buyer] = [await orders(query, null), await orders(query, 'key-of-ada')];

      assert.deepStrictEqual([nobody.status, buyer.status], [401, 403], `?${query}: ${nobody.text}, ${buyer.text}`);
    }
  });
});
