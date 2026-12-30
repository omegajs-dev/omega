const endsNow = require('../_ends-now.js');
const { instanceEnv } = require('../../../../libraries/env.js');
const StripeLib = require('../../../../libraries/payment/providers/stripe.js');

/**
 * Stripe cancel provider
 * Cancels a subscription: immediately if it ends now (../_ends-now.js), at period end otherwise.
 */
module.exports = {
  /**
   * Cancel a Stripe subscription
   * A trial ends NOW, so the rest of it is never free premium access. So does one whose payment
   * failed: Stripe stops trying its open bills by itself.
   *
   * @param {object} options
   * @param {string} options.resourceId - Stripe subscription ID (e.g., 'sub_xxx')
   * @param {string} options.uid - User's UID (for logging)
   * @param {object} options.subscription - User's current subscription object
   * @param {object} options.ctx - Assistant instance for logging
   */
  async cancelAtPeriodEnd({ resourceId, uid, subscription, ctx }) {
    const stripe = StripeLib.init({ env: instanceEnv(ctx.omega) });

    if (endsNow(subscription)) {
      await stripe.subscriptions.cancel(resourceId);
      ctx.log(`Stripe cancel immediate (${endsNow.why(subscription)}): sub=${resourceId}, uid=${uid}`);
    } else {
      await stripe.subscriptions.update(resourceId, { cancel_at_period_end: true });
      ctx.log(`Stripe cancel at period end: sub=${resourceId}, uid=${uid}`);
    }
  },
};
