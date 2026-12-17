/**
 * Test: POST /payments/webhook
 * Tests the webhook endpoint validates requests and saves to Firestore
 *
 * The Stripe round trips ride the real HTTP surface, so a delivery is gated by
 * the shared `?key=` param alone — the one check every provider rides.
 */
const { TEST_ACCOUNTS } = require('../../../../dist/test/test-accounts.js');
const { subscriptionPayload } = require('../../../lib/_webhook-harness.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');

// The suite's own seeded persona, the subscriber every delivery here names
const UID = TEST_ACCOUNTS['webhook-endpoint'].uid;
const ORDER_ID = '7331-7331-7331';

describe('Payment webhook endpoint', () => {
  test('rejects-missing-provider', async () => {
    const { http } = await emulator();
    const response = await http.as('none').post('omega/payments/webhook', {});

    assertError(response, 400, 'Should reject missing provider');
  });

  test('rejects-invalid-key', async () => {
    const { http } = await emulator();
    const response = await http.as('none').post('omega/payments/webhook?provider=stripe&key=wrong-key', {});

    assertError(response, 401, 'Should reject invalid key');
  });

  test('rejects-unknown-provider', async () => {
    const { http } = await emulator();
    const response = await http.as('none').post(`omega/payments/webhook?provider=unknown&key=${process.env.OMEGA_WEBHOOK_KEY}`, {
      id: 'evt_test_unknown',
      type: 'test.event',
      data: { object: {} },
    });

    assertError(response, 400, 'Should reject unknown provider');
  });

  test('accepts-valid-stripe-webhook', async () => {
    const { http, firestore } = await emulator();
    const eventId = '_test-evt-valid-webhook';
    const payload = {
      id: eventId,
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_test_valid',
          metadata: { uid: UID },
          status: 'active',
        },
      },
    };

    const response = await http.as('none').post(
      `omega/payments/webhook?provider=stripe&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      payload,
    );

    assertSuccess(response, 'Should accept valid webhook');
    assert.strictEqual(response.data.received, true, 'Should confirm receipt');

    // Verify doc was saved to Firestore
    const doc = await firestore.get(`payments-webhooks/${eventId}`);
    assert.ok(doc, 'Webhook doc should exist in Firestore');
    assert.strictEqual(doc.provider, 'stripe', 'Provider should be stripe');
    assert.ok(doc.status === 'pending' || doc.status === 'processing' || doc.status === 'completed' || doc.status === 'failed', 'Status should be pending, processing, completed, or failed');
  });

  test('deduplicates-webhook-events', async () => {
    const { http, firestore } = await emulator();
    const eventId = '_test-evt-duplicate';

    // The test provider and a product the catalog resolves, so the first delivery
    // completes: a failed one may be claimed again, and the second would not be a duplicate
    const send = () => http.as('none').post(`omega/payments/webhook?provider=test&key=${process.env.OMEGA_WEBHOOK_KEY}`, {
      id: eventId,
      type: 'customer.subscription.updated',
      data: { object: subscriptionPayload({ uid: UID, orderId: ORDER_ID, resourceId: 'sub_test_dup' }) },
    });

    await send();
    const response = await send();

    assertSuccess(response, 'Duplicate should still return 200');
    assert.strictEqual(response.data.duplicate, true, 'Should indicate duplicate');
  });
});
