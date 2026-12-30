/**
 * Test: the daily trial-lapse sweep
 *
 * The BACKSTOP for a missed trial-end webhook, which would leave the user on a paid
 * product they never paid for. It never infers a lapse from dates alone (live provider
 * state confirms each one), it leaves the 24h grace window and everything older than
 * 30 days alone, and a second run changes nothing.
 *
 * The test provider answers `fetchResource` from `payments-orders`, so "the provider
 * says X" is seeded as an order doc, and "the subscription is gone" as no order doc.
 */
const { resolveTrialOutcomeConversion } = require('../../../../dist/omega/events/cron/helpers/trial-lapse-sweep.js');
const analytics = require('../../../../dist/omega/events/firestore/payments-webhooks/analytics.js');
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const sweep = loadHandler(require.resolve('../../../../dist/omega/events/cron/daily/trial-lapse-sweep.js'));
const TestLib = require('../../../../dist/omega/libraries/payment/providers/test.js');
const Chargebee = require('../../../../dist/omega/libraries/payment/providers/chargebee.js');
const CHARGEBEE_TRIAL = require('../../../fixtures/chargebee/subscription-in-trial.json');
const { CONFIG, subscriptionPayload, stripeAccount, withStripe, withPayPalRequest, withChargebeeRequest, requestReturning, stamp, trialCandidate } = require('../../../lib/_webhook-harness.js');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../../lib/_own-omega.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, steps, applyEnv, happensWithin, CASE_TIMEOUT, SPAWN_TIMEOUT } = require('@omega.js/backend/test');

const DAY = 24 * 60 * 60;

const GONE_UID = '_test-trial-lapse-gone';
const CANCELLED_UID = '_test-trial-lapse-cancelled';
const CONVERTED_UID = '_test-trial-lapse-converted';
const GRACE_UID = '_test-trial-lapse-grace';
const AGED_UID = '_test-trial-lapse-aged';

const CANCELLED_ORDER = '_test-order-trial-lapse-cancelled';
const CONVERTED_ORDER = '_test-order-trial-lapse-converted';

describe('Trial-lapse sweep: confirms with the provider, then corrects state', () => {
  const state = {};
  const step = steps();

  // The sweep is the ONLY path that ever sees a PayPal trial's outcome: PayPal
  // fires no trial-end event, so nothing else in the pipeline is told. The
  // sweep corrects the state AND sends the analytics signal.
  test('the-sweep-reports-a-lapse-no-webhook-will-ever-announce', step(async () => {
    const nowUNIX = Math.floor(Date.now() / 1000);
    const trialEndUNIX = nowUNIX - 5 * DAY;

    // PayPal's in-trial shape: `expires` is next_billing_time, which during a
    // trial IS the trial's end.
    const paypalTrial = {
      product: { id: 'premium', name: 'Premium' },
      status: 'active',
      expires: stamp(trialEndUNIX),
      trial: { claimed: true, expires: stamp(trialEndUNIX) },
      payment: { provider: 'paypal', resourceId: 'I-PAYPAL-TRIAL', frequency: 'monthly', unitAmount: 999, currency: 'USD' },
    };

    const conversion = resolveTrialOutcomeConversion(paypalTrial, 'lapsed');

    assert.ok(conversion, 'a lapse the sweep decided should be reported');
    assert.strictEqual(conversion.event, 'trial_lapse');
    assert.deepStrictEqual([conversion.params.value, conversion.params.items[0].price, conversion.params.currency], [9.99, 9.99, 'USD'], 'the value is the subscription that never started paying, in its own currency');
    assert.strictEqual(conversion.params.is_trial, true);
    assert.strictEqual(conversion.params.is_recurring, false, 'nothing was ever charged');
    assert.strictEqual(conversion.eventId, 'trial_lapse.I-PAYPAL-TRIAL', 'the dedupe id is keyed to the SUBSCRIPTION, which is the one thing this sweep and the payment webhook both know');

    const converted = resolveTrialOutcomeConversion({ ...paypalTrial }, 'converted');

    assert.strictEqual(converted.event, 'trial_convert');
    assert.strictEqual(converted.eventId, 'trial_convert.I-PAYPAL-TRIAL');
  }));

  // A trial a payment webhook already resolved was reported when it happened.
  // The sweep still stamps the outcome (state correction), but reporting again
  // would be a second conversion: GA4 dedupes `purchase` on `transaction_id`,
  // and with no invoice to name the two reports would carry two ids.
  test('the-sweep-never-reports-an-outcome-a-webhook-already-resolved', step(async () => {
    const nowUNIX = Math.floor(Date.now() / 1000);
    const trialEndUNIX = nowUNIX - 5 * DAY;

    // The conversion charge moved `expires` out to the end of the first paid
    // period: the webhook saw it, and fired trial_convert then.
    const alreadyReported = {
      product: { id: 'premium', name: 'Premium' },
      status: 'active',
      expires: stamp(nowUNIX + 25 * DAY),
      trial: { claimed: true, expires: stamp(trialEndUNIX) },
      payment: { provider: 'stripe', resourceId: 'sub_stripe_converted', frequency: 'monthly', unitAmount: 999, currency: 'USD' },
    };

    assert.strictEqual(resolveTrialOutcomeConversion(alreadyReported, 'converted'), null, 'the term has already moved past the trial, so a payment webhook reported this conversion');
  }));

  // The two paths that can report a trial outcome derive their dedupe id in
  // two different files, and the whole no-double-count guarantee rests on the
  // two strings being IDENTICAL. Nothing else would notice them drifting, so
  // this compares the real output of both derivations for one subscription.
  test('the-sweep-and-the-webhook-derive-the-same-trial-dedupe-id', step(async () => {
    const nowUNIX = Math.floor(Date.now() / 1000);
    const trialEndUNIX = nowUNIX - 5 * DAY;
    const RESOURCE_ID = 'sub_shared_trial';

    const inTrial = {
      product: { id: 'premium', name: 'Premium' },
      status: 'active',
      expires: stamp(trialEndUNIX),
      trial: { claimed: true, expires: stamp(trialEndUNIX) },
      payment: { provider: 'stripe', resourceId: RESOURCE_ID, frequency: 'monthly', unitAmount: 999, currency: 'USD' },
    };

    // The same subscription, one charge later: what the webhook resolves.
    const converted = { ...inTrial, expires: stamp(nowUNIX + 25 * DAY) };

    for (const [outcome, transition, eventType, after] of [
      ['converted', null, 'invoice.payment_succeeded', converted],
      ['lapsed', 'payment-failed', 'invoice.payment_failed', { ...inTrial, status: 'suspended' }],
    ]) {
      const resolved = analytics.resolvePaymentEvent('subscription', transition, eventType, after, {}, null, inTrial);
      const webhookId = analytics.resolveEventId(resolved, { id: '_test-order', metadata: { updatedBy: { event: { id: 'evt_whatever' } } } });
      const sweepId = resolveTrialOutcomeConversion(inTrial, outcome).eventId;

      assert.strictEqual(webhookId, sweepId, `both paths must call a ${outcome} trial the same conversion`);
      assert.strictEqual(webhookId.endsWith(`.${RESOURCE_ID}`), true, 'and both must key it on the subscription');
    }
  }));

  test('seed-expired-trials', step(async (t) => {
    const { firestore, config } = await emulator();
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.type === 'subscription' && p.unitAmount);

    if (!paidProduct) {
      return t.skip('No paid subscription product configured in this brand');
    }

    state.paidProductId = paidProduct.id;

    // Five candidates, one per branch the sweep has to get right
    state.seeds = {
      // Trial ended 5 days ago; NO order doc → the provider has no such subscription
      [GONE_UID]: { expiredAgo: 5 * DAY, resourceId: 'sub_test_trial_gone', orderId: null },
      // Trial ended 5 days ago; the order says the provider cancelled it
      [CANCELLED_UID]: { expiredAgo: 5 * DAY, resourceId: 'sub_test_trial_cancelled', orderId: CANCELLED_ORDER },
      // Trial ended 5 days ago; the order says the subscription is live: it converted
      [CONVERTED_UID]: { expiredAgo: 5 * DAY, resourceId: 'sub_test_trial_converted', orderId: CONVERTED_ORDER },
      // Trial ended 2 hours ago: inside the grace window that absorbs webhook lag
      [GRACE_UID]: { expiredAgo: 2 * 60 * 60, resourceId: 'sub_test_trial_grace', orderId: null },
      // Trial ended 40 days ago: aged out below the sweep's floor
      [AGED_UID]: { expiredAgo: 40 * DAY, resourceId: 'sub_test_trial_aged', orderId: null },
    };

    const nowUNIX = Math.floor(Date.now() / 1000);

    for (const [uid, seed] of Object.entries(state.seeds)) {
      const expiredUNIX = nowUNIX - seed.expiredAgo;

      await firestore.delete(`users/${uid}`);
      await firestore.set(`users/${uid}`, {
        owner: uid,
        subscription: {
          product: { id: paidProduct.id, name: paidProduct.name || paidProduct.id },
          status: 'active',
          expires: stamp(expiredUNIX),
          trial: { claimed: true, expires: stamp(expiredUNIX) },
          cancellation: { pending: false, date: stamp(0) },
          payment: { provider: 'test', orderId: seed.orderId, resourceId: seed.resourceId, frequency: 'monthly' },
        },
      });
    }

    // The provider's answers for the two candidates that have a subscription:
    // an order whose `unified` the test library reconstructs a resource from
    await firestore.delete(`payments-orders/${CANCELLED_ORDER}`);
    await firestore.set(`payments-orders/${CANCELLED_ORDER}`, order({
      id: CANCELLED_ORDER,
      owner: CANCELLED_UID,
      productId: paidProduct.id,
      resourceId: 'sub_test_trial_cancelled',
      status: 'cancelled',
    }));

    await firestore.delete(`payments-orders/${CONVERTED_ORDER}`);
    await firestore.set(`payments-orders/${CONVERTED_ORDER}`, order({
      id: CONVERTED_ORDER,
      owner: CONVERTED_UID,
      productId: paidProduct.id,
      resourceId: 'sub_test_trial_converted',
      status: 'active',
    }));

    const seeded = await firestore.get(`users/${GONE_UID}`);
    assert.strictEqual(seeded.subscription.status, 'active', 'Every candidate starts active on a paid product');
  }));

  test('the-sweep-lapses-what-the-provider-no-longer-has', { timeout: CASE_TIMEOUT + SPAWN_TIMEOUT }, step(async () => {
    const { firestore, cron } = await emulator();
    await cron.run('omega_cronDaily');

    const gone = await firestore.get(`users/${GONE_UID}`);

    assert.strictEqual(gone.subscription.trial.outcome, 'lapsed', 'The provider has no such subscription: the trial lapsed');
    assert.strictEqual(gone.subscription.status, 'cancelled', 'A lapsed trial ends cancelled');
    assert.strictEqual(gone.subscription.product.id, 'basic', 'A lapsed trial ends on basic');
    assert.strictEqual(gone.subscription.cancellation.pending, false, 'Nothing is left pending');
    assert.strictEqual(gone.subscription.trial.claimed, true, 'claimed still means "a trial happened": the sweep never repurposes it');

    state.lapsedCancelledAtUNIX = gone.subscription.cancellation.date.timestampUNIX;
  }));

  test('a-cancelled-subscription-lapses-the-same-way', step(async () => {
    const { firestore } = await emulator();
    const cancelled = await firestore.get(`users/${CANCELLED_UID}`);

    assert.strictEqual(cancelled.subscription.trial.outcome, 'lapsed', 'The provider says cancelled: the trial lapsed');
    assert.strictEqual(cancelled.subscription.status, 'cancelled', 'A lapsed trial ends cancelled');
    assert.strictEqual(cancelled.subscription.product.id, 'basic', 'A lapsed trial ends on basic');
  }));

  test('a-converted-trial-is-stamped-and-otherwise-untouched', step(async () => {
    const { firestore } = await emulator();
    const converted = await firestore.get(`users/${CONVERTED_UID}`);

    assert.strictEqual(converted.subscription.trial.outcome, 'converted', 'The provider says active: the trial converted');
    assert.strictEqual(converted.subscription.status, 'active', 'A converted trial keeps its active subscription');
    assert.strictEqual(converted.subscription.product.id, state.paidProductId, 'A converted trial keeps its paid product');
    assert.strictEqual(converted.subscription.cancellation.pending, false, 'Nothing was cancelled');
  }));

  test('the-window-edges-are-left-alone', step(async () => {
    const { firestore } = await emulator();
    const grace = await firestore.get(`users/${GRACE_UID}`);
    const aged = await firestore.get(`users/${AGED_UID}`);

    assert.strictEqual(grace.subscription.trial.outcome, undefined, 'A trial that ended 2h ago is inside the grace window: webhook lag gets its chance first');
    assert.strictEqual(grace.subscription.status, 'active', 'The grace candidate is untouched');
    assert.strictEqual(grace.subscription.product.id, state.paidProductId, 'The grace candidate keeps its product');

    assert.strictEqual(aged.subscription.trial.outcome, undefined, 'A trial that ended 40 days ago is below the floor: history is not the sweep\'s job');
    assert.strictEqual(aged.subscription.status, 'active', 'The aged candidate is untouched');
  }));

  test('a-second-run-changes-nothing', { timeout: CASE_TIMEOUT + SPAWN_TIMEOUT }, step(async () => {
    const { firestore, cron } = await emulator();
    // A run that skips every stamped candidate produces no signal of its own, so
    // the grace candidate becomes the marker: aged past the grace window, the
    // SECOND run must lapse it, and its stamp is proof the sweep ran to the end.
    const expiredUNIX = Math.floor(Date.now() / 1000) - 5 * DAY;
    await firestore.set(`users/${GRACE_UID}`, {
      subscription: { trial: { expires: stamp(expiredUNIX) } },
    }, { merge: true });

    await cron.run('omega_cronDaily');

    const grace = await firestore.get(`users/${GRACE_UID}`);
    const gone = await firestore.get(`users/${GONE_UID}`);
    const converted = await firestore.get(`users/${CONVERTED_UID}`);

    assert.strictEqual(grace.subscription.trial.outcome, 'lapsed', 'The second run reached the sweep and lapsed the newly-eligible candidate');
    assert.strictEqual(gone.subscription.trial.outcome, 'lapsed', 'The already-lapsed candidate is still lapsed');
    assert.strictEqual(gone.subscription.cancellation.date.timestampUNIX, state.lapsedCancelledAtUNIX, 'The cancellation date is the FIRST run\'s: the second run skipped it instead of writing again');
    assert.strictEqual(converted.subscription.trial.outcome, 'converted', 'The converted candidate is still converted');
    assert.strictEqual(converted.subscription.status, 'active', 'The converted candidate is still active');
  }));
});

describe('Trial-lapse sweep: a live subscription naming an unconfigured product', () => {
  test('that-candidate-fails-with-its-product-named-and-the-next-is-still-swept', async () => {
    // The real sweep over a project of the case's own: Stripe answers with a product no
    // configured product matches, and a test-provider candidate beside it is gone
    const unmatchedUid = '_test-trial-lapse-unmatched';
    const nextUid = '_test-trial-lapse-next';
    const expiredUNIX = Math.floor(Date.now() / 1000) - 5 * DAY;
    const live = {
      ...subscriptionPayload({ uid: unmatchedUid, orderId: null, resourceId: 'sub_test_trial_unmatched' }),
      items: TestLib.subscriptionItems({ product: 'prod_retired_plan', interval: 'month', periodStart: expiredUNIX, periodEnd: expiredUNIX + 30 * DAY }),
    };
    const seed = {
      [`users/${unmatchedUid}`]: trialCandidate('stripe', 'sub_test_trial_unmatched', expiredUNIX),
      [`users/${nextUid}`]: trialCandidate('test', 'sub_test_trial_next_gone', expiredUNIX),
    };

    const own = await ownFirestore({ docs: seed, authUids: [unmatchedUid, nextUid] });
    const omega = ownOmega({ config: CONFIG, admin: own.admin });
    const { ctx, logs } = ownContext(omega);

    await withStripe(stripeAccount({ subscriptions: [live] }), () => sweep({ omega, ctx, context: {} }));

    const output = logs.join('\n');

    assert.deepStrictEqual(await own.read(`users/${unmatchedUid}`), seed[`users/${unmatchedUid}`], 'nothing is written for a subscription whose product cannot be resolved');
    assert.ok(logs.some((line) => line.includes(unmatchedUid) && line.includes('prod_retired_plan')), `a line names the candidate and the product nothing matched:\n${output}`);
    assert.ok(/\b1 failed\b/.test(output), `the run counts it as failed:\n${output}`);
    assert.strictEqual((await own.read(`users/${nextUid}`)).subscription.trial.outcome, 'lapsed', 'the next candidate is still swept');
  });
});

describe('Trial-lapse sweep: a PayPal subscription whose plan PayPal no longer has', () => {
  test('that-candidate-is-left-untouched-and-counts-as-failed', async () => {
    // PayPal still answers for the subscription and 404s only its plan: the subscription
    // is not gone, so a missing plan must never lapse the trial
    const uid = '_test-trial-lapse-plan-gone';
    const resourceId = 'I-TRIAL-PLAN-GONE';
    const seed = { [`users/${uid}`]: trialCandidate('paypal', resourceId, Math.floor(Date.now() / 1000) - 5 * DAY) };

    const own = await ownFirestore({ docs: seed, authUids: [uid] });
    const omega = ownOmega({ config: CONFIG, admin: own.admin });
    const { ctx, logs } = ownContext(omega);

    const request = requestReturning({ [`/v1/billing/subscriptions/${resourceId}`]: { id: resourceId, status: 'ACTIVE', plan_id: 'P-RETIRED-PLAN' } }, []);

    await withPayPalRequest(request, () => sweep({ omega, ctx, context: {} }));

    const output = logs.join('\n');

    assert.deepStrictEqual(await own.read(`users/${uid}`), seed[`users/${uid}`], 'a subscription PayPal still has is never lapsed over its missing plan');
    assert.ok(/\b1 failed\b/.test(output), `the run counts it as failed:\n${output}`);
  });
});

describe('Trial-lapse sweep: a trial that Chargebee ended', () => {
  test('is-lapsed-and-reported', async () => {
    const uid = '_test-trial-lapse-chargebee';
    const endedUNIX = Math.floor(Date.now() / 1000) - 5 * DAY;
    const [item] = CHARGEBEE_TRIAL.subscription_items;
    const trial = { ...CHARGEBEE_TRIAL, trial_start: endedUNIX - 14 * DAY, trial_end: endedUNIX, subscription_items: [{ ...item, item_price_id: 'premium-monthly' }] };
    // The record as the event of the trial's start wrote it
    const subscription = Chargebee.toUnifiedSubscription(trial, { config: CONFIG });
    subscription.payment.updatedBy.date = stamp(trial.trial_start);

    const own = await ownFirestore({ docs: { [`users/${uid}`]: { subscription } }, authUids: [uid] });
    const omega = ownOmega({ config: CONFIG, admin: own.admin });
    const request = requestReturning({ [`/subscriptions/${trial.id}`]: { subscription: { ...trial, status: 'cancelled', cancelled_at: endedUNIX } } }, [], { provider: 'chargebee' });

    await withChargebeeRequest(request, () => sweep({ omega, ctx: ownContext(omega).ctx, context: {} }));

    const { status, product, trial: { outcome } } = (await own.read(`users/${uid}`)).subscription;
    assert.deepStrictEqual([status, product.id, outcome], ['cancelled', 'basic', 'lapsed']);
    assert.strictEqual(resolveTrialOutcomeConversion(subscription, outcome)?.event, 'trial_lapse');
  });
});

describe('Trial-lapse sweep: the order of the trial', () => {
  const uid = '_test-trial-lapse-order';
  const orderId = `${uid}-1`;
  const resourceId = 'sub_test_trial_order';
  // What omega has of it: a trial that runs
  const held = order({ id: orderId, owner: uid, productId: 'premium', resourceId, status: 'active', provider: 'stripe' });

  /** Sweep the trial, whose record names the order, with Stripe calling it `status` by now: the project after it. */
  async function swept(status, docs) {
    const candidate = trialCandidate('stripe', resourceId, Math.floor(Date.now() / 1000) - 5 * DAY);
    candidate.subscription.payment.orderId = orderId;
    const own = await ownFirestore({ docs: { [`users/${uid}`]: candidate, ...docs }, authUids: [uid] });
    const omega = ownOmega({ config: CONFIG, admin: own.admin });
    const live = { ...subscriptionPayload({ uid, orderId, resourceId }), status };

    await withStripe(stripeAccount({ subscriptions: [live] }), () => sweep({ omega, ctx: ownContext(omega).ctx, context: {} }));

    return { ...own, subscription: (await own.read(`users/${uid}`)).subscription };
  }

  test('a-lapse-ends-it-too-and-touches-nothing-else-of-it', async () => {
    const { read, subscription } = await swept('canceled', { [`payments-orders/${orderId}`]: held });
    const { date } = subscription.cancellation;

    assert.deepStrictEqual([subscription.trial.outcome, subscription.status], ['lapsed', 'cancelled']);
    assert.deepStrictEqual(await read(`payments-orders/${orderId}`), {
      ...held,
      unified: { ...held.unified, status: 'cancelled', cancellation: { pending: false, date } },
      metadata: { ...held.metadata, updated: date, updatedBy: { event: { name: 'cron/daily/trial-lapse-sweep', id: null } } },
    });
  });

  test('a-conversion-leaves-it-as-it-is', async () => {
    const { read, subscription } = await swept('active', { [`payments-orders/${orderId}`]: held });

    assert.strictEqual(subscription.trial.outcome, 'converted');
    assert.deepStrictEqual(await read(`payments-orders/${orderId}`), held);
  });

  test('a-lapse-makes-none-where-the-one-its-record-names-is-not-there', async () => {
    const { all, subscription } = await swept('canceled', {});

    assert.strictEqual(subscription.trial.outcome, 'lapsed');
    assert.deepStrictEqual([...(await all()).keys()], [`users/${uid}`]);
  });
});

describe('Trial-lapse sweep: the tracking answer behind a converted trial', () => {
  test('the-ad-platforms-hear-of-it-by-the-answer-on-its-order-and-by-the-persons-own-only-without-an-order', async (t) => {
    const refusal = { trackingConsent: { analytics: false, marketing: false, region: 'opt-in' } };
    // What a person's order says, what their own record says, and whether the record names the order
    const people = {
      // Never answered the banner: the checkout stored the answer in effect
      refused: { onOrder: refusal, onRecord: {}, named: true },
      // An order from before there was an answer refuses nothing
      silent: { onOrder: {}, onRecord: {}, named: true },
      orderless: { onOrder: {}, onRecord: refusal, named: false },
    };
    const uidOf = (name) => `_test-trial-consent-${name}`;
    const expiredUNIX = Math.floor(Date.now() / 1000) - 5 * DAY;
    const seed = Object.fromEntries(Object.entries(people).flatMap(([name, { onOrder, onRecord, named }]) => {
      const uid = uidOf(name);
      const orderId = `${uid}-order`;
      const resourceId = `${uid}-sub`;
      const candidate = { ...trialCandidate('test', resourceId, expiredUNIX), ...onRecord };
      candidate.subscription.payment.orderId = named ? orderId : null;

      return [
        [`users/${uid}`, candidate],
        [`payments-orders/${orderId}`, { ...order({ id: orderId, owner: uid, productId: 'premium', resourceId, status: 'active' }), ...onOrder }],
      ];
    }));
    const uids = Object.keys(people).map(uidOf);
    const own = await ownFirestore({ docs: seed, authUids: uids });
    // Only production reaches a platform, and both are clouds, so `fetch` answers for them
    t.after(applyEnv({ META_ACCESS_TOKEN: '_test-meta-token', TIKTOK_ACCESS_TOKEN: '_test-tiktok-token' }));
    const omega = ownOmega({
      config: { ...CONFIG, analytics: { providers: { meta: { id: '_TEST_META_PIXEL' }, tiktok: { id: '_TEST_TIKTOK_PIXEL' } } } },
      admin: own.admin,
      env: { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined },
    });
    const asked = t.mock.method(globalThis, 'fetch', async () => Response.json({}));

    await sweep({ omega, ctx: ownContext(omega).ctx, context: {} });

    const outcomes = await Promise.all(uids.map(async (uid) => (await own.read(`users/${uid}`)).subscription.trial.outcome));
    assert.deepStrictEqual(outcomes, ['converted', 'converted', 'converted']);
    const told = asked.mock.calls.map(({ arguments: [, { body }] }) => JSON.parse(body).data[0].event_id);
    const silent = `trial_convert.${uidOf('silent')}-sub`;
    assert.deepStrictEqual(told, [silent, silent], 'Meta and TikTok, once each');
  });
});

describe('Trial-lapse sweep: the end of a run', () => {
  test('comes only once the platform has answered to what the run reported', async (t) => {
    // No order of the case's: the test provider has no such subscription, so the trial lapsed
    const uid = '_test-trial-report-awaited';
    const own = await ownFirestore({ docs: { [`users/${uid}`]: trialCandidate('test', `${uid}-sub`, Math.floor(Date.now() / 1000) - 5 * DAY) }, authUids: [uid] });
    const omega = ownOmega({ config: CONFIG, admin: own.admin, env: { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined } });
    const { ctx } = ownContext(omega);
    const asked = Promise.withResolvers();
    const answered = Promise.withResolvers();
    // Google is a cloud, so its one call is answered here
    ctx.analytics.forUser = () => ({
      event: () => {
        asked.resolve();
        return { sending: answered.promise };
      },
    });
    let ended = false;

    const running = sweep({ omega, ctx, context: {} }).then(() => { ended = true; });
    await asked.promise;
    const endedEarly = await happensWithin(t, () => assert.ok(ended), { timeout: 250, interval: 1 });
    answered.resolve();
    await running;

    assert.strictEqual(endedEarly, false, 'a function that ends first may be stopped with its request on the way');
    assert.strictEqual((await own.read(`users/${uid}`)).subscription.trial.outcome, 'lapsed');
  });
});

/**
 * The purchase record the test provider answers `fetchResource` from — its `unified`
 * status IS what the provider reports for the subscription
 */
function order({ id, owner, productId, resourceId, status, provider = 'test' }) {
  const nowUNIX = Math.floor(Date.now() / 1000);

  return {
    id: id,
    type: 'subscription',
    owner: owner,
    productId: productId,
    provider: provider,
    resourceId: resourceId,
    unified: {
      product: { id: productId },
      status: status,
      expires: stamp(nowUNIX + 30 * DAY),
      trial: { claimed: true, expires: stamp(nowUNIX - 5 * DAY) },
      cancellation: { pending: false },
      payment: { provider: provider, orderId: id, resourceId: resourceId, frequency: 'monthly' },
    },
    metadata: {
      created: stamp(nowUNIX - 20 * DAY),
      updated: stamp(nowUNIX - 20 * DAY),
    },
  };
}
