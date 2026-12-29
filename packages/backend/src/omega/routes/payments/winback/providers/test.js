/**
 * Test winback provider
 * Applies the save offer the way the real ones do: to the PROVIDER, not to us.
 *
 * The other test providers write a payments-webhooks doc, because what they simulate
 * changes subscription state. A coupon changes none, only the next invoice, which this
 * framework does not model: a webhook here would resolve to no transition at all and
 * read like a bug in the logs.
 *
 * Only available in non-production environments.
 */
const { brandCurrency, moneyOf } = require('../../../../libraries/payment/money.js');

module.exports = {
  /**
   * Apply the save offer to a test subscription
   *
   * @param {object} options
   * @param {string} options.resourceId - Test subscription ID
   * @param {string} options.uid - User's UID (for logging)
   * @param {object} options.subscription - User's current subscription object
   * @param {object} options.discount - The offer as a discount-codes validate() result
   * @param {object} options.ctx - Assistant instance for logging
   */
  async applyOffer({ resourceId, uid, discount, ctx }) {
    if (ctx.isProduction()) {
      throw new Error('Test provider is not available in production');
    }

    const off = discount.unitAmount > 0
      ? `${moneyOf({ unitAmount: discount.unitAmount, currency: brandCurrency(ctx.omega.config) })} off`
      : `${discount.percent}%`;

    ctx.log(`Test winback provider: applied ${discount.code} (${off}, ${discount.duration}) to sub=${resourceId}, uid=${uid}`);
  },
};
