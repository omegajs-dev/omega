/**
 * Stripe uncancel provider
 * Withdraws a scheduled cancellation by clearing cancel_at_period_end, and an end date left beside it.
 *
 * The subscription is still live at this point — cancel_at_period_end only
 * SCHEDULES the end — so clearing the flag resumes normal renewal. Stripe then
 * sends customer.subscription.updated, which the existing pipeline processes.
 */
const { instanceEnv } = require('../../../../libraries/env.js');
const StripeLib = require('../../../../libraries/payment/providers/stripe.js');

module.exports = {
  /**
   * Resume a Stripe subscription that is scheduled to cancel
   *
   * @param {object} options
   * @param {string} options.resourceId - Stripe subscription ID (e.g., 'sub_xxx')
   * @param {string} options.uid - User's UID (for logging)
   * @param {object} options.subscription - User's current subscription object
   * @param {object} options.ctx - Assistant instance for logging
   */
  async uncancel({ resourceId, uid, ctx }) {
    const stripe = StripeLib.init({ env: instanceEnv(ctx.omega) });

    const resumed = await stripe.subscriptions.update(resourceId, { cancel_at_period_end: false });

    // A newer subscription ends by its date alone, which goes by itself: Stripe takes one of the
    // two in a call
    if (resumed?.cancel_at) {
      await stripe.subscriptions.update(resourceId, { cancel_at: '' });
    }

    ctx.log(`Stripe scheduled cancellation removed: sub=${resourceId}, uid=${uid}`);
  },
};
