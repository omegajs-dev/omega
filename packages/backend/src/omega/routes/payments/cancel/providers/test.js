const { stamp } = require('@omega.js/client/modules/stamp.js');
const endsNow = require('../_ends-now.js');
const isTrialing = require('../_is-trialing.js');
const TestLib = require('../../../../libraries/payment/providers/test.js');

/**
 * Test cancel provider
 * Simulates the Stripe webhook that results from cancellation
 * by writing directly to payments-webhooks/{eventId} with status=pending.
 * The on-write trigger picks it up and runs the full pipeline.
 *
 * If the subscription ends now (../_ends-now.js), simulates immediate cancellation (customer.subscription.deleted).
 * Otherwise, simulates cancel at period end (customer.subscription.updated with cancel_at_period_end=true).
 *
 * Only available in non-production environments.
 */
module.exports = {
  async cancelAtPeriodEnd({ resourceId, uid, subscription, ctx }) {
    if (ctx.isProduction()) {
      throw new Error('Test provider is not available in production');
    }

    const admin = ctx.omega.firebase.admin;

    const timestamp = Date.now();
    const now = Math.floor(timestamp / 1000);
    const periodEnd = now + (30 * 86400);

    // Look up the Stripe product ID for the plan so resolveProduct() can match.
    // With no order (a seeded paid persona) the subscription's own product is the fallback:
    // a plan carrying product=null makes the pipeline downgrade the user to Basic mid-cancel
    // instead of scheduling the cancellation.
    const orderId = subscription?.payment?.orderId;
    let productId = null;

    if (orderId) {
      const orderDoc = await admin.firestore().doc(`payments-orders/${orderId}`).get();
      if (orderDoc.exists) {
        productId = orderDoc.data().unified?.product?.id || null;
      }
    }

    productId = productId || subscription?.product?.id || null;

    // Falls back to the "_test_<id>" sentinel when no real Stripe product is configured.
    const products = ctx.omega.config.payment?.products || [];
    const product = products.find(p => p.id === productId);
    const stripeProductId = product
      ? (product.stripe?.productId || `_test_${product.id}`)
      : null;

    // Detect if user is on a trial, and if the cancel is immediate
    const trialing = isTrialing(subscription);
    const immediate = endsNow(subscription);

    // Immediate: customer.subscription.deleted
    // At period end: customer.subscription.updated
    const eventType = immediate
      ? 'customer.subscription.deleted'
      : 'customer.subscription.updated';
    const eventId = `_test-evt-cancel-${timestamp}`;

    const subscriptionObj = {
      id: resourceId,
      object: 'subscription',
      status: immediate ? 'canceled' : 'active',
      // A seeded persona may have no order; Firestore rejects undefined outright.
      metadata: { uid, orderId: orderId || null },
      cancel_at_period_end: !immediate,
      cancel_at: immediate ? now : periodEnd,
      canceled_at: immediate ? now : null,
      start_date: now - (30 * 86400),
      trial_start: trialing ? (now - 86400) : null,
      trial_end: trialing ? now : null,
      items: TestLib.subscriptionItems({
        product: stripeProductId,
        interval: TestLib.intervalOf(subscription?.payment?.frequency),
        periodStart: now - (30 * 86400),
        periodEnd: immediate ? now : periodEnd,
        unitAmount: subscription?.payment?.unitAmount,
        currency: subscription?.payment?.currency,
      }),
    };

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
        created: stamp(),
        completed: {
          timestamp: null,
          timestampUNIX: null,
        },
      },
    });

    ctx.log(`Test cancel provider: wrote payments-webhooks/${eventId} (${eventType}) for sub=${resourceId}, uid=${uid}, immediate=${immediate}`);
  },
};
