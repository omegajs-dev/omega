/**
 * Test: the webhook and dispute-alert doors deduplicate ATOMICALLY: each claims
 * its doc in a transaction, so of two deliveries in flight exactly one wins.
 * Two handlers started together in one process are a real same-instant pair
 * (an HTTP pair would race the network), hence the direct-handler harness.
 *
 * The pair runs on the WEBHOOK door only: the dispute trigger fails every
 * synthetic alert, and a `failed` doc is RECLAIMABLE by contract, so a losing
 * dispute claim legitimately retries. The dispute door shares the webhook's
 * transaction; its reclaim contract is pinned below and its duplicate contract
 * in dispute-alert.test.js.
 */
const { callHandler } = require('../../../lib/_route-harness.js');
const TestLib = require('../../../../dist/omega/libraries/payment/providers/test.js');
const { TEST_ACCOUNTS } = require('../../../../dist/test/test-accounts.js');

const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const webhookHandler = loadHandler(require.resolve('../../../../dist/omega/routes/payments/webhook/post.js'));
const disputeHandler = loadHandler(require.resolve('../../../../dist/omega/routes/payments/dispute-alert/post.js'));
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');

const VALID_KEY = () => process.env.OMEGA_WEBHOOK_KEY;

// The basic account's own plan, so a delivery that wins leaves the shared account as it was
function basicSubscription() {
  const nowUNIX = Math.floor(Date.now() / 1000);

  return {
    id: 'sub_test_dedup_race',
    object: 'subscription',
    status: 'active',
    metadata: { uid: TEST_ACCOUNTS.basic.uid },
    cancel_at_period_end: false,
    start_date: nowUNIX,
    items: TestLib.subscriptionItems({ product: '_test_basic', interval: 'month', periodStart: nowUNIX, periodEnd: nowUNIX + 86400 }),
  };
}

// The `test` provider fabricates Stripe-shaped events locally and signs nothing,
// so a webhook delivery here never needs a secret or the network.
function deliverWebhook(omega, eventId) {
  return callHandler({
    omega,
    handler: webhookHandler,
    functionName: 'payments-webhook',
    req: {
      query: { provider: 'test', key: VALID_KEY() },
      body: {
        id: eventId,
        type: 'customer.subscription.updated',
        data: { object: basicSubscription() },
      },
    },
  });
}

function deliverDisputeAlert(omega, alertId) {
  return callHandler({
    omega,
    handler: disputeHandler,
    functionName: 'payments-dispute-alert',
    req: {
      query: { key: VALID_KEY() },
      body: {
        id: alertId,
        card: '4242',
        amount: 19.99,
        transactionDate: '2026-03-07',
      },
    },
  });
}

// Exactly one of the two deliveries may be the one that processed.
function assertExactlyOneProcessed(sent, label) {
  sent.forEach((response, index) => {
    assert.strictEqual(response.code, 200, `${label} delivery ${index + 1} should answer 200, got ${response.code}: ${JSON.stringify(response.body)}`);
  });

  const processed = sent.filter((response) => !response.body?.duplicate);
  const duplicates = sent.filter((response) => response.body?.duplicate === true);

  assert.strictEqual(processed.length, 1, `${label}: exactly one delivery may process, got ${processed.length}`);
  assert.strictEqual(duplicates.length, 1, `${label}: the other delivery must be told it is a duplicate, got ${duplicates.length}`);
}

describe('Payment webhook + dispute alert: same-instant deliveries deduplicate', () => {
  test('two-same-instant-webhook-deliveries-process-once', async () => {
    const { omega } = await emulator();
    const eventId = '_test-evt-dedup-race';

    const sent = await Promise.all([
      deliverWebhook(omega, eventId),
      deliverWebhook(omega, eventId),
    ]);

    assertExactlyOneProcessed(sent, 'webhook');
  });

  test('a-failed-webhook-is-still-reclaimable', async () => {
    const { firestore, omega } = await emulator();
    const eventId = '_test-evt-dedup-race-retry';

    // The retry path the atomic claim must preserve: a previously FAILED
    // delivery is the one existing state a new delivery may take over.
    await firestore.set(`payments-webhooks/${eventId}`, { id: eventId, status: 'failed', error: 'Previous error' });

    const sent = await deliverWebhook(omega, eventId);

    assert.strictEqual(sent.code, 200, `A retry should answer 200, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.ok(!sent.body?.duplicate, 'A failed webhook must not be reported as a duplicate');
  });

  // The reclaim's other half: the claim is a full `set`, not a merge, so taking
  // over a failed doc wipes the retry ledger (`retryCount`, `deadLetter`, the
  // previous error). A provider REDELIVERY is fresh evidence: it starts a new
  // bounded ladder, and a dead-lettered doc becomes processable again.
  test('a-reclaimed-webhook-starts-a-fresh-retry-ladder', async (t) => {
    const { firestore, omega } = await emulator();
    const eventId = '_test-evt-dedup-race-deadlettered';

    // A doc the sweep gave up on: the ceiling burned, stamped once, terminal.
    await firestore.set(`payments-webhooks/${eventId}`, {
      id: eventId,
      status: 'failed',
      error: 'Previous error',
      retryCount: 5,
      deadLetter: true,
    });

    const sent = await deliverWebhook(omega, eventId);

    assert.strictEqual(sent.code, 200, `A redelivery should answer 200, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.ok(!sent.body?.duplicate, 'A dead-lettered webhook must still be reclaimable: redelivery is the escape hatch');

    // The trigger takes it from here; either terminal state proves the claim
    // landed and the pipeline ran it again.
    const settled = await t.waitFor(async () => {
      const doc = await firestore.get(`payments-webhooks/${eventId}`);
      assert.ok(['completed', 'failed'].includes(doc?.status), `the reclaimed webhook settles, got ${doc?.status}`);
      return doc;
    }, { timeout: 20000, interval: 250 });

    assert.ok(!settled.deadLetter, 'The reclaim clears the dead-letter stamp: the doc is live again');
    assert.ok((settled.retryCount || 0) < 5, `The reclaim restarts the ladder rather than resuming a burned one, got retryCount=${settled.retryCount}`);
    assert.notStrictEqual(settled.error, 'Previous error', 'The reclaim replaces the record wholesale: the previous failure does not survive it');
  });

  test('a-failed-dispute-alert-is-still-reclaimable', async () => {
    const { firestore, omega } = await emulator();
    const alertId = '_test-dispute-dedup-race-retry';

    await firestore.set(`payments-disputes/${alertId}`, { id: alertId, status: 'failed', error: 'Previous error' });

    const sent = await deliverDisputeAlert(omega, alertId);

    assert.strictEqual(sent.code, 200, `A retry should answer 200, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.ok(!sent.body?.duplicate, 'A failed dispute alert must not be reported as a duplicate');
  });
});
