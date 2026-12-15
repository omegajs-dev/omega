const isTrialing = require('../_is-trialing.js');
const { instanceEnv } = require('../../../../libraries/env.js');

/**
 * PayPal cancel provider
 *
 * PayPal has one cancel and no "at period end": the billing agreement stops right
 * away. A PAID subscriber keeps access to the end of the paid period and a TRIAL ends
 * now, and OUR side makes that difference: `calculatePeriodEnd()` in
 * libraries/payment/providers/paypal.js. The trial branch here only names the reason
 * PayPal records and the log line.
 */
module.exports = {
  /**
   * Cancel a PayPal subscription
   *
   * @param {object} options
   * @param {string} options.resourceId - PayPal subscription ID (e.g., 'I-xxx')
   * @param {string} options.uid - User's UID (for logging)
   * @param {object} options.subscription - User's current subscription object
   * @param {object} options.ctx - Assistant instance for logging
   */
  async cancelAtPeriodEnd({ resourceId, uid, subscription, ctx }) {
    const PayPalLib = require('../../../../libraries/payment/providers/paypal.js');

    const trialing = isTrialing(subscription);

    await PayPalLib.request(`/v1/billing/subscriptions/${resourceId}/cancel`, {
      env: instanceEnv(ctx.omega),
      method: 'POST',
      body: JSON.stringify({
        reason: trialing
          ? 'Customer cancelled during free trial'
          : 'Customer requested cancellation',
      }),
    });

    if (trialing) {
      ctx.log(`PayPal cancel immediate (trialing): sub=${resourceId}, uid=${uid}`);
    } else {
      ctx.log(`PayPal cancel at period end: sub=${resourceId}, uid=${uid}`);
    }
  },
};
