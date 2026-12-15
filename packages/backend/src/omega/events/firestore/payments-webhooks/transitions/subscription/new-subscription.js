/**
 * Transition: new-subscription
 * Triggered when a user subscribes for the first time (basic/null → active paid)
 * Check after.trial.claimed to determine if this is a trial subscription
 */
import { sendOrderEmail, formatDate } from '../send-email.js';
import discountCodes from '../../../../../libraries/payment/discount-codes.js';

export default async function ({ ctx, before, after, order, uid, userDoc }) {
  const isTrial = after.trial?.claimed === true;
  const brandName = ctx.omega.config.brand?.name || '';
  const planName = after.product?.name || '';

  // The totals go through applyToAmount() for BOTH coupon shapes (percent, amount).
  // The promo LINE is keyed off the shape the code carries: an old order can be
  // valid with NEITHER, and this handler is fire-and-forget, so reading a shape
  // that isn't there would silently cost the customer their confirmation email.
  const price = parseFloat(order.unified?.payment?.price || 0);
  const discount = order.discount;
  const hasPromoDiscount = discount?.valid === true;
  const promoShape = discountCodes.promoShape(discount);
  const firstCharge = discountCodes.applyToAmount(price, discount);

  ctx.log(`Transition [subscription/new-subscription]: uid=${uid}, product=${after.product?.id}, frequency=${after.payment?.frequency}, trial=${isTrial}, discount=${hasPromoDiscount ? discount.code : 'none'}`);

  sendOrderEmail({
    template: 'order',
    subject: `Your ${brandName} ${planName} order #${order?.id || ''}`,
    categories: ['order/confirmation'],
    userDoc,
    ctx,
    data: {
      content: { event: 'confirmation',
        ...order,
        _computed: {
          date: formatDate(new Date().toISOString()),
          ...(isTrial && after.trial?.expires?.timestamp && {
            trialExpires: formatDate(after.trial.expires.timestamp),
          }),
          ...(promoShape && {
            promoCode: discount.code,
            // The savings line quotes the code's own terms; the flat-dollar one
            // is what it actually took off, which floors at the charge itself
            ...(promoShape === 'percent'
              ? {
                promoPercent: discount.percent,
                promoSavings: (price * discount.percent / 100).toFixed(2),
              }
              : {
                promoAmount: discount.amount.toFixed(2),
                promoSavings: (price - firstCharge).toFixed(2),
              }),
          }),
          // Amount charged on the first real payment (after trial if applicable)
          firstChargeAmount: firstCharge.toFixed(2),
          totalToday: isTrial
            ? '0.00'
            : firstCharge.toFixed(2),
        },
      },
    },
  });
};
