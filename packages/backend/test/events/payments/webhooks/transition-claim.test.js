/**
 * Test: a transition is claimed per order, so concurrent webhooks dispatch it once
 *
 * Detection is a DIFF against the stored subscription, so two events of one checkout can
 * both detect `new-subscription`. The CLAIM, `payments-orders/{orderId}.transitions.<name>`,
 * is taken in a transaction and gates the handler, the analytics fire and the marketing
 * sync, per transition NAME, so the order's later transitions still fire.
 *
 * The real trigger runs over a project of the case's own on the emulator, and the racing
 * pair is held until both have read the subscriber, then the order the claim is taken on.
 * Each `… skipped (testing mode)` log line IS one effect that would have gone out, counted.
 */
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const onWrite = loadHandler(require.resolve('../../../../dist/omega/events/firestore/payments-webhooks/on-write.js'));
const { CLAIM_WINDOW_MS } = require('../../../../dist/omega/events/firestore/payments-webhooks/transitions/index.js');
const { CONFIG, subscriptionPayload, stamp } = require('../../../lib/_webhook-harness.js');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../../lib/_own-omega.js');
const { failWrites, meetAtReads } = require('../../../lib/_firestore-faults.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-claim-uid';
const ORDER_ID = '_test-claim-order';
const RESOURCE_ID = '_test-claim-sub';

const CREATED_EVENT = '_test-claim-subscription-created';
const INVOICE_EVENT = '_test-claim-invoice-succeeded';

const nowUNIX = () => Math.floor(Date.now() / 1000);

/** A brand-new subscriber, still on basic — what BOTH racing runs read */
function basicUser() {
  return {
    auth: { email: 'claim@example.com' },
    personal: { name: { first: 'Claim', last: 'Tester' } },
    subscription: { product: { id: 'basic', name: 'Basic' }, status: 'active' },
  };
}

/** An established paid subscriber, for the transition that comes AFTER the first one */
function paidUser() {
  return {
    auth: { email: 'claim@example.com' },
    personal: { name: { first: 'Claim', last: 'Tester' } },
    subscription: {
      product: { id: 'premium', name: 'Premium' },
      status: 'active',
      cancellation: { pending: false },
      payment: { provider: 'test', resourceId: RESOURCE_ID, frequency: 'monthly', unitAmount: 499, currency: 'USD' },
    },
  };
}

/**
 * A pending webhook doc for this order, as the webhook route writes one
 *
 * @param {string} eventId - The webhook doc id
 * @param {string} eventType - The provider's event name
 * @param {object} [overrides] - Overrides for the subscription resource it carries
 * @returns {object}
 */
function webhookDoc(eventId, eventType, overrides = {}) {
  const resource = { ...subscriptionPayload({ uid: UID, orderId: ORDER_ID, resourceId: RESOURCE_ID }), ...overrides };

  return {
    id: eventId,
    provider: 'test',
    status: 'pending',
    raw: { id: eventId, type: eventType, data: { object: resource } },
    owner: UID,
    event: { type: eventType, category: 'subscription', resourceType: 'subscription', resourceId: RESOURCE_ID, refundId: null },
    metadata: { created: { timestampUNIX: nowUNIX() } },
  };
}

/**
 * Run the real trigger over one or more webhook docs at once against ONE project, so they
 * contend for one claim. `runTrigger` cannot serve here: it opens a project per call.
 *
 * @param {object} options
 * @param {object[]} options.events - The pending webhook docs to process
 * @param {object} options.seed - Extra documents the run starts from
 * @param {function} [options.shouldFail] - The write that fails, to fail a run AFTER it claimed
 * @returns {Promise<{ store: Map, logs: string[], run: function, own: object }>} `run` re-enters the
 *   trigger on this same project, which is how a retry is played once the doc waits as pending again
 */
async function runTriggers({ events, seed = {}, shouldFail = null }) {
  const webhooks = Object.fromEntries(events.map((event) => [`payments-webhooks/${event.id}`, event]));
  const own = await ownFirestore({ docs: { ...webhooks, ...seed }, authUids: [UID] });

  if (shouldFail) failWrites(own.admin, shouldFail);
  // The order is read again by the claim, so the runs meet where one must lose it
  if (events.length > 1) meetAtReads(own.admin, events.length, [`users/${UID}`, `payments-orders/${ORDER_ID}`]);

  const { ctx, logs } = ownContext(ownOmega({ config: CONFIG, admin: own.admin }));

  // The doc the trigger is handed is a point-in-time snapshot, exactly as a real
  // trigger's `change` is: it stays `pending` even after the run flips the stored doc
  const run = (event) => onWrite({
    ctx,
    change: { before: { data: () => event }, after: { data: () => event } },
    context: { params: { eventId: event.id } },
  });

  await Promise.all(events.map(run));

  return { store: await own.all(), logs, run, own };
}

/** How many times the pipeline reached the dispatch point for this transition */
function dispatchCount(logs, transitionName) {
  return logs.filter((line) => line.includes(`Transition handler skipped (testing mode): subscription/${transitionName}`)).length;
}

/** How many runs reached a testing-mode seam — the effect that would have gone out for real */
function seamCount(logs, seam) {
  return logs.filter((line) => line.includes(`${seam} skipped (testing mode)`)).length;
}

describe('Payment transitions: one claim per order per transition name gates the dispatch', () => {
  test('two-concurrent-webhooks-for-one-order-dispatch-new-subscription-once', async () => {
    // The live sighting, reproduced: the subscription and the invoice event for
    // ONE checkout, in flight together, both reading a user doc that still says
    // basic. Detection is expected to fire twice: that is not the bug and is
    // not what this fixes. Exactly one of them may ACT on it.
    const { store, logs } = await runTriggers({
      events: [
        webhookDoc(CREATED_EVENT, 'customer.subscription.created'),
        webhookDoc(INVOICE_EVENT, 'invoice.payment_succeeded'),
      ],
      seed: { [`users/${UID}`]: basicUser() },
    });

    const detected = logs.filter((line) => line.includes('Transition detected: subscription/new-subscription'));
    assert.strictEqual(detected.length, 2, `both runs must detect the transition, otherwise they never raced, got: ${logs.join(' | ')}`);

    assert.strictEqual(dispatchCount(logs, 'new-subscription'), 1, `exactly one run may dispatch new-subscription, got: ${logs.join(' | ')}`);

    // The other two effects of the same transition, which the live sighting
    // duplicated alongside the email: one conversion (GA4 deduplicates neither a
    // custom `trial_start` nor a second event id) and one marketing sync.
    assert.strictEqual(seamCount(logs, 'Payment analytics'), 1, `exactly one run may fire payment analytics, got: ${logs.join(' | ')}`);
    assert.strictEqual(seamCount(logs, 'Marketing sync'), 1, `exactly one run may sync the marketing contact, got: ${logs.join(' | ')}`);
    assert.ok(logs.some((line) => line.includes('Payment analytics suppressed (claimed by')), `the loser says why it tracked nothing, got: ${logs.join(' | ')}`);
    assert.ok(logs.some((line) => line.includes('Marketing sync suppressed (claimed by')), `and why it synced nothing, got: ${logs.join(' | ')}`);

    const claim = store.get(`payments-orders/${ORDER_ID}`).transitions['new-subscription'];
    assert.ok([CREATED_EVENT, INVOICE_EVENT].includes(claim.eventId), 'the claim names the event that won it');
    assert.ok(claim.timestampUNIX > 0, 'the claim is stamped');

    const suppressed = logs.filter((line) => line.includes('Transition suppressed (claimed by'));
    assert.strictEqual(suppressed.length, 1, `the loser says so, once, got: ${logs.join(' | ')}`);
    assert.ok(suppressed[0].includes(`Transition suppressed (claimed by ${claim.eventId}): subscription/new-subscription on payments-orders/${ORDER_ID}`), `the suppression names the winner and the order, got: ${suppressed[0]}`);

    // Everything the claim does NOT change: both events are still acknowledged
    // (a provider must stop redelivering them), both still record what they saw,
    // and the subscriber is on the plan they paid for.
    assert.strictEqual(store.get(`payments-webhooks/${CREATED_EVENT}`).status, 'completed', 'the first event completes');
    assert.strictEqual(store.get(`payments-webhooks/${INVOICE_EVENT}`).status, 'completed', 'the second event completes too: suppression is not a failure');
    assert.strictEqual(store.get(`users/${UID}`).subscription.product.id, 'premium', 'the subscriber is on the plan they bought');
    assert.deepStrictEqual(store.get(`payments-orders/${ORDER_ID}`).requests, { cancellation: null, refund: null }, 'the order still gets its requests node: the claim writes the order doc first, so a bare existence test would have skipped it');
  });

  test('a-claim-already-on-the-order-suppresses-a-later-detection', async () => {
    // The claim is durable, not just a tiebreaker for one instant: a redelivery
    // that re-detects new-subscription (the user doc write never landed, so the
    // diff still reads basic → premium) finds the claim and stays quiet. Taken a
    // minute ago and still running, so it is well inside the claim window.
    const claimedUNIX = nowUNIX() - 60;

    const { store, logs } = await runTriggers({
      events: [webhookDoc(INVOICE_EVENT, 'invoice.payment_succeeded')],
      seed: {
        [`users/${UID}`]: basicUser(),
        [`payments-orders/${ORDER_ID}`]: {
          id: ORDER_ID,
          type: 'subscription',
          owner: UID,
          resourceId: RESOURCE_ID,
          transitions: { 'new-subscription': { eventId: CREATED_EVENT, status: 'claimed', ...stamp(claimedUNIX) } },
          metadata: { created: stamp(claimedUNIX), updated: stamp(claimedUNIX) },
        },
      },
    });

    assert.strictEqual(dispatchCount(logs, 'new-subscription'), 0, `nothing may dispatch against a claim, got: ${logs.join(' | ')}`);
    assert.strictEqual(seamCount(logs, 'Payment analytics'), 0, `nor track against one, got: ${logs.join(' | ')}`);
    assert.strictEqual(seamCount(logs, 'Marketing sync'), 0, `nor sync against one, got: ${logs.join(' | ')}`);
    assert.ok(logs.some((line) => line.includes(`Transition suppressed (claimed by ${CREATED_EVENT})`)), `the skip names the event holding the claim, got: ${logs.join(' | ')}`);
    assert.strictEqual(store.get(`payments-orders/${ORDER_ID}`).transitions['new-subscription'].eventId, CREATED_EVENT, 'the standing claim is left exactly as it was: a loser never overwrites the winner');
  });

  test('a-different-transition-on-the-same-order-still-fires', async () => {
    // The claim is per NAME, not per order. The same subscription's later life
    // (a cancellation here) has its own transition to send, and a spent
    // new-subscription claim must not swallow it.
    const claimedUNIX = nowUNIX() - 3600;

    const { store, logs } = await runTriggers({
      events: [webhookDoc('_test-claim-subscription-deleted', 'customer.subscription.deleted', { status: 'canceled' })],
      seed: {
        [`users/${UID}`]: paidUser(),
        [`payments-orders/${ORDER_ID}`]: {
          id: ORDER_ID,
          type: 'subscription',
          owner: UID,
          resourceId: RESOURCE_ID,
          requests: { cancellation: null, refund: null },
          transitions: { 'new-subscription': { eventId: CREATED_EVENT, ...stamp(claimedUNIX) } },
          metadata: { created: stamp(claimedUNIX), updated: stamp(claimedUNIX) },
        },
      },
    });

    assert.strictEqual(dispatchCount(logs, 'subscription-cancelled'), 1, `the cancellation dispatches on its own name, got: ${logs.join(' | ')}`);
    assert.strictEqual(seamCount(logs, 'Payment analytics'), 1, `and tracks, got: ${logs.join(' | ')}`);
    assert.strictEqual(seamCount(logs, 'Marketing sync'), 1, `and syncs: a spent claim gates only its own name, got: ${logs.join(' | ')}`);

    const claims = store.get(`payments-orders/${ORDER_ID}`).transitions;
    assert.strictEqual(claims['subscription-cancelled'].eventId, '_test-claim-subscription-deleted', 'the cancellation takes its own claim');
    assert.strictEqual(claims['new-subscription'].eventId, CREATED_EVENT, 'and the earlier claim stands beside it');
  });

  test('a-claim-older-than-the-window-is-a-spent-one-and-the-transition-repeats', async () => {
    // The order id is stable for the subscription's LIFE, so a repeatable
    // transition (a second dunning cycle, a re-cancellation, a second plan
    // change) re-detects a name the order carries. The claim speaks only for its
    // window, or the first would swallow every repeat; the race is seconds wide.
    const spentUNIX = nowUNIX() - (30 * 86400);

    const { store, logs } = await runTriggers({
      events: [webhookDoc('_test-claim-invoice-failed-2', 'invoice.payment_failed')],
      seed: {
        [`users/${UID}`]: paidUser(),
        [`payments-orders/${ORDER_ID}`]: {
          id: ORDER_ID,
          type: 'subscription',
          owner: UID,
          resourceId: RESOURCE_ID,
          requests: { cancellation: null, refund: null },
          // What the FIRST dunning cycle left behind a month ago, finished
          transitions: { 'payment-failed': { eventId: '_test-claim-invoice-failed-1', status: 'done', ...stamp(spentUNIX) } },
          metadata: { created: stamp(spentUNIX), updated: stamp(spentUNIX) },
        },
      },
    });

    assert.strictEqual(dispatchCount(logs, 'payment-failed'), 1, `the second dunning cycle dispatches, got: ${logs.join(' | ')}`);
    assert.strictEqual(seamCount(logs, 'Payment analytics'), 1, `and tracks, got: ${logs.join(' | ')}`);
    assert.strictEqual(seamCount(logs, 'Marketing sync'), 1, `and syncs, got: ${logs.join(' | ')}`);

    const claim = store.get(`payments-orders/${ORDER_ID}`).transitions['payment-failed'];
    assert.strictEqual(claim.eventId, '_test-claim-invoice-failed-2', 'the spent claim is retaken by the event that repeated the transition');
    assert.strictEqual(claim.status, 'done', 'and settles like any other');
    assert.ok(claim.timestampUNIX > spentUNIX, 'restamped, so it speaks for its own window and no longer for the first cycle');
    assert.ok(CLAIM_WINDOW_MS < 30 * 86400 * 1000, 'the fixture has to be older than the window it is testing');
  });

  test('a-run-that-failed-after-claiming-is-not-refused-by-its-own-claim', async () => {
    // A claim can outlive its run: the winner claims, its state write fails, and
    // the frequent cron re-runs THAT SAME event id. A claim with no outcome would
    // refuse that retry forever, so `failed` is the one reclaimable state, as it
    // is for the webhook doc itself and for a dispute alert.
    const faulty = { writes: true };

    const { store, logs, run, own } = await runTriggers({
      events: [webhookDoc(CREATED_EVENT, 'customer.subscription.created')],
      seed: { [`users/${UID}`]: basicUser() },
      // The batch: everything the run writes AFTER it claimed
      shouldFail: (path) => faulty.writes && path === `users/${UID}`,
    });

    assert.strictEqual(store.get(`payments-webhooks/${CREATED_EVENT}`).status, 'failed', 'the run failed after it claimed');
    assert.strictEqual(store.get(`users/${UID}`).subscription.product.id, 'basic', 'and wrote no subscription: that is what the retry is for');

    const claim = store.get(`payments-orders/${ORDER_ID}`).transitions['new-subscription'];
    assert.strictEqual(claim.status, 'failed', 'the claim records how the run ended, so a retry can tell abandoned from finished');
    assert.strictEqual(claim.eventId, CREATED_EVENT, 'and still names the event that took it');

    // The sweep flips the failed doc back to pending, and the trigger sees the
    // same event id a second time, with the fault cleared.
    faulty.writes = false;
    await own.admin.firestore().doc(`payments-webhooks/${CREATED_EVENT}`).update({ status: 'pending' });
    const mark = logs.length;
    await run(webhookDoc(CREATED_EVENT, 'customer.subscription.created'));
    const retryLogs = logs.slice(mark);

    assert.strictEqual(dispatchCount(retryLogs, 'new-subscription'), 1, `the retry reclaims and dispatches once, got: ${retryLogs.join(' | ')}`);
    assert.strictEqual(seamCount(retryLogs, 'Payment analytics'), 1, `and tracks once, got: ${retryLogs.join(' | ')}`);
    assert.strictEqual(seamCount(retryLogs, 'Marketing sync'), 1, `and syncs once, got: ${retryLogs.join(' | ')}`);

    const retried = await own.all();

    assert.strictEqual(retried.get(`users/${UID}`).subscription.product.id, 'premium', 'the subscriber ends up on the plan they paid for');
    assert.strictEqual(retried.get(`payments-webhooks/${CREATED_EVENT}`).status, 'completed', 'and the event completes');
    assert.strictEqual(retried.get(`payments-orders/${ORDER_ID}`).transitions['new-subscription'].status, 'done', 'the claim that finished says so: a third run finds it spent, not retakeable');
  });
});
