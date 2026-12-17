const powertools = require('node-powertools');
const { DAYS_PER_CADENCE } = require('@omega.js/config');
const TestLib = require('../../../../libraries/payment/providers/test.js');

/**
 * Test plan-switch provider
 * Simulates the Stripe webhook of a plan change by writing it straight to
 * payments-webhooks/{eventId}; the on-write trigger runs the full pipeline.
 *
 * The event carries the EXISTING trial forward, as Stripe does when an item is swapped:
 * null dates would end a live trial, since the unified transform reads `trial.claimed`
 * off the event.
 *
 * Only available in non-production environments.
 */
module.exports = {
  async switchPlan({ resourceId, uid, subscription, product, frequency, ctx }) {
    if (ctx.isProduction()) {
      throw new Error('Test provider is not available in production');
    }

    const admin = ctx.omega.firebase.admin;

    const timestamp = Date.now();
    const now = Math.floor(timestamp / 1000);
    const periodEnd = now + ((DAYS_PER_CADENCE[frequency] || 30) * 86400);

    // The TARGET product's Stripe ID — this is what makes the pipeline resolve the
    // new plan. Falls back to the "_test_<id>" sentinel when no real Stripe
    // product is configured.
    const stripeProductId = product.stripe?.productId || `_test_${product.id}`;

    const FREQUENCY_TO_INTERVAL = { annually: 'year', monthly: 'month', weekly: 'week', daily: 'day' };
    const interval = FREQUENCY_TO_INTERVAL[frequency] || 'month';

    const eventType = 'customer.subscription.updated';
    const eventId = `_test-evt-plan-${timestamp}`;

    const startDate = subscription?.payment?.startDate?.timestampUNIX || (now - (30 * 86400));

    // The trial rides along untouched: a claimed trial keeps its ORIGINAL end
    // date on the new plan, and the subscription is still `trialing` while that
    // date is ahead of us — the same two facts Stripe reports after an item swap.
    const trialEnd = subscription?.trial?.claimed ? (subscription.trial.expires?.timestampUNIX || null) : null;
    const trialStart = trialEnd ? startDate : null;
    const trialing = !!trialEnd && trialEnd > now;

    const subscriptionObj = {
      id: resourceId,
      object: 'subscription',
      status: trialing ? 'trialing' : 'active',
      metadata: { uid, orderId: subscription?.payment?.orderId || null },
      cancel_at_period_end: false,
      cancel_at: null,
      canceled_at: null,
      start_date: startDate,
      trial_start: trialStart,
      trial_end: trialEnd,
      // While a subscription is trialing, Stripe's current period IS the trial period,
      // and the cancel providers read that equality (`trial.expires` === `expires`) to
      // cancel a trial immediately: a 30-day period here would break that after a switch
      items: TestLib.subscriptionItems({
        product: stripeProductId,
        interval: interval,
        periodStart: trialing ? trialStart : now,
        periodEnd: trialing ? trialEnd : periodEnd,
      }),
    };

    const nowTs = powertools.timestamp(new Date(), { output: 'string' });
    const nowUNIX = powertools.timestamp(nowTs, { output: 'unix' });

    // Write directly to payments-webhooks — on-write trigger handles the rest
    await admin.firestore().doc(`payments-webhooks/${eventId}`).set({
      id: eventId,
      provider: 'test',
      status: 'pending',
      owner: uid,
      raw: {
        id: eventId,
        type: eventType,
        data: { object: subscriptionObj },
      },
      event: {
        type: eventType,
        category: 'subscription',
        resourceType: 'subscription',
        resourceId: resourceId,
      },
      error: null,
      // The SAME keys the webhook route writes (../../webhook/post.js): the pipeline's
      // staleness clock reads `metadata.created.timestampUNIX`, and a doc without it
      // always looks freshly arrived
      metadata: {
        created: {
          timestamp: nowTs,
          timestampUNIX: nowUNIX,
        },
        completed: {
          timestamp: null,
          timestampUNIX: null,
        },
      },
    });

    ctx.log(`Test plan provider: wrote payments-webhooks/${eventId} (${eventType}) for sub=${resourceId}, uid=${uid}, product=${product.id}, frequency=${frequency}, trialEnd=${trialEnd}`);
  },
};
