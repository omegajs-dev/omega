/**
 * Transition: purchase-completed
 * Triggered when a one-time payment checkout completes (checkout.session.completed with mode=payment)
 */
import { sendOrderEmail, formatDate, receiptOf } from '../send-email.js';

export default async function ({ ctx, before, after, order, uid, userDoc }) {
  const brandName = ctx.omega.config.brand?.name || '';
  const productName = after.product?.name || '';

  const discount = order.discount;
  const hasPromoDiscount = discount?.valid === true;
  const { firstCharge, promo } = receiptOf(after.payment, discount);

  ctx.log(`Transition [one-time/purchase-completed]: uid=${uid}, resourceId=${after.payment?.resourceId}, discount=${hasPromoDiscount ? discount.code : 'none'}`);

  return sendOrderEmail({
    template: 'order',
    subject: `Your ${brandName} ${productName} order #${order?.id || ''}`,
    categories: ['order/confirmation'],
    userDoc,
    ctx,
    data: {
      content: { event: 'confirmation',
        ...order,
        _computed: {
          date: formatDate(new Date().toISOString()),
          ...promo,
          totalToday: firstCharge,
        },
      },
    },
  });
};
