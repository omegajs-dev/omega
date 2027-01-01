/**
 * Test: the one list that says whether an account may end. A plan that a payment service
 * still charges holds it, a purchase that omega could not book too, and so does a checkout that
 * can still be paid. The service itself is asked, never omega's record alone, and what holds is
 * said in a sentence and a code.
 *
 * The list runs over a project of the case's own on the emulator. The test service answers from
 * the orders there. Stripe and PayPal are clouds, so their calls are answered by the case.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { whatStandsInTheWay, runningPlan } = require('../../dist/omega/libraries/person/may-end.js');
const {
  CONFIG, paidSubscription, subscriberDocs, subscriptionPayload, stamp,
  stripeAccount, withStripe, withPayPalRequest, requestReturning,
} = require('../lib/_webhook-harness.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');

const HOUR = 3600;
const DAY = 24 * HOUR;
const NOW = stamp().timestampUNIX;

const IN_A_WEEK = stamp(NOW + (7 * DAY));

/** The plan Ada bought with this order, running unless `state` says otherwise. */
const planOf = (state = {}, { resourceId = 'sub_1', orderId = 'order-1', provider = 'test' } = {}) => ({
  ...paidSubscription({ resourceId, orderId, provider }),
  ...state,
});

/** Ada's record and her one order, which both hold this plan. */
const boughtBy = (subscription) => subscriberDocs({ uid: 'ada', ...subscription.payment, subscription });

/** The order alone, for a plan her record does not name. */
function orderOf(subscription) {
  const docPath = `payments-orders/${subscription.payment.orderId}`;

  return { [docPath]: boughtBy(subscription)[docPath] };
}

/** Ada's record on the free plan. */
const FREE = { 'users/ada': { auth: { uid: 'ada' }, subscription: { product: { id: 'basic', name: 'Basic' }, status: 'active' } } };

/** A checkout of Ada's as the intent route stores it, opened an hour ago unless `fields` say otherwise. */
const checkoutOf = (fields = {}) => ({
  'payments-intents/order-9': {
    id: 'order-9',
    provider: 'stripe',
    owner: 'ada',
    status: 'pending',
    productId: 'premium',
    type: 'subscription',
    raw: { id: 'cs_9', object: 'checkout.session' },
    metadata: { created: stamp(NOW - HOUR) },
    ...fields,
  },
});

/** The plan `sub_1` as Stripe holds it, running unless `state` says otherwise. */
const atStripe = (state) => ({ ...subscriptionPayload({ uid: 'ada', orderId: 'order-1', resourceId: 'sub_1' }), ...state });

/** Stripe's event of the purchase of `sub_1`, which omega gave up on a month ago unless `fields` say otherwise. */
const eventOf = ({ event, ...fields } = {}) => ({
  'payments-webhooks/evt_1': {
    id: 'evt_1',
    provider: 'stripe',
    owner: 'ada',
    status: 'failed',
    deadLetter: true,
    event: { type: 'customer.subscription.created', category: 'subscription', resourceType: 'subscription', resourceId: 'sub_1', ...event },
    metadata: { created: stamp(NOW - (30 * DAY)) },
    ...fields,
  },
});

/**
 * What stands in the way of Ada's account in a project that holds these documents.
 * @param {Object<string, object>} docs - The documents, by path
 * @param {boolean} [isOwn] - Whether Ada asks herself
 * @param {function} [check] - The whole list, unless it is the check of the plans alone
 * @returns {Promise<{ code: string, message: string }|null>}
 */
async function standing(docs, isOwn = true, check = whatStandsInTheWay) {
  const own = await ownFirestore({ docs });
  const omega = ownOmega({ config: CONFIG, admin: own.admin });
  const { ctx } = ownContext(omega);

  return check({ ctx, omega, uid: 'ada', record: docs['users/ada'] ?? null, isOwn });
}

describe('what stands in the way of an account that ends: its plans', () => {
  test('nothing, with no plan, no order and no checkout, whatever somebody else has, and nothing with no record at all', async () => {
    const ofBen = { ...subscriberDocs({ uid: 'ben', orderId: 'order-8', resourceId: 'sub_8', provider: 'test' }), ...checkoutOf({ owner: 'ben' }) };

    assert.strictEqual(await standing({ ...FREE, ...ofBen }), null);
    assert.strictEqual(await standing(ofBen), null);
  });

  for (const [what, state] of [
    ['a plan that runs', {}],
    ['a plan in its trial', { trial: { claimed: true, expires: IN_A_WEEK }, expires: IN_A_WEEK }],
    ['a plan whose payment failed', { status: 'suspended' }],
  ]) {
    test(`${what}: the person reads its name and what to do, and an admin the service and its number too`, async () => {
      // The checkout stands in the way as well, and the plan is said first
      const docs = { ...boughtBy(planOf(state)), ...checkoutOf() };

      assert.deepStrictEqual(await standing(docs), {
        code: 'plan-running',
        message: 'Your plan Premium is still being charged. Cancel it on your billing page, then your account can be deleted. If it is not there, contact us.',
      });
      assert.deepStrictEqual(await standing(docs, false), {
        code: 'plan-running',
        message: 'Test still charges this account for Premium (sub_1). Cancel that plan first: "Cancel plan" on the users page, or at Test itself.',
      });
    });
  }

  test('nothing, for a plan that is cancelled with time left', async () => {
    const plan = planOf({ expires: IN_A_WEEK, cancellation: { pending: true, date: IN_A_WEEK } });

    assert.strictEqual(await standing(boughtBy(plan)), null);
  });

  test('nothing, for a plan given by hand', async () => {
    const given = { product: { id: 'premium', name: 'Premium' }, status: 'active' };

    assert.strictEqual(await standing({ 'users/ada': { auth: { uid: 'ada' }, subscription: given } }), null);
  });

  // The books say the plan runs, and Stripe knows better
  const AT_STRIPE = { provider: 'stripe' };

  for (const [what, subscriptions] of [
    ['Stripe says is cancelled', [atStripe({ status: 'canceled', canceled_at: NOW - HOUR })]],
    ['Stripe does not have', []],
  ]) {
    test(`nothing, for a plan that runs by the record and that ${what}`, async () => {
      const answer = await withStripe(stripeAccount({ subscriptions }), () => standing(boughtBy(planOf({}, AT_STRIPE))));

      assert.strictEqual(answer, null);
    });
  }

  test('a plan of an order that runs, though the record says the free one', async () => {
    const answer = await standing({ ...FREE, ...orderOf(planOf()) });

    assert.strictEqual(answer?.code, 'plan-running');
  });

  test('an older plan that still runs, by its own number, though the newest one is cancelled', async () => {
    const newest = planOf({ status: 'cancelled' }, { resourceId: 'sub_2', orderId: 'order-2' });
    const answer = await standing({ ...boughtBy(newest), ...orderOf(planOf()) }, false);

    assert.strictEqual(answer?.code, 'plan-running');
    assert.ok(answer.message.includes('Premium (sub_1)'), answer.message);
  });

  test('nothing, for a plan the brand no longer sells, once Stripe says it is cancelled', async () => {
    const gone = atStripe({ status: 'canceled', canceled_at: NOW - HOUR });
    gone.items.data[0].price.product = 'prod_gold';
    const plan = planOf({ product: { id: 'gold', name: 'Gold' } }, AT_STRIPE);

    assert.strictEqual(await withStripe(stripeAccount({ subscriptions: [gone] }), () => standing(boughtBy(plan))), null);
  });

  test('a service that does not answer is a 503, and so is a PayPal plan that cannot be read behind its subscription', async () => {
    await withStripe(stripeAccount({ unreachable: ['*'] }), () => (
      assert.rejects(standing(boughtBy(planOf({}, AT_STRIPE))), { code: 503 })
    ));

    // PayPal has the subscription, and answers the plan it names with its 404
    const request = requestReturning({ '/v1/billing/subscriptions/I-1': { id: 'I-1', status: 'ACTIVE', plan_id: 'P-1' } }, []);
    await withPayPalRequest(request, () => (
      assert.rejects(standing(boughtBy(planOf({}, { provider: 'paypal', resourceId: 'I-1' }))), { code: 503 })
    ));
  });

  test('nothing, for what is paid or over: a thing bought once, a plan that ended and a dispute in any state, and no service is asked', async () => {
    const stripe = stripeAccount({ unreachable: ['*'] });
    const bought = { product: { id: 'credits-100', name: '100 Credits' }, status: 'completed', payment: { provider: 'stripe', resourceId: 'cs_3', orderId: 'order-3', unitAmount: 1000, currency: 'USD' } };
    const disputes = ['pending', 'processing', 'resolved', 'failed', 'no-match'].map((status) => [`payments-disputes/${status}`, { id: status, owner: 'ada', status, alert: { id: status, chargeId: 'ch_3', unitAmount: 1000, currency: 'USD' } }]);

    const answer = await withStripe(stripe, () => standing({
      ...FREE,
      'payments-orders/order-3': { id: 'order-3', type: 'one-time', owner: 'ada', provider: 'stripe', resourceId: 'cs_3', unified: bought },
      ...orderOf(planOf({ status: 'cancelled' }, AT_STRIPE)),
      ...Object.fromEntries(disputes),
    }));

    assert.deepStrictEqual([answer, stripe.calls], [null, []]);
  });
});

describe('what stands in the way of an account that ends: a purchase that omega could not book', () => {
  // Bought at Stripe: neither the record nor an order holds the plan, and the checkout is closed
  const UNBOOKED = { ...FREE, ...checkoutOf({ status: 'failed', raw: { id: 'cs_9', expires_at: NOW + HOUR } }), ...eventOf() };

  const TO_THE_PERSON = 'Your plan sub_1 is still being charged. Cancel it on your billing page, then your account can be deleted. If it is not there, contact us.';
  const TO_AN_ADMIN = 'Stripe still charges this account for sub_1 (sub_1). Cancel that plan first: "Cancel plan" on the users page, or at Stripe itself.';

  for (const [who, isOwn, check, message] of [
    ['a person who deletes the account', true, whatStandsInTheWay, TO_THE_PERSON],
    ['an admin who deletes it', false, whatStandsInTheWay, TO_AN_ADMIN],
    ['an admin who turns it off or gives the free plan', false, runningPlan, TO_AN_ADMIN],
  ]) {
    test(`its plan, by the number, for ${who}, while Stripe charges for it`, async () => {
      const answer = await withStripe(stripeAccount({ subscriptions: [atStripe()] }), () => standing(UNBOOKED, isOwn, check));

      assert.deepStrictEqual(answer, { code: 'plan-running', message });
    });
  }

  test('its plan, though an order calls it cancelled: the word that it runs again may be the one that failed', async () => {
    const docs = { ...UNBOOKED, ...orderOf(planOf({ status: 'cancelled' }, { provider: 'stripe' })) };
    const answer = await withStripe(stripeAccount({ subscriptions: [atStripe()] }), () => standing(docs));

    assert.strictEqual(answer?.code, 'plan-running');
  });

  test('a plan that the record holds too is asked about once, and is called by its name', async () => {
    const stripe = stripeAccount({ subscriptions: [atStripe()] });
    const answer = await withStripe(stripe, () => standing({ ...boughtBy(planOf({}, { provider: 'stripe' })), ...eventOf() }));

    assert.ok(answer?.message.startsWith('Your plan Premium is still being charged.'), answer?.message);
    assert.strictEqual(stripe.calls.length, 1);
  });

  test('nothing, once Stripe says that the plan is cancelled', async () => {
    const stripe = stripeAccount({ subscriptions: [atStripe({ status: 'canceled', canceled_at: NOW - HOUR })] });

    assert.strictEqual(await withStripe(stripe, () => standing(UNBOOKED)), null);
    assert.strictEqual(stripe.calls.length, 1, 'and Stripe was asked');
  });

  for (const [what, event] of [
    ['of a thing bought once', eventOf({ event: { type: 'checkout.session.completed', category: 'one-time', resourceType: 'session', resourceId: 'cs_9' } })],
    ['of a declined card, which omega did book', eventOf({ status: 'completed', deadLetter: false, event: { type: 'invoice.payment_failed' } })],
    ['of somebody else', eventOf({ owner: 'ben' })],
  ]) {
    test(`nothing, for an event ${what}, and no service is asked`, async () => {
      const stripe = stripeAccount({ subscriptions: [atStripe()] });
      const answer = await withStripe(stripe, () => standing({ ...UNBOOKED, ...event }));

      assert.deepStrictEqual([answer, stripe.calls], [null, []]);
    });
  }
});

describe('what stands in the way of an account that ends: its checkouts', () => {
  /** The moment as the refusal says it. */
  const said = (timestampUNIX) => new Date(timestampUNIX * 1000).toUTCString();
  const IN_AN_HOUR = NOW + HOUR;

  // Stripe and Chargebee give their end in UNIX seconds, Coinbase as a text, and PayPal gives none
  for (const [what, fields, service, end] of [
    ['a plan, whose end Stripe named', { raw: { id: 'cs_9', expires_at: IN_AN_HOUR } }, 'Stripe', IN_AN_HOUR],
    ['a thing bought once, whose end Coinbase named', { type: 'one-time', productId: 'credits-100', provider: 'coinbase', raw: { id: 'charge-9', expires_at: stamp(IN_AN_HOUR).timestamp } }, 'Coinbase Commerce', IN_AN_HOUR],
    ['a plan, whose end PayPal did not name', { provider: 'paypal', raw: { id: 'I-9' } }, 'PayPal', NOW - HOUR + DAY],
  ]) {
    test(`one opened an hour ago for ${what}, until that end`, async () => {
      const docs = { ...FREE, ...checkoutOf(fields) };

      assert.deepStrictEqual(await standing(docs), {
        code: 'checkout-open',
        message: `A checkout you opened can still be paid until ${said(end)}. Your account can be deleted after that.`,
      });
      assert.deepStrictEqual(await standing(docs, false), {
        code: 'checkout-open',
        message: `A checkout of this account at ${service} can still be paid until ${said(end)}. Try again after that.`,
      });
    });
  }

  for (const [what, fields] of [
    ['whose end at Stripe has passed', { raw: { id: 'cs_9', expires_at: NOW - 60 } }],
    ['whose end at Coinbase has passed', { type: 'one-time', provider: 'coinbase', raw: { id: 'charge-9', expires_at: stamp(NOW - 60).timestamp } }],
    ['that names no end and is 25 hours old', { metadata: { created: stamp(NOW - (25 * HOUR)) } }],
    ['that is completed', { status: 'completed', raw: { id: 'cs_9', expires_at: IN_AN_HOUR } }],
    ['that failed', { status: 'failed', raw: { id: 'cs_9', expires_at: IN_AN_HOUR } }],
  ]) {
    test(`nothing, for one ${what}`, async () => {
      assert.strictEqual(await standing({ ...FREE, ...checkoutOf(fields) }), null);
    });
  }
});
