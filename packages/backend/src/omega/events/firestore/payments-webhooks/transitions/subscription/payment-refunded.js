/**
 * Transition: payment-refunded
 * Triggered when a payment refund webhook is received.
 *
 * Provider-agnostic — refund details are extracted by the provider library's
 * getRefundDetails() method and passed as a unified { unitAmount, currency, reason } object.
 *
 * This is webhook-driven so it fires regardless of how the refund originated
 * (admin dashboard, user self-service, or direct provider action).
 */
import { sendOrderEmail, formatDate } from '../send-email.js';
import { moneyOf, refundOf } from '../../../../../libraries/payment/money.js';

export default async function ({ ctx, before, after, order, uid, userDoc, refundDetails }) {
  const refund = refundOf(refundDetails, after?.payment);

  ctx.log(`Transition [subscription/payment-refunded]: uid=${uid}, product=${after?.product?.id}, amount=${moneyOf(refund) || 'unknown'} ${refund.currency}, reason=${refundDetails?.reason || 'none'}`);

  return sendOrderEmail({
    template: 'order',
    subject: `Your payment has been refunded #${order?.id || ''}`,
    categories: ['order/refunded'],
    userDoc,
    ctx,
    data: {
      content: { event: 'refunded',
        ...order,
        _computed: {
          date: formatDate(new Date().toISOString()),
          refundAmount: moneyOf(refund) || null,
          refundReason: refundDetails?.reason || null,
        },
      },
    },
  });
};
