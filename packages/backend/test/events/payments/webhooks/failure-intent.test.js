/**
 * Test: a failed webhook closes out its checkout intent
 *
 * The webhook trigger resolves the orderId partway through processing, so something
 * can throw before that point (an unresolvable UID, a fetchResource failure). The
 * failure path then resolves the orderId from what IS available (the webhook payload
 * the provider library can read one out of) and fails the intent with it: no
 * payments-intents/{orderId} stays 'pending' forever.
 */
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { subscriptionItems } = require('../../../../dist/omega/libraries/payment/providers/test.js');
const { runTrigger, subscriptionPayload } = require('../../../lib/_webhook-harness.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');

const ORDER_ID = '9119-9119-9119';

/**
 * The intent a failed run leaves behind.
 * @param {string|null} uid - Whom the event names, null for nobody
 * @param {object} [seed] - The documents there before it
 * @returns {Promise<object>} Its `status` and its `owner`
 */
async function intentAfterFailure(uid, seed) {
  const event = { orderId: ORDER_ID, resourceId: '_test-sub-fails' };
  const { metadata, ...payload } = subscriptionPayload({ uid, ...event });
  const { store } = await runTrigger({
    ...event,
    uid,
    eventId: '_test-evt-fails',
    // An event that names nobody carries no uid at all, and ends for want of one
    payload: { ...payload, metadata: uid ? metadata : { orderId: ORDER_ID } },
    authUids: ['ada'],
    seed,
    failPath: `payments-orders/${ORDER_ID}`,
  });
  const { status, owner } = store.get(`payments-intents/${ORDER_ID}`);

  return { status, owner };
}

describe('Webhook failure closes out its payments-intent', () => {
  const state = {};
  const step = steps();

  test('seed-pending-intent', step(async () => {
    const { firestore } = await emulator();

    state.orderId = ORDER_ID;
    state.resourceId = `_test-sub-no-uid-${Date.now()}`;
    state.eventId = `_test-evt-no-uid-${Date.now()}`;

    await firestore.set(`payments-intents/${ORDER_ID}`, {
      id: ORDER_ID,
      owner: null,
      status: 'pending',
      provider: 'test',
      metadata: {
        created: stamp(),
      },
    });

    const intentDoc = await firestore.get(`payments-intents/${ORDER_ID}`);
    assert.strictEqual(intentDoc.status, 'pending', 'Intent should start pending');
  }));

  test('send-webhook-with-no-uid', step(async () => {
    const { http, config } = await emulator();
    // Carries the orderId but no uid, and names a subscription no order was ever
    // written for, so nothing can reconstruct the uid and processing throws
    const response = await http.as('none').post(`omega/payments/webhook?provider=test&key=${config.webhookKey}`, {
      id: state.eventId,
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: state.resourceId,
          object: 'subscription',
          status: 'active',
          metadata: { orderId: state.orderId },
          cancel_at_period_end: false,
          start_date: Math.floor(Date.now() / 1000),
          items: subscriptionItems({ product: 'prod_test_failure_intent', interval: 'month', periodStart: Math.floor(Date.now() / 1000), periodEnd: Math.floor(Date.now() / 1000) + 86400 }),
        },
      },
    });

    assertSuccess(response, 'Webhook should be accepted (it fails during processing, not at the door)');
  }));

  test('webhook-fails-and-intent-is-failed', step(async (t) => {
    const { firestore } = await emulator();
    await t.waitFor(async () => {
      const doc = await firestore.get(`payments-webhooks/${state.eventId}`);
      assert.ok(doc?.status === 'failed');
    }, { timeout: 15000, interval: 500 });

    const webhookDoc = await firestore.get(`payments-webhooks/${state.eventId}`);
    assert.match(webhookDoc.error, /no UID/i, 'The webhook should have failed on the unresolvable UID');

    // The point: the intent never hangs pending behind that failure
    const intentDoc = await firestore.get(`payments-intents/${state.orderId}`);
    assert.strictEqual(intentDoc.status, 'failed', 'The intent should be marked failed, not left pending');
    assert.ok(intentDoc.error, 'The intent should carry the failure reason');
  }));

  test('an-intent-keeps-its-owner-and-one-the-failure-makes-says-whom-the-run-knows', async () => {
    const standing = { [`payments-intents/${ORDER_ID}`]: { id: ORDER_ID, owner: 'ada', status: 'pending' } };

    assert.deepStrictEqual(await intentAfterFailure(null, standing), { status: 'failed', owner: 'ada' }, 'an event that names nobody takes no owner away');
    assert.deepStrictEqual(await intentAfterFailure('ada'), { status: 'failed', owner: 'ada' }, 'a made one is the person\'s the event was of');
    assert.deepStrictEqual(await intentAfterFailure(null), { status: 'failed', owner: null }, 'and nobody\'s when nobody was found');
  });
});
