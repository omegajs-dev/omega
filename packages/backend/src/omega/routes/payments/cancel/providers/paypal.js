const endsNow = require('../_ends-now.js');
const isTrialing = require('../_is-trialing.js');
const { instanceEnv } = require('../../../../libraries/env.js');
const PayPalLib = require('../../../../libraries/payment/providers/paypal.js');

/**
 * PayPal cancel provider
 *
 * PayPal has one cancel and no "at period end": the billing agreement stops right
 * away. A PAID subscriber keeps access to the end of the paid period, a TRIAL and a plan
 * whose payment failed end now, and OUR side makes that difference: `calculatePeriodEnd()`
 * in libraries/payment/providers/paypal.js. Which it is only names the reason PayPal
 * records and the log line here.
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
    await PayPalLib.request(`/v1/billing/subscriptions/${resourceId}/cancel`, {
      env: instanceEnv(ctx.omega),
      method: 'POST',
      body: JSON.stringify({
        reason: isTrialing(subscription)
          ? 'Customer cancelled during free trial'
          : 'Customer requested cancellation',
      }),
    });

    if (endsNow(subscription)) {
      ctx.log(`PayPal cancel immediate (${endsNow.why(subscription)}): sub=${resourceId}, uid=${uid}`);
    } else {
      ctx.log(`PayPal cancel at period end: sub=${resourceId}, uid=${uid}`);
    }
  },
};
