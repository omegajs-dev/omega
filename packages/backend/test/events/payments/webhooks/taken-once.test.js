/**
 * Test: a payment's event is run once, however many deliveries of it arrive together: its
 * first one, late, beside the one the sweep makes as it starts the event again. The second
 * finds the event taken, so it sends nothing, reports nothing and undoes nothing.
 *
 * The real trigger and the real sweep run over a Firestore of the case's own on the emulator.
 * The event names no order, since an order's own claim would stop a second mail by itself.
 * Each `… skipped (testing mode)` line is one mail or report that would have gone out.
 */
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const onWrite = loadHandler(require.resolve('../../../../dist/omega/events/firestore/payments-webhooks/on-write.js'));
const sweep = loadHandler(require.resolve('../../../../dist/omega/events/cron/frequent/sweep-jobs.js'));
const { CONFIG, subscriptionPayload, stamp } = require('../../../lib/_webhook-harness.js');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../../lib/_own-omega.js');
const { failWrites, meetAtReads } = require('../../../lib/_firestore-faults.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-taken-once-uid';
const ORDER_ID = '_test-taken-once-order';
const RESOURCE_ID = '_test-taken-once-sub';
const EVENT_ID = '_test-taken-once-evt';
const EVENT_PATH = `payments-webhooks/${EVENT_ID}`;
const INTENT_PATH = `payments-intents/${ORDER_ID}`;
const EVENT_TYPE = 'customer.subscription.created';
const MINUTE = 60 * 1000;

const BUYER = { auth: { uid: UID, email: 'buyer@example.com' }, personal: { name: { first: 'Ada', last: 'Lovelace' } }, subscription: { product: { id: 'basic', name: 'Basic' }, status: 'active' } };

/** The event of a first subscription, as the webhook route stores it. */
function storedEvent({ orderId = null } = {}) {
  const resource = subscriptionPayload({ uid: UID, orderId, resourceId: RESOURCE_ID });

  return {
    id: EVENT_ID,
    provider: 'test',
    status: 'pending',
    raw: { id: EVENT_ID, type: EVENT_TYPE, data: { object: resource } },
    owner: UID,
    event: { type: EVENT_TYPE, category: 'subscription', resourceType: 'subscription', resourceId: RESOURCE_ID, refundId: null, chargeId: null },
    metadata: { created: stamp() },
  };
}

/** A project holding the event and its buyer, and `deliver(before, after)`, one delivery of it. */
async function waiting(event, docs = {}) {
  const own = await ownFirestore({ docs: { [EVENT_PATH]: event, [`users/${UID}`]: BUYER, ...docs }, authUids: [UID] });
  const omega = ownOmega({ config: CONFIG, admin: own.admin });
  const { ctx, logs } = ownContext(omega);

  return {
    ...own,
    omega,
    ctx,
    logs,
    deliver: (before, after) => onWrite({ ctx, change: { before: { data: () => before }, after: { data: () => after } }, context: { params: { eventId: EVENT_ID } } }),
  };
}

/** How many lines hold these words. */
const count = (logs, words) => logs.filter((line) => line.includes(words)).length;

describe('an event of a payment', () => {
  test('whose first delivery is late, and arrives with the sweep\'s, is run once', async (t) => {
    const event = storedEvent();
    const { admin, read, omega, ctx, logs, deliver } = await waiting(event);
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + (31 * MINUTE) });
    await sweep({ omega, ctx });
    const again = await read(EVENT_PATH);
    assert.deepStrictEqual([again.status, again.retryCount], ['pending', 1], 'the sweep starts it again');
    meetAtReads(admin, 2, [EVENT_PATH]);

    await Promise.all([deliver(undefined, event), deliver(event, again)]);

    assert.strictEqual(count(logs, 'Transition handler skipped (testing mode)'), 1, `one mail: ${logs.join(' | ')}`);
    assert.strictEqual(count(logs, 'Payment analytics skipped (testing mode)'), 1, 'one report');
    assert.strictEqual(count(logs, 'Marketing sync skipped (testing mode)'), 1, 'one contact');
    const { status, transition } = await read(EVENT_PATH);
    assert.deepStrictEqual({ status, transition }, { status: 'completed', transition: 'new-subscription' });
  });

  test('delivered again, where a second run would fail: the event and the purchase stay completed', async (t) => {
    // Within one second, or the order's own newer stamp would end a second run as stale
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const event = storedEvent({ orderId: ORDER_ID });
    const { admin, read, deliver } = await waiting(event, { [INTENT_PATH]: { id: ORDER_ID, status: 'pending' } });
    await deliver(undefined, event);
    failWrites(admin, (docPath) => docPath === `users/${UID}`);

    await deliver(undefined, event);

    assert.deepStrictEqual([(await read(EVENT_PATH)).status, (await read(INTENT_PATH)).status], ['completed', 'completed']);
  });
});
