/**
 * Test: the webhook pipeline's three writes land together or not at all
 *
 * A subscription event writes users/{uid}.subscription, payments-orders/{orderId} and
 * payments-intents/{orderId}. Split, they could leave the user PAID with no order, and
 * the order page, the cancel endpoint and the refund lane all read the order.
 *
 * The real trigger runs on the emulator (_webhook-harness.js). The failing order write
 * is the one fault laid over it: the admin SDK bypasses rules, so every write is legal.
 */
const { runTrigger } = require('../../../lib/_webhook-harness.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-atomic-uid';
const ORDER_ID = '4242-4242-4242';
const RESOURCE_ID = '_test-atomic-sub';
const EVENT_ID = '_test-atomic-evt';

/** The event this suite is about, with only the failing write left to choose */
function runEvent({ failPath } = {}) {
  return runTrigger({
    uid: UID,
    orderId: ORDER_ID,
    resourceId: RESOURCE_ID,
    eventId: EVENT_ID,
    failPath: failPath,
  });
}

describe('Webhook pipeline writes are atomic (no split payment state)', () => {
  test('a healthy event writes the subscription, the order and the intent', async () => {
    const { store } = await runEvent();

    assert.strictEqual(store.get(`users/${UID}`)?.subscription?.status, 'active', 'the subscription lands');
    assert.strictEqual(store.get(`payments-orders/${ORDER_ID}`)?.owner, UID, 'the order lands');
    assert.strictEqual(store.get(`payments-intents/${ORDER_ID}`)?.status, 'completed', 'the intent is closed out');
    assert.strictEqual(store.get(`payments-webhooks/${EVENT_ID}`)?.status, 'completed', 'the webhook completes');
  });

  test('a failed order write leaves NO subscription behind it', async () => {
    // The order's own write, in the batch: the claim taken on that doc before it lands
    const { store } = await runEvent({ failPath: (path, data) => path === `payments-orders/${ORDER_ID}` && !!data?.unified });

    assert.ok(!store.get(`users/${UID}`)?.subscription, 'the user must not be left paid with no order');
    const { transitions, ...rest } = store.get(`payments-orders/${ORDER_ID}`);
    assert.ok(transitions, 'the claim on the order is there');
    assert.deepStrictEqual(rest, { owner: UID }, 'the order write is the one that failed: beside the claim the record says only whose it is');
    assert.strictEqual(store.get(`payments-intents/${ORDER_ID}`)?.status, 'failed', 'the failure path still closes the intent');
    assert.strictEqual(store.get(`payments-webhooks/${EVENT_ID}`)?.status, 'failed', 'the webhook is marked failed');
  });
});
