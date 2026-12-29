/**
 * Test: a webhook for a uid with no auth user never creates a user doc
 *
 * A local checkout with test-mode keys sends its webhooks to the DEPLOYED backend, which
 * would mint an orphan users/{uid} for a uid only the emulator knows. The pipeline
 * refuses to CREATE that doc and stamps the refusal on the event's own doc.
 *
 * The real trigger runs on the emulator (_webhook-harness.js), over a project of the run's
 * own whose Auth holds exactly the uids the case names.
 */
const { runTrigger } = require('../../../../lib/_webhook-harness.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-journey-flows-upgrade';
const ORDER_ID = '2403-2403-2403';
const RESOURCE_ID = '_test-orphan-subscription';
const EVENT_ID = '_test-orphan-uid-evt';

/** The subscription event this suite is about, with only the starting state left to choose */
function runSubscriptionCreated({ authUids, seed = {}, reporting = true }) {
  return runTrigger({
    uid: UID,
    orderId: ORDER_ID,
    resourceId: RESOURCE_ID,
    eventId: EVENT_ID,
    eventType: 'customer.subscription.created',
    authUids: authUids,
    seed: seed,
    reporting: reporting,
  });
}

/** A purchase given back after its account was deleted: the order stays, and its owner is null */
function runLateRefund() {
  const order = {
    id: ORDER_ID,
    type: 'one-time',
    owner: null,
    provider: 'test',
    resourceId: '_test-checkout',
    unified: { product: { id: 'premium', name: 'Premium' }, status: 'completed', payment: { provider: 'test', orderId: ORDER_ID, resourceId: '_test-checkout', unitAmount: 999, currency: 'USD' } },
  };

  return runTrigger({
    uid: UID,
    orderId: ORDER_ID,
    resourceId: '_test-refunded-charge',
    eventId: EVENT_ID,
    eventType: 'charge.refunded',
    resourceType: 'charge',
    category: 'one-time',
    payload: { id: '_test-refunded-charge', object: 'charge', amount_refunded: 999, currency: 'usd', metadata: { uid: UID, orderId: ORDER_ID } },
    authUids: [],
    seed: { [`payments-orders/${ORDER_ID}`]: order },
  });
}

/** The user doc of a subscriber who already exists: what an UPDATE lands on */
function existingUser() {
  return {
    auth: { uid: UID, email: `${UID}@example.com` },
    roles: {},
    subscription: { product: { id: 'basic', name: 'Basic' }, status: 'cancelled' },
  };
}

describe('A payment webhook never creates a user doc for a uid with no auth user', () => {
  test('a uid with no auth user gets NO user doc, and no order or intent behind it', async () => {
    const { store } = await runSubscriptionCreated({ authUids: [] });

    assert.ok(!store.get(`users/${UID}`), 'a payment event must never mint a user doc');
    assert.ok(!store.get(`payments-orders/${ORDER_ID}`), 'the event was refused, so nothing else is written either');
    assert.ok(!store.get(`payments-intents/${ORDER_ID}`), 'no intent is closed out for a refused event');
  });

  test('the refusal is stamped on the event doc and the event is not retryable', async () => {
    const { store } = await runSubscriptionCreated({ authUids: [] });
    const event = store.get(`payments-webhooks/${EVENT_ID}`);

    assert.strictEqual(event.refusal?.reason, 'user-without-auth', 'the stamp names what is wrong');
    assert.strictEqual(event.status, 'completed', 'the event reached a decision: the provider must not redeliver it forever');
    assert.strictEqual(event.transition, null, 'nothing happened to a subscription, so the trail must not say it did');
    assert.strictEqual(event.owner, UID, 'the uid it resolved to stays on the record');
  });

  test('the refusal is loud and names the uid and the event', async () => {
    const { logs } = await runSubscriptionCreated({ authUids: [] });
    const output = logs.join('\n');

    assert.match(output, /USER WITHOUT AUTH/, 'the refusal is loud');
    assert.match(output, new RegExp(`uid=${UID}`), 'the warning names the uid');
    assert.match(output, new RegExp(`event=${EVENT_ID}`), 'the warning names the event');
  });

  test('the refusal reports a warning carrying the uid, the event and the reason', async () => {
    const { captures } = await runSubscriptionCreated({ authUids: [] });

    assert.strictEqual(captures.length, 1, 'the refusal reports exactly once');

    const capture = captures[0];

    assert.strictEqual(capture.level, 'warning', 'a refusal is a warning, not a server fault');
    assert.match(capture.message, /user without auth/i, 'the message says what happened');
    assert.strictEqual(capture.extra.uid, UID, 'the uid is the join key back to the account');
    assert.strictEqual(capture.extra.eventId, EVENT_ID, 'the event is nameable in the provider dashboard');
    assert.strictEqual(capture.extra.reason, 'user-without-auth', 'the refusal reason matches the stamp on the doc');
    assert.strictEqual(capture.user?.id, UID, 'the uid rides as the user id');
    assert.ok(!JSON.stringify(capture).includes('@'), 'no email is ever assembled into the report');
  });

  test('with no DSN configured the refusal still lands, reporting nothing', async () => {
    // `omega.sentry` is null whenever no DSN is set, so the capture must be a
    // clean no-op, never a second failure on top of the refusal
    const { store, captures } = await runSubscriptionCreated({ authUids: [], reporting: false });

    assert.strictEqual(captures.length, 0, 'nothing is reported when reporting is off');
    assert.strictEqual(store.get(`payments-webhooks/${EVENT_ID}`)?.refusal?.reason, 'user-without-auth', 'the stamp still lands');
    assert.ok(!store.get(`users/${UID}`), 'and the guard still refuses the write');
  });

  test('an EXISTING user doc updates even with no auth user behind it', async () => {
    // The guard is about CREATION only. A customer whose auth record was
    // deleted still has a live subscription to keep in step, and refusing here
    // would strand it, so an existing doc is never even looked up in Auth.
    const { store, captures } = await runSubscriptionCreated({ authUids: [], seed: { [`users/${UID}`]: existingUser() } });

    assert.strictEqual(captures.length, 0, 'an ordinary update reports nothing: only the refusal does');
    assert.strictEqual(store.get(`users/${UID}`)?.subscription?.status, 'active', 'the subscription updates exactly as before');
    assert.strictEqual(store.get(`users/${UID}`)?.auth?.email, `${UID}@example.com`, 'the rest of the doc is untouched');
    assert.ok(!store.get(`payments-webhooks/${EVENT_ID}`)?.refusal, 'an update is refused nothing');
    assert.strictEqual(store.get(`payments-orders/${ORDER_ID}`)?.owner, UID, 'the order is written as before');
  });

  test('an event of an account that is deleted, whose order stays without it, is refused with no alarm and leaves no trace of the person', async () => {
    const { store, captures } = await runLateRefund();
    const { raw, ...event } = store.get(`payments-webhooks/${EVENT_ID}`);

    assert.deepStrictEqual([event.refusal?.reason, event.status, event.owner], ['account-deleted', 'completed', null]);
    assert.strictEqual(raw, undefined, 'the payment service\'s answer names the person');
    assert.strictEqual(JSON.stringify(event).includes(UID), false, 'and so does the id');
    assert.deepStrictEqual(captures, []);
    assert.strictEqual(store.get(`payments-orders/${ORDER_ID}`).owner, null);
    assert.ok(!store.get(`users/${UID}`), 'nor is a user doc made');
  });

  test('a uid WITH an auth user still gets its subscription written', async () => {
    const { store } = await runSubscriptionCreated({ authUids: [UID] });

    assert.ok(!store.get(`payments-webhooks/${EVENT_ID}`)?.refusal, 'a real customer is refused nothing');
    assert.strictEqual(store.get(`users/${UID}`)?.subscription?.status, 'active', 'the subscription lands on the user doc as before');
    assert.strictEqual(store.get(`payments-orders/${ORDER_ID}`)?.owner, UID, 'the order is written as before');
  });
});
