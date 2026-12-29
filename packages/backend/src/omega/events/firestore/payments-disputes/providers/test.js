const { stamp } = require('@omega.js/client/modules/stamp.js');
const { accountByEmail } = require('../../../../libraries/look-up.js');
const { currencyOf, moneyOf } = require('../../../../libraries/payment/money.js');
const TestLib = require('../../../../libraries/payment/providers/test.js');

/**
 * Test dispute provider: the Stripe provider's two functions, against the emulator's
 * own records. It matches by AMOUNT and CARD, as Stripe's charge search does, so a
 * mismatched alert reaches the no-match branch. Its cancel writes the synthetic
 * `customer.subscription.deleted` document Stripe's own cancel produces, never the
 * user: the webhook pipeline revokes the access, as in production.
 *
 * NEVER available in production: the alert's payload names its `provider`, so whoever
 * reached the dispute door could name this one and force-cancel a real subscriber.
 */

// The card the simulation issues against. A dispute alert names the last four
// digits of the disputed card and nothing else identifies it, so the fixture
// personas all "pay" with this one.
const TEST_CARD_LAST4 = '4242';

module.exports = {
  /**
   * Find the subscriber this dispute alert is about
   *
   * Mirrors the Stripe provider's strategy against the emulator's records: the
   * alert names an amount and a card, and a match is a user whose live
   * subscription was bought at that amount on that card.
   *
   * @param {object} alert - Normalized alert data
   * @param {object} ctx - Assistant instance
   * @returns {Promise<object|null>} Match details or null
   */
  async searchAndMatch(alert, ctx) {
    refuseInProduction(ctx);

    const admin = ctx.omega.firebase.admin;

    if (alert.card?.last4 !== TEST_CARD_LAST4) {
      ctx.log(`Test dispute provider: no charge on card ****${alert.card?.last4} — the simulation only issues ****${TEST_CARD_LAST4}`);
      return null;
    }

    // The alert carries no uid, exactly as a real one does not: Chargeblast knows
    // the customer's email and the card, never our identifiers.
    const email = alert.customerEmail;

    if (!email) {
      ctx.log(`Test dispute provider: alert ${alert.id} names no customer email — nothing to match against`);
      return null;
    }

    ctx.debug(`Test dispute provider: the customer email of alert ${alert.id}:`, email);

    const account = await accountByEmail(admin, email);

    if (!account) {
      ctx.log(`Test dispute provider: no user has the customer email of alert ${alert.id}`);
      return null;
    }

    const uid = account.id;
    const subscription = account.data().subscription || {};
    const payment = subscription.payment || {};

    // Amount and currency are half the real provider's match, and the half that makes an
    // unrelated alert miss rather than land on whoever shares the card.
    if (payment.unitAmount !== alert.unitAmount || currencyOf(payment) !== currencyOf(alert)) {
      ctx.log(`Test dispute provider: uid=${uid} paid ${moneyOf(payment) || 'nothing'}, alert ${alert.id} names ${moneyOf(alert)}: no match`);
      return null;
    }

    const resourceId = payment.resourceId || null;

    ctx.log(`Test dispute provider: matched uid=${uid}, subscription=${resourceId}, amount=${moneyOf(payment)}, card=****${alert.card.last4}`);

    return {
      method: 'test-amount-and-card',
      chargeId: `_test-ch-dispute-${alert.id}`,
      invoiceId: null,
      subscriptionId: resourceId,
      customerId: `_test-cus-${uid}`,
      orderId: payment.orderId || null,
      productId: subscription.product?.id || null,
      frequency: payment.frequency || null,
      uid: uid,
      email: email,
    };
  },

  /**
   * Refund the charge and force-cancel the subscription
   *
   * The cancel is issued the way the real one is: by producing the provider
   * event a cancellation produces, and letting the webhook pipeline do the
   * revoking. Nothing here writes to the user document.
   *
   * @param {object} match - Match details from searchAndMatch
   * @param {object} alert - Normalized alert data
   * @param {object} ctx - Assistant instance
   * @returns {Promise<object>} Result with statuses
   */
  async processDispute(match, alert, ctx) {
    refuseInProduction(ctx);

    const admin = ctx.omega.firebase.admin;

    const result = {
      refundId: `_test-re-dispute-${alert.id}`,
      amountRefunded: alert.unitAmount,
      currency: currencyOf(alert),
      refundStatus: 'success',
      cancelStatus: 'skipped',
      errors: [],
    };

    if (!match.subscriptionId) {
      ctx.log(`Test dispute provider: match has no subscription to cancel (uid=${match.uid})`);
      return result;
    }

    const timestamp = Date.now();
    const now = Math.floor(timestamp / 1000);
    const eventId = `_test-evt-dispute-cancel-${timestamp}`;

    // The price the pipeline resolves the product back out of. Without it the
    // cancelled subscription writes a null product, which is not what a real
    // `customer.subscription.deleted` carries: Stripe names the price on the way
    // out. Falls back to the `_test_<id>` sentinel, like the payment processors.
    const products = ctx.omega.config.payment?.products || [];
    const product = products.find((p) => p.id === match.productId);
    const stripeProductId = product
      ? (product.stripe?.productId || `_test_${product.id}`)
      : null;

    // Stripe's own shape for a cancelled subscription — what
    // `stripe.subscriptions.cancel()` sends back as a webhook.
    const subscriptionObj = {
      id: match.subscriptionId,
      object: 'subscription',
      status: 'canceled',
      metadata: { uid: match.uid, orderId: match.orderId || null },
      cancel_at_period_end: false,
      cancel_at: null,
      canceled_at: now,
      start_date: now - (30 * 86400),
      trial_start: null,
      trial_end: null,
      items: TestLib.subscriptionItems({
        product: stripeProductId,
        interval: TestLib.intervalOf(match.frequency),
        periodStart: now - (30 * 86400),
        periodEnd: now,
        unitAmount: alert.unitAmount,
        currency: currencyOf(alert),
      }),
    };

    await admin.firestore().doc(`payments-webhooks/${eventId}`).set({
      id: eventId,
      provider: 'test',
      status: 'pending',
      owner: match.uid,
      raw: {
        id: eventId,
        type: 'customer.subscription.deleted',
        data: { object: subscriptionObj },
      },
      event: {
        type: 'customer.subscription.deleted',
        category: 'subscription',
        resourceType: 'subscription',
        resourceId: match.subscriptionId,
      },
      error: null,
      // The same keys the webhook route writes — `metadata.created.timestampUNIX`
      // is the pipeline's staleness clock.
      metadata: {
        created: stamp(),
        completed: {
          timestamp: null,
          timestampUNIX: null,
        },
      },
    });

    result.cancelStatus = 'success';

    ctx.log(`Test dispute provider: wrote payments-webhooks/${eventId} (customer.subscription.deleted) for sub=${match.subscriptionId}, uid=${match.uid}`);

    return result;
  },

  // The one card the simulation issues against, so a suite need not repeat it
  TEST_CARD_LAST4,
};

/**
 * Refuse to run outside a non-production environment
 *
 * The alert payload names the provider, so this guard is the boundary: without
 * it a forged alert could force-cancel a real subscriber by asking for the
 * simulation.
 *
 * @param {object} ctx - Assistant instance
 * @throws {Error} When the process is production
 */
function refuseInProduction(ctx) {
  if (ctx.isProduction()) {
    throw new Error('Test dispute provider is not available in production');
  }
}
