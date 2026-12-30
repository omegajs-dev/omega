/**
 * Test: POST /payments/cancel: a TRIAL and a plan whose payment failed end immediately, and a
 * paid one runs to its last day.
 *
 * The payment service's own answer says which of them a plan is, never the record. The first two
 * have no paid period to serve out, so the 24-hour young-subscription guard skips them: it stops
 * a cancellation racing a PAID checkout that is still settling. `_is-trialing.js` is the ONE
 * definition of "still inside the trial".
 *
 * Each service is answered for at its SDK or HTTP seam alone, and the test one by the order.
 */
const { buildUser, callHandler } = require('../../../lib/_route-harness.js');
const { productionEnv } = require('../../../lib/_signal-env.js');
const { omegaOn } = require('../../../lib/_staged-omega.js');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownOmega } = require('../../../lib/_own-omega.js');
const { recordLines } = require('../../../lib/_request-lines.js');
const {
  CONFIG, stamp, paidSubscription, subscriberDocs, subscriptionPayload, stripeAccount,
  withStripe, withChargebeeRequest, withPayPalRequest, requestReturning,
} = require('../../../lib/_webhook-harness.js');

const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../../../dist/omega/routes/payments/cancel/post.js'));
const isTrialing = require('../../../../dist/omega/routes/payments/cancel/_is-trialing.js');
const Chargebee = require('../../../../dist/omega/libraries/payment/providers/chargebee.js');
const CHARGEBEE_ACTIVE = require('../../../fixtures/chargebee/subscription-active.json');
const CHARGEBEE_TRIAL = require('../../../fixtures/chargebee/subscription-in-trial.json');
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');

const DAY = 24 * 60 * 60;

/**
 * A subscriber whose subscription started minutes ago, the age the guard
 * exists for. A trialing one expires exactly when its trial does; a paid one
 * carries no trial at all.
 */
function youngSubscriber({ uid, trialing }) {
  const nowUNIX = Math.floor(Date.now() / 1000);
  const trialEndUNIX = nowUNIX + (14 * DAY);

  return buildUser({
    auth: { uid: uid, email: `${uid}@example.com` },
    roles: {},
    subscription: {
      product: { id: 'premium', name: 'Premium' },
      status: 'active',
      cancellation: { pending: false },
      // A live trial expires WITH its trial; a paid subscription runs to the end
      // of the period it paid for.
      expires: stamp(trialing ? trialEndUNIX : nowUNIX + (30 * DAY)),
      trial: trialing
        ? { claimed: true, expires: stamp(trialEndUNIX) }
        : { claimed: false },
      payment: {
        // Deliberately unknown: getting PAST the age guard must not reach a real provider
        provider: 'unknown-provider',
        resourceId: 'sub_test_trial_cancel',
        startDate: stamp(nowUNIX),
      },
    },
  });
}

// Cancel the way a real customer does, with no privileged `skipGuards` anywhere.
function cancel(omega, user) {
  return callHandler({
    omega,
    handler,
    functionName: 'payments-cancel',
    user,
    data: { uid: user.auth.uid, confirmed: true, skipGuards: false, reason: 'Not for me', feedback: null },
  });
}

// The guards have to be driven in a PRODUCTION environment: in a testing run
// every caller may bypass them by design, so a testing-run assertion would
// prove nothing (the reasoning skip-guards.test.js sets out in full).
function cancelInProduction(omega, user) {
  return cancel(omegaOn(omega, productionEnv()), user);
}

// The subscription shapes the pipeline writes, as the classifier sees them.
const nowUNIX = Math.floor(Date.now() / 1000);

// ─── a plan at each service ─────────────────────────────────────────────────

const IDS = { uid: 'ada', orderId: 'order-1', resourceId: 'sub_1' };
const TRIAL_END = nowUNIX + (7 * DAY);
const TERM_END = nowUNIX + (25 * DAY);
const isoOf = (unix) => new Date(unix * 1000).toISOString();

// A plan in each state as omega's record holds it, and whether a cancel ends it now
const STATES = {
  trial: { record: { expires: stamp(TRIAL_END), trial: { claimed: true, expires: stamp(TRIAL_END) } }, ended: true },
  paid: { record: {}, ended: false },
  failed: { record: { status: 'suspended' }, ended: true },
};

/** Ada's record of her plan at this provider, paid until TERM_END unless `state` says otherwise. */
function recordOf(provider, state = {}) {
  const { payment, ...plan } = paidSubscription({ ...IDS, provider });

  return { ...plan, cancellation: { pending: false }, expires: stamp(TERM_END), payment: { ...payment, startDate: stamp(nowUNIX - (60 * DAY)) }, ...state };
}

/**
 * Ada, whose record and order hold this plan, cancels it herself.
 * @param {object} subscription - The plan as her record holds it
 * @param {Object<string, string|undefined>} [env] - Vars set on the instance's own env
 * @returns {Promise<object>} ownFirestore's answer, and `sent`, what the route sent
 */
async function cancelOwn(subscription, env) {
  const docs = subscriberDocs({ ...IDS, provider: subscription.payment.provider, subscription });
  const own = await ownFirestore({ docs, authUids: ['ada'] });
  const sent = await cancel(ownOmega({ config: CONFIG, admin: own.admin, env }), buildUser(docs['users/ada']));

  return { ...own, sent };
}

/** The subscription as Stripe holds it, active until `end` unless `state` says otherwise. */
function atStripe(state = {}, end = TERM_END) {
  const held = { ...subscriptionPayload(IDS), ...state };
  held.items.data[0].current_period_end = end;

  return held;
}

/** The subscription as Chargebee holds it, five days into its term unless `state` says otherwise. */
const atChargebee = (state = {}) => ({
  ...CHARGEBEE_ACTIVE,
  id: 'sub_1',
  current_term_start: nowUNIX - (5 * DAY),
  current_term_end: TERM_END,
  next_billing_at: TERM_END,
  ...state,
});

/** The subscription as PayPal holds it, last paid five days ago unless `state` says otherwise. */
const atPayPal = ({ billing, ...state } = {}) => ({
  id: 'sub_1',
  plan_id: 'P-1',
  status: 'ACTIVE',
  start_time: isoOf(nowUNIX - (60 * DAY)),
  billing_info: { last_payment: { time: isoOf(nowUNIX - (5 * DAY)) }, failed_payments_count: 0, ...billing },
  ...state,
});
const MONTHLY = { tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 } };
const TEN_DAYS_FREE = { tenure_type: 'TRIAL', frequency: { interval_unit: 'DAY', interval_count: 1 }, total_cycles: 10 };

/**
 * Each service: how it `holds` a plan in each state, what a cancel asks of it `now` and `atTheEnd`
 * of the term, and `run(held, act)`, which answers `act()` beside what the service was `asked` for.
 */
const SERVICES = {
  stripe: {
    holds: {
      trial: atStripe({ status: 'trialing', trial_start: nowUNIX - (3 * DAY), trial_end: TRIAL_END }, TRIAL_END),
      paid: atStripe(),
      failed: atStripe({ status: 'past_due' }),
    },
    now: [['subscriptions.cancel', 'sub_1']],
    atTheEnd: [['subscriptions.update', 'sub_1', { cancel_at_period_end: true }]],
    async run(held, act) {
      const stripe = stripeAccount({ subscriptions: [held] });
      const answer = await withStripe(stripe, act);

      return { ...answer, asked: stripe.calls.filter(({ method }) => method !== 'subscriptions.retrieve').map(({ method, args }) => [method, ...args]) };
    },
  },
  chargebee: {
    holds: {
      // It names no term while a trial runs
      trial: { ...CHARGEBEE_TRIAL, id: 'sub_1', trial_start: nowUNIX - (3 * DAY), trial_end: TRIAL_END, next_billing_at: TRIAL_END },
      paid: atChargebee(),
      // It goes on calling the plan active, and counts the invoice that is open
      failed: atChargebee({ due_invoices_count: 1, due_since: nowUNIX - (5 * DAY), total_dues: 499 }),
    },
    now: ['immediately'],
    atTheEnd: ['end_of_term'],
    async run(held, act) {
      const calls = [];
      const answer = await withChargebeeRequest(requestReturning({
        '/subscriptions/sub_1': { subscription: held },
        '/subscriptions/sub_1/cancel_for_items': {},
      }, calls, { provider: 'chargebee' }), act);

      return { ...answer, asked: calls.filter(({ endpoint }) => endpoint.endsWith('/cancel_for_items')).map(({ options }) => options.body.cancel_option) };
    },
  },
  // PayPal has the one cancel, which stops the agreement at once: what is paid for runs on at omega
  paypal: {
    holds: {
      trial: atPayPal({ start_time: isoOf(TRIAL_END - (10 * DAY)), cycles: [TEN_DAYS_FREE, MONTHLY], billing: { last_payment: undefined, next_billing_time: isoOf(TRIAL_END) } }),
      paid: atPayPal(),
      failed: atPayPal({ status: 'SUSPENDED', billing: { failed_payments_count: 1, last_failed_payment: { time: isoOf(nowUNIX - (2 * DAY)) } } }),
    },
    now: ['POST'],
    atTheEnd: ['POST'],
    async run({ cycles = [MONTHLY], ...held }, act) {
      const calls = [];
      const answer = await withPayPalRequest(requestReturning({
        '/v1/billing/subscriptions/sub_1': () => structuredClone(held),
        '/v1/billing/plans/P-1': { id: 'P-1', billing_cycles: cycles },
        '/v1/billing/subscriptions/sub_1/cancel': () => {
          Object.assign(held, { status: 'CANCELLED', status_update_time: new Date().toISOString() });
          return {};
        },
      }, calls), act);
      const cancels = calls.filter(({ endpoint }) => endpoint.endsWith('/cancel'));

      return { ...answer, asked: cancels.map(({ options }) => options.method), reasons: cancels.map(({ options }) => JSON.parse(options.body).reason) };
    },
  },
  // The test provider's own answer is the order, and the event it writes IS its cancel, the
  // last part of each whether the term, on its item, is over
  test: {
    holds: {},
    now: [['customer.subscription.deleted', 'canceled', false, true]],
    atTheEnd: [['customer.subscription.updated', 'active', true, false]],
    async run(held, act) {
      const answer = await act();
      const events = [...await answer.all()].filter(([docPath]) => docPath.startsWith('payments-webhooks/')).map(([, { raw }]) => raw);

      return {
        ...answer,
        asked: events.map(({ type, data: { object } }) => [type, object.status, object.cancel_at_period_end, object.items.data[0].current_period_end <= Math.floor(Date.now() / 1000)]),
      };
    },
  },
};

describe('Payment cancel endpoint: now or on the last day', () => {
  for (const [name, { holds, now, atTheEnd, run }] of Object.entries(SERVICES)) {
    for (const [state, { record, ended }] of Object.entries(STATES)) {
      test(`${name}-ends-a-${state}-plan-${ended ? 'now' : 'at-the-end-of-its-term'}-and-the-answer-says-so`, async () => {
        const { sent, asked } = await run(holds[state], () => cancelOwn(recordOf(name, record)));

        assert.deepStrictEqual([sent.code, sent.body.ended], [200, ended], JSON.stringify(sent.body));
        assert.deepStrictEqual(asked, ended ? now : atTheEnd);
      });
    }
  }

  test('paypal-is-told-that-a-trial-was-cancelled', async () => {
    const { holds, run } = SERVICES.paypal;

    const trial = await run(holds.trial, () => cancelOwn(recordOf('paypal', STATES.trial.record)));
    const paid = await run(holds.paid, () => cancelOwn(recordOf('paypal')));

    assert.match(trial.reasons[0], /free trial/i);
    assert.doesNotMatch(paid.reasons[0], /free trial/i);
  });

  // PayPal goes on calling a plan active after its first failed payment, as Chargebee does one with an open invoice
  const FAILED_ONCE = atPayPal({ billing: { failed_payments_count: 1, last_failed_payment: { time: isoOf(nowUNIX - (2 * DAY)) } } });

  for (const [name, state, why, held = SERVICES[name].holds[state]] of [
    ['stripe', 'trial', 'a trial'],
    ['stripe', 'failed', 'a payment that failed'],
    ['paypal', 'failed', 'a payment that failed', FAILED_ONCE],
    ['chargebee', 'failed', 'an unpaid invoice'],
  ]) {
    test(`the-log-of-a-${name}-plan-that-ends-now-says-that-${why.replaceAll(' ', '-')}-ends-it`, async (t) => {
      const written = recordLines(t);

      await SERVICES[name].run(held, () => cancelOwn(recordOf(name)));

      // One line of the service's own part, and one of the route
      const reasons = written().lines.filter((line) => /cancel immediate/i.test(line)).map((line) => line.match(/immediate \((.*?)\)/)[1]);
      assert.deepStrictEqual(reasons, [why, why]);
    });
  }
});

describe('Payment cancel endpoint: the payment service says how a plan stands, never the record', () => {
  const { stripe, chargebee, paypal } = SERVICES;

  test('a-record-that-says-suspended-of-a-plan-that-is-paid-there-runs-it-to-its-last-day', async () => {
    const { sent, asked } = await stripe.run(stripe.holds.paid, () => cancelOwn(recordOf('stripe', STATES.failed.record)));

    assert.deepStrictEqual([sent.code, sent.body.ended], [200, false], JSON.stringify(sent.body));
    assert.deepStrictEqual(asked, stripe.atTheEnd);
  });

  test('a-record-that-says-active-of-a-plan-whose-payment-failed-there-ends-it-now', async () => {
    const { sent, asked } = await stripe.run(stripe.holds.failed, () => cancelOwn(recordOf('stripe')));

    assert.deepStrictEqual([sent.code, sent.body.ended], [200, true], JSON.stringify(sent.body));
    assert.deepStrictEqual(asked, stripe.now);
  });

  // It would take the cancel, and says nothing about how the plan stands
  test('a-service-that-cannot-say-is-a-500-and-nothing-is-cancelled-or-written', async () => {
    const account = stripeAccount({ subscriptions: [atStripe()], unreachable: ['subscriptions.retrieve'] });

    const { sent, changed } = await withStripe(account, () => cancelOwn(recordOf('stripe')));

    assert.strictEqual(sent.code, 500, JSON.stringify(sent.body));
    assert.deepStrictEqual([account.called('subscriptions.cancel'), account.called('subscriptions.update'), await changed()], [[], [], []]);
  });

  test('a-chargebee-trial-that-is-yet-to-begin-ends-now', async () => {
    const [item] = CHARGEBEE_TRIAL.subscription_items;
    const held = { ...chargebee.holds.trial, status: 'future', subscription_items: [{ ...item, item_price_id: 'premium-monthly' }] };
    // The record as the event of its sale wrote it
    const record = Chargebee.toUnifiedSubscription(held, { config: CONFIG });

    const { sent, asked } = await chargebee.run(held, () => cancelOwn(record));

    assert.deepStrictEqual([sent.code, sent.body.ended], [200, true], JSON.stringify(sent.body));
    assert.deepStrictEqual(asked, chargebee.now);
  });

  test('a-plan-paypal-has-suspended-with-no-failed-payment-runs-to-its-last-day', async () => {
    const { sent, asked } = await paypal.run(atPayPal({ status: 'SUSPENDED' }), () => cancelOwn(recordOf('paypal', STATES.failed.record)));

    assert.deepStrictEqual([sent.code, sent.body.ended], [200, false], JSON.stringify(sent.body));
    assert.deepStrictEqual(asked, paypal.atTheEnd);
  });
});

describe('Payment cancel endpoint: the guards of a young plan', () => {
  const PRODUCTION = { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined };

  for (const [what, { startedUNIX, pending }] of [
    ['an-hour-old', { startedUNIX: nowUNIX - 3600, pending: false }],
    ['with-a-cancellation-pending', { startedUNIX: nowUNIX - (60 * DAY), pending: true }],
  ]) {
    test(`its-person-can-cancel-a-plan-whose-payment-failed-${what}`, async () => {
      const { stripe } = SERVICES;
      const { payment, ...plan } = recordOf('stripe', { status: 'suspended', cancellation: { pending } });

      const { sent, asked } = await stripe.run(stripe.holds.failed, () => cancelOwn({ ...plan, payment: { ...payment, startDate: stamp(startedUNIX) } }, PRODUCTION));

      assert.deepStrictEqual([sent.code, sent.body.ended], [200, true], JSON.stringify(sent.body));
      assert.deepStrictEqual(asked, stripe.now);
    });
  }

  // An unknown provider, so past the guard the 400 reads "Unknown provider"
  test('a-trial-cancel-is-not-blocked-by-the-24-hour-guard', async () => {
    const { omega } = await emulator();
    const user = youngSubscriber({ uid: '_test-cancel-trialing-young', trialing: true });

    const sent = await cancelInProduction(omega, user);

    assert.strictEqual(sent.code, 400, `Expected the request to reach the provider lookup, got ${sent.code}: ${sent.body}`);
    assert.ok(!/still being set up/i.test(`${sent.body}`), `A trial must never be told it is still being set up, got: ${sent.body}`);
    assert.match(`${sent.body}`, /Unknown provider/i, 'The trial cancel should get PAST the age guard');
  });

  test('a-paid-cancel-that-young-is-still-guarded', async () => {
    const { omega } = await emulator();
    // A paid cancel still meets the guard. Same age, same everything; only the
    // trial differs.
    const user = youngSubscriber({ uid: '_test-cancel-paid-young', trialing: false });

    const sent = await cancelInProduction(omega, user);

    assert.strictEqual(sent.code, 400, `A young PAID subscription must still be guarded, got ${sent.code}: ${sent.body}`);
    assert.match(`${sent.body}`, /still being set up/i, 'The age guard should be the rejection for a paid subscription');
  });
});

describe('Payment cancel endpoint: what a trial is', () => {
  test('classifies-a-live-trial-as-trialing', async () => {
    const trialEnd = nowUNIX + (14 * DAY);

    assert.strictEqual(isTrialing({
      status: 'active',
      trial: { claimed: true, expires: stamp(trialEnd) },
      expires: stamp(trialEnd),
    }), true, 'A live trial expires exactly when its trial does');
  });

  test('classifies-a-converted-trial-as-paid', async () => {
    // Conversion moves `expires` out to the end of the first paid period
    // while `trial.expires` stays put: that gap IS the conversion.
    assert.strictEqual(isTrialing({
      status: 'active',
      trial: { claimed: true, expires: stamp(nowUNIX - DAY) },
      expires: stamp(nowUNIX + (30 * DAY)),
    }), false, 'A converted trial is a paid subscription and cancels at period end');
  });

  test('classifies-a-subscription-that-never-trialed-as-paid', async () => {
    assert.strictEqual(isTrialing({
      status: 'active',
      trial: { claimed: false },
      expires: stamp(nowUNIX + (30 * DAY)),
    }), false, 'No trial claimed, no immediate cancel');
  });

  test('classifies-a-suspended-trial-as-not-trialing', async () => {
    // It ends now all the same, as a plan whose payment failed
    const trialEnd = nowUNIX + (14 * DAY);

    assert.strictEqual(isTrialing({
      status: 'suspended',
      trial: { claimed: true, expires: stamp(trialEnd) },
      expires: stamp(trialEnd),
    }), false, 'Only a live subscription can be in its trial');
  });

  test('classifies-an-expired-but-unswept-trial-as-trialing', async () => {
    // The lapse sweep has not run yet. Nothing was ever paid, so there is
    // no period to let ride: this still cancels now.
    const trialEnd = nowUNIX - DAY;

    assert.strictEqual(isTrialing({
      status: 'active',
      trial: { claimed: true, expires: stamp(trialEnd) },
      expires: stamp(trialEnd),
    }), true, 'An unswept expired trial has no paid period to serve out');
  });

  test('a-missing-expiry-never-reads-as-trialing', async () => {
    // Comparing the two timestamps directly matches a subscription carrying
    // NEITHER on `undefined`. This answer waives a guard, and a guard must
    // never be waived by absent data.
    assert.strictEqual(isTrialing({
      status: 'active',
      trial: { claimed: true },
    }), false, 'No expiry on either side is not a trial');

    assert.strictEqual(isTrialing({}), false, 'An empty subscription is not a trial');
    assert.strictEqual(isTrialing(null), false, 'No subscription at all is not a trial');
  });
});
