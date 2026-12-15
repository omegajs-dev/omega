/**
 * Test: a failed webhook closes out its checkout intent
 *
 * The webhook trigger resolves the orderId partway through processing, so something
 * can throw before that point (an unresolvable UID, a fetchResource failure). The
 * failure path then resolves the orderId from what IS available (the webhook payload
 * the provider library can read one out of) and fails the intent with it: no
 * payments-intents/{orderId} stays 'pending' forever.
 */
const powertools = require('node-powertools');
const { subscriptionItems } = require('../../../../dist/omega/libraries/payment/providers/test.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');

const ORDER_ID = '9119-9119-9119';

describe('Webhook failure closes out its payments-intent', () => {
  const state = {};
  const step = steps();

  test('seed-pending-intent', step(async () => {
    const { firestore } = await emulator();
    const now = powertools.timestamp(new Date(), { output: 'string' });

    state.orderId = ORDER_ID;
    state.resourceId = `_test-sub-no-uid-${Date.now()}`;
    state.eventId = `_test-evt-no-uid-${Date.now()}`;

    await firestore.set(`payments-intents/${ORDER_ID}`, {
      id: ORDER_ID,
      status: 'pending',
      provider: 'test',
      metadata: {
        created: {
          timestamp: now,
          timestampUNIX: powertools.timestamp(now, { output: 'unix' }),
        },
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
});
