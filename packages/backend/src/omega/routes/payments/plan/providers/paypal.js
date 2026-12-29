/**
 * PayPal plan-switch provider
 * Moves a live subscription onto a different plan via revise, PayPal's own plan change.
 *
 * revise takes no trial parameter: the trial's end is read off the PLAN's `TRIAL` cycle
 * and the original `start_time`. So a switcher inside a trial has to land on the plan
 * with the TRIAL cycle, and a PAYING one on its twin without, or the backend reads them
 * as trialing. A target plan whose trial has another LENGTH still shifts the end date:
 * a brand with unequal trials needs its plans reconciled, not this route patched.
 */
const isTrialing = require('../../cancel/_is-trialing.js');
const { instanceEnv } = require('../../../../libraries/env.js');
const { brandCurrency } = require('../../../../libraries/payment/money.js');
const PayPalLib = require('../../../../libraries/payment/providers/paypal.js');

module.exports = {
  /**
   * Switch a PayPal subscription to another plan
   *
   * @param {object} options
   * @param {string} options.resourceId - PayPal subscription ID (e.g., 'I-xxx')
   * @param {string} options.uid - User's UID (for logging)
   * @param {object} options.subscription - The user's current subscription (picks the trial twin)
   * @param {object} options.product - Target product object from config
   * @param {string} options.frequency - Target billing frequency ('monthly', 'annually', …)
   * @param {object} options.ctx - Assistant instance for logging
   */
  async switchPlan({ resourceId, uid, subscription, product, frequency, ctx }) {
    const env = instanceEnv(ctx.omega);

    // The twin is a property of the TARGET product: a trial-less product has
    // no trial twin to carry a trial over to, so a switcher mid-trial lands on
    // its one plan (the trial ends, as the header says it may) instead of a
    // lookup for a plan no manage run will ever mint
    const carryTrial = isTrialing(subscription) && !!product.trial?.days;
    const planId = await PayPalLib.resolvePlanId(product, frequency, carryTrial, { currency: brandCurrency(ctx.omega?.config), env });

    await PayPalLib.request(`/v1/billing/subscriptions/${resourceId}/revise`, {
      env,
      method: 'POST',
      body: JSON.stringify({
        plan_id: planId,
      }),
    });

    ctx.log(`PayPal plan switched: sub=${resourceId}, uid=${uid}, plan=${planId} (${product.id}/${frequency})`);
  },
};
