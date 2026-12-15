/**
 * Stripe winback provider
 * Applies the save offer to a live subscription as a coupon.
 *
 * The coupon is the SAME object a checkout discount code creates
 * (StripeLib.resolveCoupon). A `once` coupon discounts exactly the next cycle and then
 * falls away on its own; a `forever` one is the permanent cut a brand asked for in
 * config. The subscription is otherwise untouched.
 */
const { instanceEnv } = require('../../../../libraries/env.js');

module.exports = {
  /**
   * Apply the save offer to a Stripe subscription
   *
   * @param {object} options
   * @param {string} options.resourceId - Stripe subscription ID (e.g., 'sub_xxx')
   * @param {string} options.uid - User's UID (for logging)
   * @param {object} options.subscription - User's current subscription object
   * @param {object} options.discount - The offer as a discount-codes validate() result
   * @param {object} options.ctx - Assistant instance for logging
   */
  async applyOffer({ resourceId, uid, discount, ctx }) {
    const StripeLib = require('../../../../libraries/payment/providers/stripe.js');
    const stripe = StripeLib.init({ env: instanceEnv(ctx.omega) });

    const couponId = await StripeLib.resolveCoupon(discount, ctx);

    // `discounts` REPLACES every discount already on the subscription — it is
    // the whole list, not an addition — so an existing coupon (a retention
    // credit, an earlier offer) is dropped when this one lands.
    await stripe.subscriptions.update(resourceId, {
      discounts: [{ coupon: couponId }],
    });

    ctx.log(`Stripe winback offer applied: sub=${resourceId}, uid=${uid}, coupon=${couponId}`);
  },
};
