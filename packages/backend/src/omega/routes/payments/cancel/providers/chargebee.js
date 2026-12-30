const endsNow = require('../_ends-now.js');
const { instanceEnv } = require('../../../../libraries/env.js');
const ChargebeeLib = require('../../../../libraries/payment/providers/chargebee.js');

/**
 * Chargebee cancel provider
 * Cancels a subscription: immediately if it ends now (../_ends-now.js), at period end otherwise.
 *
 * Chargebee cancel_option:
 * - 'end_of_term': Sets status to non_renewing (cancel at period end)
 * - 'immediately': Cancels right away (status → cancelled)
 */
module.exports = {
  /**
   * Cancel a Chargebee subscription
   *
   * @param {object} options
   * @param {string} options.resourceId - Chargebee subscription ID
   * @param {string} options.uid - User's UID (for logging)
   * @param {object} options.subscription - User's current subscription object
   * @param {object} options.ctx - Assistant instance for logging
   */
  async cancelAtPeriodEnd({ resourceId, uid, subscription, ctx }) {
    const env = instanceEnv(ctx.omega);

    if (endsNow(subscription)) {
      // Immediate cancel for trials and failed payments
      await ChargebeeLib.request(`/subscriptions/${resourceId}/cancel_for_items`, {
        env,
        method: 'POST',
        body: { cancel_option: 'immediately' },
      });
      ctx.log(`Chargebee cancel immediate (${endsNow.why(subscription)}): sub=${resourceId}, uid=${uid}`);
    } else {
      // Cancel at end of billing period
      await ChargebeeLib.request(`/subscriptions/${resourceId}/cancel_for_items`, {
        env,
        method: 'POST',
        body: { cancel_option: 'end_of_term' },
      });
      ctx.log(`Chargebee cancel at period end: sub=${resourceId}, uid=${uid}`);
    }
  },
};
