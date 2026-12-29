/**
 * Test: the function of a payment ends only once the order's mail is out, the ad platforms
 * and the mailing lists have answered, and none of them can undo the payment. A function's
 * machine may stop the moment it ends, so what it did not wait for may never happen.
 *
 * The real trigger runs over a Firestore of the case's own on the emulator, out of the
 * testing mode, which sends nothing. The mail, the platforms and the lists are clouds, so
 * the one call to each is answered here.
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const onWrite = loadHandler(require.resolve('../../../dist/omega/events/firestore/payments-webhooks/on-write.js'));
const analytics = require('../../../dist/omega/events/firestore/payments-webhooks/analytics.js');
const { CONFIG, subscriptionPayload, stamp } = require('../../lib/_webhook-harness.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { failWrites } = require('../../lib/_firestore-faults.js');
const assert = require('node:assert/strict');
const { describe, test, applyEnv, happensWithin, SPAWN_TIMEOUT } = require('@omega.js/backend/test');

// A platform with no token is skipped, and proves nothing
applyEnv({ META_ACCESS_TOKEN: '_test-meta-token' });

const UID = '_test-ends-after-sends-uid';
const ORDER_ID = '_test-ends-after-sends-order';
const RESOURCE_ID = '_test-ends-after-sends-sub';
const EVENT_ID = '_test-ends-after-sends-evt';
const EVENT_TYPE = 'customer.subscription.created';

const EVENT = {
  id: EVENT_ID,
  provider: 'test',
  status: 'pending',
  raw: { id: EVENT_ID, type: EVENT_TYPE, data: { object: subscriptionPayload({ uid: UID, orderId: ORDER_ID, resourceId: RESOURCE_ID }) } },
  owner: UID,
  event: { type: EVENT_TYPE, category: 'subscription', resourceType: 'subscription', resourceId: RESOURCE_ID, refundId: null, chargeId: null },
  metadata: { created: stamp() },
};
const BUYER = { auth: { uid: UID, email: 'buyer@example.com' }, personal: { name: { first: 'Ada', last: 'Lovelace' } }, subscription: { product: { id: 'basic', name: 'Basic' }, status: 'active' } };

/**
 * A person's first subscription, its event still to be run.
 * @param {object} answers - `send` answers the order's mail, and `sync` the mailing lists;
 *   `losesTheWrite` lets the one batch of the plan, the order and the intent fail
 * @returns {Promise<object>} `run()`, every line it writes in `calls`, `state()`: how the event, the
 *   person's plan and the transition's claim stand, and `steps`: that a run which loses the write says
 *   that it failed, as it says so, beside what the case adds
 */
async function firstPayment({ send, sync = async () => ({}), losesTheWrite = false }) {
  const own = await ownFirestore({ docs: { [`payments-webhooks/${EVENT_ID}`]: EVENT, [`users/${UID}`]: BUYER }, authUids: [UID] });
  // A development boot that finds a GCLOUD_PROJECT points the process's own console elsewhere
  const { ctx, calls } = ownContext(ownOmega({ config: CONFIG, admin: own.admin, env: { OMEGA_ENVIRONMENT: 'development', GCLOUD_PROJECT: undefined } }));
  Object.assign(ctx.email, { send, sync });
  const steps = [];
  if (losesTheWrite) {
    failWrites(own.admin, (docPath, data) => {
      if (docPath === `payments-webhooks/${EVENT_ID}` && data.status === 'failed') steps.push('says so');
      return docPath === `users/${UID}`;
    });
  }

  return {
    calls,
    steps,
    state: async () => ({
      event: (await own.read(`payments-webhooks/${EVENT_ID}`)).status,
      plan: (await own.read(`users/${UID}`)).subscription.product.id,
      claim: (await own.read(`payments-orders/${ORDER_ID}`))?.transitions['new-subscription'].status,
    }),
    run: () => onWrite({ ctx, change: { before: { data: () => undefined }, after: { data: () => EVENT } }, context: { params: { eventId: EVENT_ID } } }),
  };
}

describe('the function of a payment', () => {
  test('ends after a slow order mail and slow mailing lists, the payment written before either', async (t) => {
    const mail = Promise.withResolvers();
    const lists = Promise.withResolvers();
    const { state, run } = await firstPayment({ send: () => mail.promise, sync: () => lists.promise });
    let ended = false;

    const running = run().then(() => { ended = true; });
    await t.waitFor(async () => assert.deepStrictEqual(await state(), { event: 'completed', plan: 'premium', claim: 'claimed' }), { timeout: SPAWN_TIMEOUT });
    const beforeTheMail = await happensWithin(t, () => assert.ok(ended), { timeout: 250, interval: 1 });
    mail.resolve({ status: 'sent' });
    const beforeTheLists = await happensWithin(t, () => assert.ok(ended), { timeout: 250, interval: 1 });
    lists.resolve({});
    await running;

    assert.deepStrictEqual({ beforeTheMail, beforeTheLists }, { beforeTheMail: false, beforeTheLists: false });
    assert.deepStrictEqual(await state(), { event: 'completed', plan: 'premium', claim: 'done' });
  });

  test('keeps the payment when the order mail fails, and the log says whose and why', async () => {
    const { calls, state, run } = await firstPayment({ send: async () => { throw new Error('the mail service is down'); } });

    await run();

    assert.deepStrictEqual(await state(), { event: 'completed', plan: 'premium', claim: 'done' });
    const errors = calls.filter(({ level }) => level === 'error').map(({ line }) => line);
    assert.ok(errors.some((line) => line.includes(UID) && line.includes('the mail service is down')), errors.join('\n'));
  });
});

describe('the function of a payment that fails', () => {
  test('says so only once its slow order mail is out, so a retry finds the claim given back', async (t) => {
    const mail = Promise.withResolvers();
    const { calls, steps, state, run } = await firstPayment({ send: () => mail.promise, losesTheWrite: true });

    const running = run();
    // Right after this line it says so, unless it waits for the mail
    await t.waitFor(() => assert.ok(calls.some(({ line }) => line.startsWith(`Webhook ${EVENT_ID} failed`))), { timeout: SPAWN_TIMEOUT });
    steps.push('the mail is out');
    mail.resolve({ status: 'sent' });
    await running;

    assert.deepStrictEqual(steps, ['the mail is out', 'says so']);
    assert.deepStrictEqual(await state(), { event: 'failed', plan: 'basic', claim: 'failed' });
  });
});

describe('the report of a payment', () => {
  test('ends only once the ad platform has answered', async (t) => {
    // Production alone reaches a platform. One is configured, and its wire is `fetch`
    const omega = ownOmega({ config: { analytics: { providers: { meta: { id: '_TEST_META_PIXEL' } } } }, env: { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined } });
    const { ctx } = ownContext(omega);
    ctx.analytics.forUser = () => ({ event: () => ({ sending: Promise.resolve() }) });
    const answered = Promise.withResolvers();
    const asked = t.mock.method(globalThis, 'fetch', async () => {
      await answered.promise;
      return Response.json({});
    });
    const unified = { product: { id: 'premium', name: 'Premium' }, status: 'active', trial: { claimed: false }, payment: { frequency: 'monthly', unitAmount: 499, currency: 'USD', resourceId: RESOURCE_ID } };
    let ended = false;

    const running = analytics.trackPayment({
      category: 'subscription', transitionName: 'new-subscription', eventType: EVENT_TYPE, unified, order: { id: ORDER_ID }, userDoc: BUYER, before: BUYER.subscription, uid: UID, provider: 'stripe', ctx,
    }).then(() => { ended = true; });
    await t.waitFor(() => assert.strictEqual(asked.mock.callCount(), 1), { timeout: SPAWN_TIMEOUT });
    const endedEarly = await happensWithin(t, () => assert.ok(ended), { timeout: 250, interval: 1 });
    answered.resolve();
    await running;

    assert.strictEqual(endedEarly, false);
  });
});
