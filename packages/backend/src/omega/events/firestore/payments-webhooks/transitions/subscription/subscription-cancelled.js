/**
 * Transition: subscription-cancelled
 * Triggered when a subscription is fully cancelled (any non-cancelled → cancelled). Its mail
 * promises no access: a cancelled plan gives none, also in the middle of its term
 */
import { sendOrderEmail, formatDate } from '../send-email.js';
import { endedInItsTrial } from '../../analytics.js';

export default async function ({ ctx, before, after, order, uid, userDoc }) {
  ctx.log(`Transition [subscription/subscription-cancelled]: uid=${uid}, previousProduct=${before?.product?.id}, previousStatus=${before?.status}`);

  return sendOrderEmail({
    template: 'order',
    subject: `Your subscription has been cancelled #${order?.id || ''}`,
    categories: ['order/cancelled'],
    userDoc,
    ctx,
    data: {
      content: { event: 'cancelled',
        ...order,
        _computed: {
          date: formatDate(new Date().toISOString()),
          endedInTrial: endedInItsTrial(after, before),
        },
      },
    },
  });
};
