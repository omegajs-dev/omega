/**
 * Test: an order id nobody already holds.
 *
 * A repeated id would OVERWRITE another customer's intent, so `mint()` generates, checks,
 * retries, and gives up LOUDLY rather than hand back an id that is taken.
 *
 * The ids are the real generator's, checked against a project of the case's own on the
 * emulator. A collision is another checkout's intent taking the id the instant before
 * `mint()` looks it up, the only way 12 random digits collide on demand.
 */
const OrderId = require('../../dist/omega/libraries/payment/order-id.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');
const { aroundReads } = require('../lib/_firestore-faults.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const ORDER_ID = /^\d{4}-\d{4}-\d{4}$/;

/**
 * Mint one id while another checkout takes the first `collisions` ids it looks up.
 * @param {number} collisions - How many ids are taken
 * @returns {Promise<{ orderId: string|undefined, thrown: Error|undefined, taken: string[], own: object, logs: string[] }>}
 */
async function mintAgainst(collisions) {
  const own = await ownFirestore();
  const taken = [];
  const { ctx, logs } = ownContext(ownOmega({ admin: own.admin }));

  aroundReads(own.admin, {
    before: async (docPath) => {
      if (taken.length === collisions) return;
      const id = docPath.slice('payments-intents/'.length);
      taken.push(id);
      await own.admin.firestore().doc(docPath).set({ id, owner: 'somebody-else' });
    },
  });

  const outcome = await OrderId.mint({ admin: own.admin, ctx })
    .then((orderId) => ({ orderId }), (thrown) => ({ thrown }));

  return { ...outcome, taken, own, logs };
}

describe('Order ids are minted against the intents that already exist', () => {
  test('an-unused-id-is-handed-back-on-the-first-try', async () => {
    const { orderId, own, logs } = await mintAgainst(0);

    assert.match(orderId, ORDER_ID, 'An id no intent holds is the id the checkout gets');
    assert.strictEqual(logs.length, 0, `Nothing to say about an uncontended mint, got: ${logs.join(' | ')}`);
    assert.strictEqual((await own.all()).size, 0, 'and minting writes nothing: the checkout does');
  });

  test('a-duplicate-is-thrown-away-and-the-next-id-is-used', async () => {
    const { orderId, taken: [taken], own, logs } = await mintAgainst(1);

    assert.match(taken, ORDER_ID, 'the first id was taken as mint() looked it up');
    assert.match(orderId, ORDER_ID, 'the checkout still gets an id');
    assert.notStrictEqual(orderId, taken, 'The taken id is never handed out; the next one is');
    assert.ok(logs.some((line) => line.includes(taken) && /collision/i.test(line)), `The collision must be recorded, got: ${logs.join(' | ')}`);
    assert.strictEqual((await own.read(`payments-intents/${taken}`)).owner, 'somebody-else', 'and the other customer keeps the intent');
  });

  test('a-mint-that-only-ever-collides-fails-loudly', async () => {
    // Never silently: an id that is already an intent would overwrite the
    // purchase behind it, so an exhausted mint is an error, not a fallback.
    const { orderId, thrown, taken } = await mintAgainst(Infinity);

    assert.strictEqual(orderId, undefined, 'a taken id is never handed back');
    assert.match(thrown.message, /order id/i, `The error should say what could not be minted, got: ${thrown.message}`);
    assert.strictEqual(new Set(taken).size, OrderId.MAX_ATTEMPTS, 'every attempt was a fresh id, and each was taken');
  });
});
