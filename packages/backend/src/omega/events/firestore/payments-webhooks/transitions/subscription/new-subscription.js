/**
 * Transition: new-subscription
 * Triggered when a user subscribes for the first time (basic/null → active paid)
 * Check after.trial.claimed to determine if this is a trial subscription
 */
import { sendOrderEmail, formatDate, receiptOf } from '../send-email.js';
import { moneyOf } from '../../../../../libraries/payment/money.js';

export default async function ({ ctx, before, after, order, uid, userDoc }) {
  const isTrial = after.trial?.claimed === true;
  const brandName = ctx.omega.config.brand?.name || '';
  const planName = after.product?.name || '';

  const payment = order.unified?.payment;
  const discount = order.discount;
  const hasPromoDiscount = discount?.valid === true;
  const { firstCharge, promo } = receiptOf(payment, discount);

  ctx.log(`Transition [subscription/new-subscription]: uid=${uid}, product=${after.product?.id}, frequency=${after.payment?.frequency}, trial=${isTrial}, discount=${hasPromoDiscount ? discount.code : 'none'}`);

  return sendOrderEmail({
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
          ...promo,
          // Amount charged on the first real payment (after trial if applicable)
          firstChargeAmount: firstCharge,
          totalToday: isTrial
            ? moneyOf({ unitAmount: 0, currency: payment?.currency })
            : firstCharge,
        },
      },
    },
  });
};
