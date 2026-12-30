/**
 * Test: a payment that comes in for an account that is turned off is stored as always and
 * reported once: which service, which plan, which order and which account, and nothing of the
 * person. Nothing is cancelled and nothing is given back.
 *
 * The real trigger runs over a project of the case's own on the emulator (_webhook-harness.js).
 * Stripe and Sentry are clouds: the case answers for the first and records what the second gets.
 */
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const onWrite = loadHandler(require.resolve('../../../../dist/omega/events/firestore/payments-webhooks/on-write.js'));
const {
  CONFIG, runTrigger, subscriptionPayload, paidSubscription, stamp, stripeAccount, withStripe,
} = require('../../../lib/_webhook-harness.js');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../../lib/_own-omega.js');
const { meetAtReads } = require('../../../lib/_firestore-faults.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-turned-off-uid';
const EMAIL = 'ada@omegajs-test.dev';
const ORDER_ID = '4848-4848-4848';
const RESOURCE_ID = 'sub_test_turned_off';
const EVENT_ID = 'evt_test_turned_off';

const DAY = 86400;
const NOW = stamp().timestampUNIX;

const BASIC = { product: { id: 'basic', name: 'Basic' }, status: 'active' };
const RUNNING = paidSubscription({ resourceId: RESOURCE_ID, orderId: ORDER_ID });

/** What the report says of a plan that this service runs. */
const chargedBy = (service) => `An account that is turned off is charged (uid=${UID}): ${service} runs the plan ${RESOURCE_ID} for it, order ${ORDER_ID}. End it with "Cancel plan" on the users page.`;

/** Ada's record, turned off unless the case says otherwise. */
const personOf = ({ subscription = BASIC, disabled = true } = {}) => ({
  [`users/${UID}`]: {
    owner: UID,
    auth: { uid: UID, email: EMAIL, ...(disabled && { disabled }) },
    personal: { name: { first: 'Ada', last: 'Lovelace' } },
    subscription,
  },
});

/** The plan as the payment service holds it, running unless `state` says otherwise. */
const planOf = (state = {}) => ({ ...subscriptionPayload({ uid: UID, orderId: ORDER_ID, resourceId: RESOURCE_ID }), ...state });

/** The error lines of a run's log. */
const errorsOf = ({ calls }) => calls.filter(({ level }) => level === 'error').map(({ line }) => line);

/** What Sentry was sent, each by its words. */
const reportsOf = ({ captures }) => captures.map(({ message }) => message);

/**
 * One event about Ada's plan at Stripe, run to its end.
 * @param {object} options - `state`, how Stripe holds the plan, `person`, her record, and runTrigger's own
 * @returns {Promise<object>} runTrigger's answer, `asked`, each call Stripe got, and `errors`, the error lines of the log
 */
async function eventAtStripe({ state, person = personOf(), eventType = 'customer.subscription.created', ...options } = {}) {
  const plan = planOf(state);
  const stripe = stripeAccount({ subscriptions: [plan] });
  const run = await withStripe(stripe, () => runTrigger({
    uid: UID, orderId: ORDER_ID, resourceId: RESOURCE_ID, eventId: EVENT_ID, eventType, provider: 'stripe', payload: plan, seed: person, ...options,
  }));

  return { ...run, asked: stripe.calls.map(({ method }) => method), errors: errorsOf(run) };
}

describe('A payment for an account that is turned off', () => {
  for (const [what, state] of [
    ['a plan', {}],
    ['a plan with a trial', { status: 'trialing', trial_start: NOW, trial_end: NOW + (7 * DAY) }],
  ]) {
    test(`${what} is stored as always and reported once, with the numbers and nothing of the person`, async () => {
      const run = await eventAtStripe({ state });
      const { store, asked, errors } = run;

      assert.deepStrictEqual(reportsOf(run), [chargedBy('Stripe')]);
      assert.strictEqual(errors.length, 1, errors.join('\n'));
      assert.ok(errors[0].includes(chargedBy('Stripe')), errors[0]);
      assert.deepStrictEqual([EMAIL, 'Lovelace'].filter((word) => errors[0].includes(word)), []);

      const { subscription } = store.get(`users/${UID}`);
      assert.deepStrictEqual([subscription.product.id, subscription.status, subscription.payment.resourceId], ['premium', 'active', RESOURCE_ID]);
      assert.deepStrictEqual([store.get(`payments-orders/${ORDER_ID}`).owner, store.get(`payments-intents/${ORDER_ID}`).status], [UID, 'completed']);
      assert.deepStrictEqual(['subscriptions.cancel', 'subscriptions.update', 'refunds.create'].filter((call) => asked.includes(call)), []);
    });
  }

  test('the two events of one purchase make one report, and the first of them delivered again makes no other', async (t) => {
    // One second for all of it, or the order's own newer stamp would end the last delivery as stale
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const events = ['customer.subscription.created', 'invoice.payment_succeeded'].map((type) => ({
      id: `${EVENT_ID}-${type}`,
      provider: 'test',
      status: 'pending',
      raw: { id: `${EVENT_ID}-${type}`, type, data: { object: planOf() } },
      owner: UID,
      event: { type, category: 'subscription', resourceType: 'subscription', resourceId: RESOURCE_ID, refundId: null, chargeId: null },
      metadata: { created: stamp() },
    }));
    const own = await ownFirestore({
      docs: { ...personOf(), ...Object.fromEntries(events.map((event) => [`payments-webhooks/${event.id}`, event])) },
      authUids: [UID],
    });
    const omega = ownOmega({ config: CONFIG, admin: own.admin });
    const reported = [];
    omega.sentry = { captureException: ({ message }) => reported.push(message) };
    const { ctx } = ownContext(omega);
    const deliver = (event, before) => onWrite({ ctx, change: { before: { data: () => before }, after: { data: () => event } }, context: { params: { eventId: event.id } } });
    const [first] = events;

    // Held until both have read the free plan, so both see a new one and one loses the claim
    meetAtReads(own.admin, events.length, [`users/${UID}`, `payments-orders/${ORDER_ID}`]);
    await Promise.all(events.map((event) => deliver(event)));
    assert.deepStrictEqual(reported, [chargedBy('Test')]);

    await own.admin.firestore().doc(`payments-webhooks/${first.id}`).update({ status: 'pending' });
    await deliver(first, { ...first, status: 'completed' });

    assert.strictEqual((await own.read(`payments-webhooks/${first.id}`)).status, 'completed', 'it ran once more');
    assert.deepStrictEqual(reported, [chargedBy('Test')]);
  });

  test('a first payment that fails, and that the service tries again, is reported', async () => {
    const run = await eventAtStripe({ state: { status: 'past_due' } });

    assert.strictEqual(run.store.get(`users/${UID}`).subscription.status, 'suspended');
    assert.deepStrictEqual(reportsOf(run), [chargedBy('Stripe')]);
  });

  for (const [transition, eventType, state] of [
    ['cancellation-requested', 'customer.subscription.updated', { cancel_at_period_end: true, cancel_at: NOW + DAY }],
    ['subscription-cancelled', 'customer.subscription.deleted', { status: 'canceled', canceled_at: NOW }],
  ]) {
    test(`the end of a plan is not (${transition})`, async () => {
      const run = await eventAtStripe({ state, eventType, person: personOf({ subscription: RUNNING }) });

      assert.strictEqual(run.store.get(`payments-webhooks/${EVENT_ID}`).transition, transition);
      assert.deepStrictEqual(reportsOf(run), []);
    });
  }

  test('a thing bought once is reported by its order and the service', async () => {
    const session = { id: 'cs_test_turned_off', object: 'checkout.session', status: 'complete', payment_status: 'paid', metadata: { uid: UID, orderId: ORDER_ID, productId: 'credits-100' } };
    const products = [...CONFIG.payment.products, { id: 'credits-100', name: '100 Credits', type: 'one-time', unitAmount: { once: 1000 } }];

    const run = await withStripe({ checkout: { sessions: { retrieve: async () => session } } }, () => runTrigger({
      uid: UID,
      orderId: ORDER_ID,
      resourceId: session.id,
      eventId: EVENT_ID,
      eventType: 'checkout.session.completed',
      category: 'one-time',
      resourceType: 'session',
      provider: 'stripe',
      payload: session,
      seed: personOf(),
      config: { payment: { ...CONFIG.payment, products } },
    }));

    assert.deepStrictEqual(reportsOf(run), [`An account that is turned off has paid (uid=${UID}): Stripe, order ${ORDER_ID}. Give the money back at Stripe itself, or turn the account on again.`]);
    assert.strictEqual(run.store.get(`payments-orders/${ORDER_ID}`).type, 'one-time');
  });

  test('a person whose account is on gets the plan, and nothing is reported', async () => {
    const run = await eventAtStripe({ person: personOf({ disabled: false }) });

    assert.strictEqual(run.store.get(`users/${UID}`).subscription.product.id, 'premium');
    assert.deepStrictEqual([reportsOf(run), run.errors], [[], []]);
  });

  test('at a brand with no Sentry the error is in the log, and the event is completed', async () => {
    const { errors, captures, store } = await eventAtStripe({ reporting: false });

    assert.deepStrictEqual(captures, []);
    assert.deepStrictEqual(errors.map((line) => line.includes(chargedBy('Stripe'))), [true], errors.join('\n'));
    assert.strictEqual(store.get(`payments-webhooks/${EVENT_ID}`).status, 'completed');
  });
});
