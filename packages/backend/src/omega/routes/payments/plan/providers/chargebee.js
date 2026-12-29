/**
 * Chargebee plan-switch provider
 * Moves a live subscription onto a different item price.
 *
 * update_for_items REPLACES the subscription's items with the ones sent, so the
 * target item price is the whole payload. The item price id is the one the
 * checkout names, so a plan switch lands on exactly the price a fresh
 * subscription would have. Chargebee then sends subscription_changed, which the
 * existing pipeline processes into the plan-changed transition.
 */
const { chargebeeItemPriceId } = require('@omega.js/config');
const { instanceEnv } = require('../../../../libraries/env.js');
const { brandCurrency } = require('../../../../libraries/payment/money.js');
const ChargebeeLib = require('../../../../libraries/payment/providers/chargebee.js');

module.exports = {
  /**
   * Switch a Chargebee subscription to another plan
   *
   * @param {object} options
   * @param {string} options.resourceId - Chargebee subscription ID
   * @param {string} options.uid - User's UID (for logging)
   * @param {object} options.product - Target product object from config
   * @param {string} options.frequency - Target billing frequency ('monthly', 'annually', …)
   * @param {object} options.ctx - Assistant instance for logging
   */
  async switchPlan({ resourceId, uid, product, frequency, ctx }) {
    const env = instanceEnv(ctx.omega);

    const chargebeeItemId = product.chargebee?.itemId;

    if (!chargebeeItemId) {
      throw new Error(`No Chargebee item ID configured for product ${product.id}`);
    }

    const itemPriceId = chargebeeItemPriceId(chargebeeItemId, frequency, brandCurrency(ctx.omega?.config));

    // A subscription still IN its trial keeps its end date, restated so the new item
    // price cannot reopen or close the trial. The date comes from the LIVE subscription:
    // our user doc can lag, and would MOVE the trial or name a passed date (a 400).
    // A trial that is over is left alone (encodeFormData drops the null).
    const current = await ChargebeeLib.request(`/subscriptions/${resourceId}`, { env });
    const live = current.subscription || current;
    const trialEnd = live.status === 'in_trial' ? (live.trial_end || null) : null;

    await ChargebeeLib.request(`/subscriptions/${resourceId}/update_for_items`, {
      env,
      method: 'POST',
      body: {
        subscription_items: {
          item_price_id: [itemPriceId],
          quantity: [1],
        },
        trial_end: trialEnd,
      },
    });

    ctx.log(`Chargebee plan switched: sub=${resourceId}, uid=${uid}, itemPriceId=${itemPriceId} (${product.id}/${frequency}), trialEnd=${trialEnd || 'none'}`);
  },
};
