/**
 * Stripe plan-switch provider
 * Moves a live subscription onto a different price, prorating the difference.
 *
 * Stripe swaps plans by updating the subscription's ITEM: the existing item's id
 * has to be sent alongside the new price, or Stripe adds a second item instead of
 * replacing the first. proration_behavior 'create_prorations' credits the unused
 * part of the current period and charges the new plan pro rata on the next
 * invoice. Stripe then sends customer.subscription.updated, which the existing
 * pipeline processes into the plan-changed transition.
 */
const { instanceEnv } = require('../../../../libraries/env.js');
const { brandCurrency } = require('../../../../libraries/payment/money.js');
const StripeLib = require('../../../../libraries/payment/providers/stripe.js');

module.exports = {
  /**
   * Switch a Stripe subscription to another plan
   *
   * @param {object} options
   * @param {string} options.resourceId - Stripe subscription ID (e.g., 'sub_xxx')
   * @param {string} options.uid - User's UID (for logging)
   * @param {object} options.product - Target product object from config
   * @param {string} options.productType - Target product type ('subscription')
   * @param {string} options.frequency - Target billing frequency ('monthly', 'annually', …)
   * @param {object} options.ctx - Assistant instance for logging
   */
  async switchPlan({ resourceId, uid, product, productType, frequency, ctx }) {
    const env = instanceEnv(ctx.omega);
    const stripe = StripeLib.init({ env });

    const priceId = await StripeLib.resolvePriceId(product, productType, frequency, { currency: brandCurrency(ctx.omega?.config), env });

    // The item being replaced — read from the live subscription, never assumed
    const current = await stripe.subscriptions.retrieve(resourceId);
    const itemId = current.items?.data?.[0]?.id;

    if (!itemId) {
      throw new Error(`Stripe subscription ${resourceId} has no subscription item to update`);
    }

    const update = {
      items: [{ id: itemId, price: priceId }],
      proration_behavior: 'create_prorations',
    };

    // A subscription still IN its trial keeps its end date, sent back explicitly so the
    // carry-over never rests on a Stripe default. A trial that already ended is left
    // alone: Stripe rejects a trial_end in the past.
    const nowUNIX = Math.floor(Date.now() / 1000);
    const trialing = current.status === 'trialing' && current.trial_end > nowUNIX;

    if (trialing) {
      update.trial_end = current.trial_end;
    }

    await stripe.subscriptions.update(resourceId, update);

    ctx.log(`Stripe plan switched: sub=${resourceId}, uid=${uid}, item=${itemId}, price=${priceId} (${product.id}/${frequency}), trialEnd=${trialing ? current.trial_end : 'none'}`);
  },
};
