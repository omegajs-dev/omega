const { stamp } = require('@omega.js/client/modules/stamp.js');
const { currencyOf } = require('../../../../libraries/payment/money.js');
const TestLib = require('../../../../libraries/payment/providers/test.js');

/**
 * Test refund provider
 * Simulates the webhook a real refund produces by writing it straight to
 * payments-webhooks/{eventId}; the on-write trigger runs the full pipeline.
 *
 * - Subscription: a Stripe-shaped customer.subscription.deleted (refund +
 *   immediate cancellation), resulting in a subscription-cancelled transition.
 * - One-time: a Stripe-shaped charge.refunded that names no subscription,
 *   resulting in a purchase-refunded transition.
 *
 * Only available in non-production environments.
 */
module.exports = {
  async processRefund({ resourceId, uid, subscription, ctx }) {
    if (ctx.isProduction()) {
      throw new Error('Test provider is not available in production');
    }

    const admin = ctx.omega.firebase.admin;

    const timestamp = Date.now();
    const eventId = `_test-evt-refund-${timestamp}`;
    const now = Math.floor(timestamp / 1000);

    // Look up the Stripe product ID for the plan so resolveProduct() can match.
    // With no order (a seeded paid persona) the subscription's own product is the fallback:
    // a plan carrying product=null makes the pipeline downgrade the user to Basic mid-refund
    // instead of recording the cancelled paid subscription.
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

    // Build a Stripe-shaped customer.subscription.deleted payload
    // Mirrors what Stripe sends after an immediate cancellation (refund + cancel)
    const subscriptionObj = {
      id: resourceId,
      object: 'subscription',
      status: 'canceled',
      metadata: { uid, orderId },
      cancel_at_period_end: false,
      cancel_at: null,
      canceled_at: now,
      start_date: now - (30 * 86400),
      trial_start: null,
      trial_end: null,
      items: TestLib.subscriptionItems({
        product: stripeProductId,
        interval: TestLib.intervalOf(subscription?.payment?.frequency),
        periodStart: now - (30 * 86400),
        periodEnd: now,
        unitAmount: subscription?.payment?.unitAmount,
        currency: subscription?.payment?.currency,
      }),
    };

    // Write directly to payments-webhooks — on-write trigger handles the rest
    await writeWebhook({
      admin,
      eventId,
      uid,
      eventType: 'customer.subscription.deleted',
      dataObject: subscriptionObj,
      event: {
        category: 'subscription',
        resourceType: 'subscription',
        resourceId: resourceId,
      },
    });

    ctx.log(`Test refund provider: wrote payments-webhooks/${eventId} for sub=${resourceId}, uid=${uid}`);

    // Return mock refund result
    return {
      unitAmount: subscription?.payment?.unitAmount || 0,
      currency: currencyOf(subscription?.payment),
      full: true,
    };
  },

  async processOneTimeRefund({ resourceId, uid, order, ctx }) {
    if (ctx.isProduction()) {
      throw new Error('Test provider is not available in production');
    }

    const admin = ctx.omega.firebase.admin;

    const timestamp = Date.now();
    const eventId = `_test-evt-refund-one-time-${timestamp}`;
    const unitAmount = order?.unified?.payment?.unitAmount || 0;
    const currency = currencyOf(order?.unified?.payment);

    // Build a Stripe-shaped charge.refunded payload. A charge that names no
    // subscription stays a one-time refund, and uid and orderId are the metadata a
    // real charge gets from its PaymentIntent.
    const chargeObj = {
      id: `_test-ch-${timestamp}`,
      object: 'charge',
      status: 'succeeded',
      amount: unitAmount,
      amount_refunded: unitAmount,
      currency: currency.toLowerCase(),
      metadata: { uid, orderId: order?.id || null },
      refunds: {
        data: [
          {
            id: `_test-re-${timestamp}`,
            amount: unitAmount,
            currency: currency.toLowerCase(),
            reason: 'requested_by_customer',
          },
        ],
      },
    };

    await writeWebhook({
      admin,
      eventId,
      uid,
      eventType: 'charge.refunded',
      dataObject: chargeObj,
      event: {
        category: 'one-time',
        resourceType: 'charge',
        resourceId: chargeObj.id,
      },
    });

    ctx.log(`Test refund provider: wrote payments-webhooks/${eventId} for one-time order=${order?.id}, session=${resourceId}, uid=${uid}`);

    // Return mock refund result — a one-time purchase always refunds in full
    return {
      unitAmount: unitAmount,
      currency: currency,
      full: true,
    };
  },
};

/**
 * Write the synthetic pipeline doc both refund paths produce
 *
 * @param {object} options
 * @param {object} options.admin - Firebase admin instance
 * @param {string} options.eventId - The payments-webhooks doc id
 * @param {string} options.uid - Owner UID
 * @param {string} options.eventType - The Stripe-shaped event type
 * @param {object} options.dataObject - The Stripe-shaped resource the event carries
 * @param {object} options.event - The rest of the parsed event block (category, resourceType, resourceId)
 */
async function writeWebhook({ admin, eventId, uid, eventType, dataObject, event }) {
  await admin.firestore().doc(`payments-webhooks/${eventId}`).set({
    id: eventId,
    provider: 'test',
    status: 'pending',
    owner: uid,
    raw: {
      id: eventId,
      type: eventType,
      data: { object: dataObject },
    },
    event: {
      type: eventType,
      ...event,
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
}
