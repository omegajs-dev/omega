/**
 * Test: a REFUSED event touches no doc the payload named, even when its own stamp fails
 *
 * The failure path reads the orderId out of the PAYLOAD and marks that intent failed, so
 * a refused forgery could reach a doc its caller named. For a refusal it skips that
 * write: the event doc is marked failed, and the retry sweep re-lands the stamp.
 *
 * The real trigger runs on the emulator (_webhook-harness.js). The ONE write carrying the
 * refusal fails, a fault laid over it since every admin SDK write is legal, and the
 * failure stamp after it is free to land.
 */
const { runTrigger, subscriptionPayload } = require('../../../lib/_webhook-harness.js');
const Stripe = require('../../../../dist/omega/libraries/payment/providers/stripe.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

// The subscriber the subscription actually belongs to, on Stripe's own record
const OWNER_UID = '_test-refused-intent-owner';
const OWNER_ORDER_ID = '5351-5351-5351';

// The uid the forged event claims, and the order it names — both the caller's choice
const FORGED_UID = '_test-refused-intent-forged';
const FORGED_ORDER_ID = '5350-5350-5350';

const RESOURCE_ID = 'sub_test_refused_intent';
const EVENT_ID = '_test-refused-intent-evt';

/** Run fn with the library's SDK replaced by one that answers with `subscription` */
async function withStripeAnswering(subscription, fn) {
  const realInit = Stripe.init;

  Stripe.init = () => ({ subscriptions: { retrieve: async () => subscription } });

  try {
    return await fn();
  } finally {
    Stripe.init = realInit;
  }
}

/**
 * The forged event (a real subscription id under someone else's uid, which the
 * uid check refuses), run with the refusal STAMP as the write that rejects
 */
function runRefusalWhoseStampFails() {
  const record = subscriptionPayload({ uid: OWNER_UID, orderId: OWNER_ORDER_ID, resourceId: RESOURCE_ID });

  return withStripeAnswering(record, () => runTrigger({
    uid: FORGED_UID,
    orderId: FORGED_ORDER_ID,
    resourceId: RESOURCE_ID,
    eventId: EVENT_ID,
    provider: 'stripe',
    payload: subscriptionPayload({ uid: FORGED_UID, orderId: FORGED_ORDER_ID, resourceId: RESOURCE_ID }),
    authUids: [OWNER_UID, FORGED_UID],
    // The stamp is the write that fails — the failure stamp that follows it lands
    // on the same doc and must still be able to
    failPath: (path, data) => path === `payments-webhooks/${EVENT_ID}` && !!data.refusal,
  }));
}

describe('A refused event whose refusal stamp fails to write still touches nothing else', () => {
  test('no intent doc is written for the order the payload named', async () => {
    const { store } = await runRefusalWhoseStampFails();

    assert.ok(!store.get(`payments-intents/${FORGED_ORDER_ID}`), 'the refused event must not reach a doc named by the caller, not even to fail it');
    assert.ok(!store.get(`payments-intents/${OWNER_ORDER_ID}`), 'nor the real owner\'s intent: a refusal acts on nobody');
  });

  test('nothing else is written either', async () => {
    const { store } = await runRefusalWhoseStampFails();

    assert.ok(!store.get(`users/${FORGED_UID}`), 'no subscription for the forged uid');
    assert.ok(!store.get(`users/${OWNER_UID}`), 'and none for the owner');
    assert.ok(!store.get(`payments-orders/${FORGED_ORDER_ID}`), 'no order behind it');
  });

  test('the event is left failed, so the sweep re-lands the stamp', async () => {
    const { store } = await runRefusalWhoseStampFails();
    const event = store.get(`payments-webhooks/${EVENT_ID}`);

    assert.strictEqual(event.status, 'failed', 'the decision was made but never recorded: the retry sweep is what re-lands it');
    assert.ok(!event.refusal, 'the stamp is exactly the write that did not land');
    assert.strictEqual(event.retryCount, 1, 'and the attempt is counted like any other failed pass');
  });

  test('a refusal whose stamp DOES land is unaffected', async () => {
    // The ordinary uid-mismatch refusal, with no write fault in the way: the skip
    // above must not have taken the stamp with it.
    const record = subscriptionPayload({ uid: OWNER_UID, orderId: OWNER_ORDER_ID, resourceId: RESOURCE_ID });

    const { store } = await withStripeAnswering(record, () => runTrigger({
      uid: FORGED_UID,
      orderId: FORGED_ORDER_ID,
      resourceId: RESOURCE_ID,
      eventId: EVENT_ID,
      provider: 'stripe',
      payload: subscriptionPayload({ uid: FORGED_UID, orderId: FORGED_ORDER_ID, resourceId: RESOURCE_ID }),
      authUids: [OWNER_UID, FORGED_UID],
    }));

    const event = store.get(`payments-webhooks/${EVENT_ID}`);

    assert.strictEqual(event.status, 'completed', 'a refusal that records itself is terminal and acknowledged');
    assert.strictEqual(event.refusal?.reason, 'uid-mismatch', 'and carries its reason');
    assert.ok(!store.get(`payments-intents/${FORGED_ORDER_ID}`), 'still nothing under the order the payload named');
  });
});
